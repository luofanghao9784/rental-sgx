import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { maskName } from '@sgx/domain-rules/masking';
import { addMoney } from '@sgx/domain-rules/money';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { encryptPii } from '../../src/auth/auth-crypto';
import {
  createBillingHarness, createStaffToken, disposeBillingHarness, idempotencyKey, request, resetBillingData, seedBillingScenario,
  type BillingHarness, type BillingScenario, type HttpResult,
} from './billing-pg-harness';

const SCHEMA_NAME = `sgx_test_enterprise_collection_${randomUUID().slice(0, 8)}`;
let harness: BillingHarness;
let app: NestFastifyApplication;
let prisma: BillingHarness['prisma'];
let scenario: BillingScenario;
let subjectId: string;
let financeToken: string;
let allProjectsToken: string;
let leasingToken: string;
let managerToken: string;
let regionalToken: string;

interface BillView { billId: string; totalAmount: string; receivedAmount: string; version: number; items: Array<{ itemId: string; contractId: string; tenantRefId: string; rentAmount: string; depositAmount: string; receivedAmount: string; outstandingAmount: string }> }
interface CollectionView { collectionId: string; billId: string; itemId: string; amount: string; itemReceivedAmount: string; totalReceivedAmount: string; version: number }
const dataOf = <T,>(res: HttpResult): T => res.body.data as unknown as T;
const billUrl = (projectId: string) => `/api/v1/projects/${projectId}/enterprise-bills`;
const collectUrl = (projectId: string) => `/api/v1/projects/${projectId}/enterprise-bills/collections`;
const period = (roomContractIds: string[]) => ({ subjectId, periodStart: '2026-10-01', periodEnd: '2026-12-31', billingCycle: 'QUARTERLY', roomContractIds });
const createBill = (roomContractIds: string[] = [scenario.contractId]) =>
  request(app, 'POST', billUrl(scenario.projectId), { token: financeToken, headers: idempotencyKey('bill'), body: period(roomContractIds) });
const collect = (itemId: string, amount: string, options: { projectId?: string; token?: string; channel?: string; expectedVersion?: number; headers?: Record<string, string> } = {}) =>
  request(app, 'POST', collectUrl(options.projectId ?? scenario.projectId), {
    token: options.token ?? financeToken, headers: options.headers ?? idempotencyKey('collect'),
    body: { itemId, amount, collectionChannel: options.channel ?? 'CORPORATE_TRANSFER', expectedVersion: options.expectedVersion ?? 0 },
  });
const billAudits = () => prisma.auditLog.findMany({ where: { actionCode: 'bill:collect' }, orderBy: { seqNo: 'asc' } });

async function createOccupancy(tag: string): Promise<string> {
  const { id: _roomId, createdAt: _roomCreatedAt, updatedAt: _roomUpdatedAt, ...roomFields } = await prisma.room.findUniqueOrThrow({ where: { id: scenario.roomId } });
  const room = await prisma.room.create({ data: { ...roomFields, roomNumber: `测试-勿用-15-02-01-${tag}`, floor: 2, unitNo: 1 } });
  const { id: _tenantId, createdAt: _tenantCreatedAt, updatedAt: _tenantUpdatedAt, version: _tenantVersion, ...tenantFields } = await prisma.tenant.findUniqueOrThrow({ where: { id: scenario.tenantRefId } });
  const household = await prisma.tenantHousehold.create({ data: { projectId: scenario.projectId, householdKeyCipher: encryptPii('测试-勿用-户2'), householdBlindIndex: `hb2-${tag}` } });
  const tenant = await prisma.tenant.create({ data: { ...tenantFields, householdId: household.id, archiveLabel: `测试-勿用-归档2-${tag}`, nameBlindIndex: `nb2-${tag}`, idCardBlindIndex: `ib2-${tag}`, phoneBlindIndex: `pb2-${tag}`, stage: 'APPROVED' } });
  const { id: _contractId, createdAt: _contractCreatedAt, updatedAt: _contractUpdatedAt, version: _contractVersion, ...contractFields } = await prisma.contract.findUniqueOrThrow({ where: { id: scenario.contractId } });
  const contract = await prisma.contract.create({ data: { ...contractFields, contractNo: `测试-勿用-HT2-${tag}`, roomId: room.id, tenantRefId: tenant.id } });
  return contract.id;
}

beforeAll(async () => { harness = await createBillingHarness(SCHEMA_NAME); app = harness.app; prisma = harness.prisma; });
afterAll(async () => { await disposeBillingHarness(harness); });
beforeEach(async () => {
  await resetBillingData(harness);
  scenario = await seedBillingScenario(prisma);
  subjectId = (await prisma.enterpriseSettlementSubject.create({ data: { projectId: scenario.projectId, subjectName: '测试-勿用-单位A', billingCycle: 'QUARTERLY' } })).id;
  financeToken = (await createStaffToken(app, prisma, ['FINANCE'], [scenario.projectId])).token;
  allProjectsToken = (await createStaffToken(app, prisma, ['FINANCE'], [], 'ALL_PROJECTS')).token;
  leasingToken = (await createStaffToken(app, prisma, ['LEASING'], [scenario.projectId])).token;
  managerToken = (await createStaffToken(app, prisma, ['BUSINESS_MANAGER'], [scenario.projectId])).token;
  regionalToken = (await createStaffToken(app, prisma, ['REGIONAL_MANAGER'], [scenario.projectId])).token;
});

describe('RQ-008 #76 单位整租按职工收款（真 PG 集成，AC-4）', () => {
  it('AC-4 两间 4400.00 按职工分批收款：总额守恒、Collection 归属、审计金额', async () => {
    const secondContract = await createOccupancy('ac4');
    const bill = dataOf<BillView>(await createBill([scenario.contractId, secondContract]));
    const firstItem = bill.items.find((item) => item.contractId === scenario.contractId)!;
    const secondItem = bill.items.find((item) => item.contractId === secondContract)!;
    expect([bill.totalAmount, bill.receivedAmount, bill.version]).toEqual(['4400.00', '0.00', 0]);
    const partial = await collect(firstItem.itemId, '1200.00');
    expect(partial.status).toBe(201);
    expect(dataOf<CollectionView>(partial)).toMatchObject({ billId: bill.billId, itemId: firstItem.itemId, amount: '1200.00', itemReceivedAmount: '1200.00', totalReceivedAmount: '1200.00', version: 1 });
    const row = await prisma.collection.findFirstOrThrow({ where: { projectId: scenario.projectId } });
    expect(row).toMatchObject({ enterpriseBillId: bill.billId, contractId: scenario.contractId, collectionChannel: 'CORPORATE_TRANSFER', operatorNameMasked: maskName('测试-勿用-员工') });
    const audits = await billAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ resourceType: 'ENTERPRISE_BILL', resourceId: bill.billId, projectId: scenario.projectId });
    expect([audits[0].amountBefore?.toFixed(2), audits[0].amountAfter?.toFixed(2)]).toEqual(['0.00', '1200.00']);
    expect((await collect(secondItem.itemId, '2200.00', { expectedVersion: 1 })).status).toBe(201);
    const final = dataOf<CollectionView>(await collect(firstItem.itemId, '1000.00', { expectedVersion: 2 }));
    expect([final.itemReceivedAmount, final.totalReceivedAmount, final.version]).toEqual(['2200.00', '4400.00', 3]);
    const stored = await prisma.enterpriseConsolidatedBill.findUniqueOrThrow({ where: { id: bill.billId }, include: { items: true } });
    expect([stored.receivedAmount.toFixed(2), stored.version]).toEqual(['4400.00', 3]);
    expect(addMoney(stored.items[0].receivedAmount.toFixed(2), stored.items[1].receivedAmount.toFixed(2))).toBe('4400.00');
  });

  it('超额/零金额 400 INVALID_AMOUNT，账单与收款零写入', async () => {
    const bill = dataOf<BillView>(await createBill());
    const item = bill.items[0];
    for (const amount of ['2400.00', '0.00']) {
      const res = await collect(item.itemId, amount);
      expect([res.status, res.body.error?.code]).toEqual([400, 'INVALID_AMOUNT']);
    }
    const stored = await prisma.enterpriseConsolidatedBill.findUniqueOrThrow({ where: { id: bill.billId } });
    expect([stored.receivedAmount.toFixed(2), stored.version]).toEqual(['0.00', 0]);
    expect(await prisma.collection.count()).toBe(0);
    expect(await billAudits()).toHaveLength(0);
  });

  it('版本冲突/明细不存在/跨项目明细：409 VERSION_CONFLICT、400 VALIDATION_ERROR、403 AUTH_FORBIDDEN', async () => {
    const bill = dataOf<BillView>(await createBill());
    const stale = await collect(bill.items[0].itemId, '100.00', { expectedVersion: 1 });
    expect([stale.status, stale.body.error?.code]).toEqual([409, 'VERSION_CONFLICT']);
    const missing = await collect(randomUUID(), '100.00');
    expect([missing.status, missing.body.error?.code]).toEqual([400, 'VALIDATION_ERROR']);
    const projectB = await seedBillingScenario(prisma);
    const projectBAll = await createStaffToken(app, prisma, ['FINANCE'], [], 'ALL_PROJECTS');
    subjectId = (await prisma.enterpriseSettlementSubject.create({ data: { projectId: projectB.projectId, subjectName: '测试-勿用-单位B', billingCycle: 'MONTHLY' } })).id;
    const foreignResponse = await request(app, 'POST', billUrl(projectB.projectId), { token: projectBAll.token, headers: idempotencyKey('foreign'), body: period([projectB.contractId]) });
    expect([foreignResponse.status, foreignResponse.body.error?.code]).toEqual([201, undefined]);
    const foreignBill = dataOf<BillView>(foreignResponse);
    const cross = await collect(foreignBill.items[0].itemId, '100.00');
    expect([cross.status, cross.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    expect(await prisma.collection.count()).toBe(0);
    expect(await billAudits()).toHaveLength(0);
  });

  it('幂等：同键同载荷重放返回同一 Collection，异载荷 409 CONFLICT', async () => {
    const bill = dataOf<BillView>(await createBill());
    const headers = idempotencyKey('replay');
    const first = await collect(bill.items[0].itemId, '1200.00', { headers });
    const replay = await collect(bill.items[0].itemId, '1200.00', { headers });
    expect([replay.status, dataOf<CollectionView>(replay).collectionId]).toEqual([201, dataOf<CollectionView>(first).collectionId]);
    expect(await prisma.collection.count()).toBe(1);
    expect(await billAudits()).toHaveLength(1);
    const conflict = await collect(bill.items[0].itemId, '100.00', { headers });
    expect([conflict.status, conflict.body.error?.code]).toEqual([409, 'CONFLICT']);
    const stored = await prisma.enterpriseConsolidatedBill.findUniqueOrThrow({ where: { id: bill.billId } });
    expect([stored.receivedAmount.toFixed(2), stored.version]).toEqual(['1200.00', 1]);
  });

  it('财务角色隔离与项目范围：写仅 FINANCE，LEASING/BM/RM 403，跨项目与不存在项目 403', async () => {
    const bill = dataOf<BillView>(await createBill());
    const item = bill.items[0].itemId;
    for (const token of [leasingToken, managerToken, regionalToken]) {
      const denied = await collect(item, '100.00', { token });
      expect([denied.status, denied.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    }
    expect((await collect(item, '100.00')).status).toBe(201);
    const projectB = await seedBillingScenario(prisma);
    const cross = await collect(item, '100.00', { projectId: projectB.projectId });
    expect([cross.status, cross.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    const missing = await collect(item, '100.00', { projectId: randomUUID(), token: allProjectsToken });
    expect([missing.status, missing.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
  });

  it('审计写入失败时收款事务回滚，返回 500 AUDIT_WRITE_FAILED 且零收款', async () => {
    const bill = dataOf<BillView>(await createBill());
    await harness.migrator.$executeRawUnsafe(`ALTER TABLE "${SCHEMA_NAME}"."audit_logs" RENAME TO "audit_logs_off"`);
    try {
      const res = await collect(bill.items[0].itemId, '1200.00');
      expect([res.status, res.body.error?.code]).toEqual([500, 'AUDIT_WRITE_FAILED']);
    } finally {
      await harness.migrator.$executeRawUnsafe(`ALTER TABLE "${SCHEMA_NAME}"."audit_logs_off" RENAME TO "audit_logs"`);
    }
    const stored = await prisma.enterpriseConsolidatedBill.findUniqueOrThrow({ where: { id: bill.billId }, include: { items: true } });
    expect([stored.receivedAmount.toFixed(2), stored.version, stored.items[0].receivedAmount.toFixed(2)]).toEqual(['0.00', 0, '0.00']);
    expect(await prisma.collection.count()).toBe(0);
  });
});
