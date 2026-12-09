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

const SCHEMA_NAME = `sgx_test_enterprise_bill_${randomUUID().slice(0, 8)}`;
let harness: BillingHarness;
let app: NestFastifyApplication;
let prisma: BillingHarness['prisma'];
let scenario: BillingScenario;
let subjectId: string;
let financeToken: string;
let leasingToken: string;
let managerToken: string;
let regionalToken: string;
let allProjectsToken: string;

interface BillView { billId: string; subjectName: string; billingCycle: string; periodStart: string; periodEnd: string; dueDate: string; totalRent: string; totalDeposit: string; totalAmount: string; receivedAmount: string; version: number; items: Array<{ itemId: string; contractId: string; tenantRefId: string; employeeNameMasked: string; rentAmount: string; depositAmount: string; receivedAmount: string; outstandingAmount: string }> }
const dataOf = (res: HttpResult): BillView => res.body.data as unknown as BillView;
const url = (projectId: string) => `/api/v1/projects/${projectId}/enterprise-bills`;
const post = (projectId: string, body: Record<string, unknown>, token = financeToken, headers = idempotencyKey('ent')) => request(app, 'POST', url(projectId), { token, headers, body });
const billAudits = () => prisma.auditLog.findMany({ where: { actionCode: 'enterprise_bill:generate' }, orderBy: { seqNo: 'asc' } });
const period = (start = '2026-10-01', end = '2026-12-31', extra: Record<string, unknown> = {}) => ({ subjectId, periodStart: start, periodEnd: end, billingCycle: 'QUARTERLY', roomContractIds: [scenario.contractId], ...extra });

async function createOccupancy(tag: string, reuseTenant?: string): Promise<string> {
  const { id: _roomId, createdAt: _roomCreatedAt, updatedAt: _roomUpdatedAt, ...roomFields } = await prisma.room.findUniqueOrThrow({ where: { id: scenario.roomId } });
  const room = await prisma.room.create({ data: { ...roomFields, roomNumber: `测试-勿用-15-02-01-${tag}`, floor: 2, unitNo: 1 } });
  let tenantRefId = reuseTenant;
  if (!tenantRefId) {
    const { id: _tenantId, createdAt: _tenantCreatedAt, updatedAt: _tenantUpdatedAt, version: _tenantVersion, ...tenantFields } = await prisma.tenant.findUniqueOrThrow({ where: { id: scenario.tenantRefId } });
    const household = await prisma.tenantHousehold.create({ data: { projectId: scenario.projectId, householdKeyCipher: encryptPii('测试-勿用-户2'), householdBlindIndex: `hb2-${tag}` } });
    const tenant = await prisma.tenant.create({ data: { ...tenantFields, householdId: household.id, archiveLabel: `测试-勿用-归档2-${tag}`, nameBlindIndex: `nb2-${tag}`, idCardBlindIndex: `ib2-${tag}`, phoneBlindIndex: `pb2-${tag}`, stage: 'APPROVED' } });
    tenantRefId = tenant.id;
  }
  const { id: _contractId, createdAt: _contractCreatedAt, updatedAt: _contractUpdatedAt, version: _contractVersion, ...contractFields } = await prisma.contract.findUniqueOrThrow({ where: { id: scenario.contractId } });
  const contract = await prisma.contract.create({ data: { ...contractFields, contractNo: `测试-勿用-HT2-${tag}`, roomId: room.id, tenantRefId } });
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

describe('RQ-008 #76 单位整租汇总账单（真 PG 集成，AC-4）', () => {
  it('AC-4 两间 2400/押金 2000 汇总守恒，按职工/房间拆分、脱敏姓名、默认到期日与审计', async () => {
    const secondContract = await createOccupancy('ac4');
    const response = await post(scenario.projectId, period('2026-10-01', '2026-12-31', { roomContractIds: [scenario.contractId, secondContract] }));
    expect(response.status).toBe(201);
    const bill = dataOf(response);
    expect([bill.totalRent, bill.totalDeposit, bill.totalAmount, bill.receivedAmount]).toEqual(['2400.00', '2000.00', '4400.00', '0.00']);
    expect([bill.periodStart, bill.periodEnd, bill.dueDate]).toEqual(['2026-10-01', '2026-12-31', '2026-10-01']);
    expect(bill.items).toHaveLength(2);
    for (const item of bill.items) {
      expect(item).toMatchObject({ rentAmount: '1200.00', depositAmount: '1000.00', receivedAmount: '0.00', outstandingAmount: '2200.00', employeeNameMasked: maskName('测试-勿用-租客') });
    }
    expect(addMoney(bill.items[0].rentAmount, bill.items[1].rentAmount)).toBe(bill.totalRent);
    expect(addMoney(bill.totalRent, bill.totalDeposit)).toBe(bill.totalAmount);
    const audits = await billAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ resourceType: 'ENTERPRISE_BILL', projectId: scenario.projectId });
    expect([audits[0].amountBefore?.toFixed(2), audits[0].amountAfter?.toFixed(2)]).toEqual(['0.00', '4400.00']);
    expect(audits[0].actorNameMasked).toBe(maskName('测试-勿用-员工'));
  });

  it('幂等：同键同载荷重放返回同一账单，异载荷 409 CONFLICT', async () => {
    const headers = idempotencyKey('replay');
    const body = period();
    const first = await post(scenario.projectId, body, financeToken, headers);
    expect(first.status).toBe(201);
    const replay = await post(scenario.projectId, body, financeToken, headers);
    expect([replay.status, dataOf(replay).billId]).toEqual([201, dataOf(first).billId]);
    expect(await prisma.enterpriseConsolidatedBill.count({ where: { projectId: scenario.projectId } })).toBe(1);
    expect(await billAudits()).toHaveLength(1);
    const conflict = await post(scenario.projectId, period('2026-10-01', '2026-12-31', { billingCycle: 'MONTHLY' }), financeToken, headers);
    expect([conflict.status, conflict.body.error?.code]).toEqual([409, 'CONFLICT']);
  });

  it('重复账期：同主体同账期不同幂等键 409 CONFLICT，零重复写入', async () => {
    expect((await post(scenario.projectId, period())).status).toBe(201);
    const duplicate = await post(scenario.projectId, period(), financeToken, idempotencyKey('dup'));
    expect([duplicate.status, duplicate.body.error?.code]).toEqual([409, 'CONFLICT']);
    expect(await prisma.enterpriseConsolidatedBill.count({ where: { projectId: scenario.projectId } })).toBe(1);
    expect(await prisma.enterpriseConsolidatedBillItem.count()).toBe(1);
  });

  it('参数校验：重复合同/跨项目合同/其他项目主体/空周期均 400，显式 dueDate 生效', async () => {
    const secondContract = await createOccupancy('validation');
    const duplicateRoom = await post(scenario.projectId, period('2026-10-01', '2026-12-31', { roomContractIds: [scenario.contractId, scenario.contractId] }));
    expect([duplicateRoom.status, duplicateRoom.body.error?.code]).toEqual([400, 'VALIDATION_ERROR']);
    const projectB = await seedBillingScenario(prisma);
    const foreignContract = await post(scenario.projectId, period('2026-10-01', '2026-12-31', { roomContractIds: [projectB.contractId] }));
    expect([foreignContract.status, foreignContract.body.error?.code]).toEqual([400, 'VALIDATION_ERROR']);
    const foreignSubject = (await prisma.enterpriseSettlementSubject.create({ data: { projectId: projectB.projectId, subjectName: '测试-勿用-单位B', billingCycle: 'MONTHLY' } })).id;
    const subjectDenied = await post(scenario.projectId, period('2026-10-01', '2026-12-31', { subjectId: foreignSubject }));
    expect([subjectDenied.status, subjectDenied.body.error?.code]).toEqual([400, 'VALIDATION_ERROR']);
    const emptyCycle = await post(scenario.projectId, period('2026-10-01', '2026-12-31', { roomContractIds: [secondContract], billingCycle: ' ' }));
    expect([emptyCycle.status, emptyCycle.body.error?.code]).toEqual([400, 'VALIDATION_ERROR']);
    const explicitDue = await post(scenario.projectId, period('2027-01-01', '2027-03-31', { roomContractIds: [secondContract], dueDate: '2027-01-15' }));
    expect([explicitDue.status, dataOf(explicitDue).dueDate]).toEqual([201, '2027-01-15']);
  });

  it('一期一职工一间：同一职工对应多间房 400 BILL_TOTAL_MISMATCH', async () => {
    const sameTenantContract = await createOccupancy('same-tenant', scenario.tenantRefId);
    const response = await post(scenario.projectId, period('2026-10-01', '2026-12-31', { roomContractIds: [scenario.contractId, sameTenantContract] }));
    expect([response.status, response.body.error?.code]).toEqual([400, 'BILL_TOTAL_MISMATCH']);
    expect(await prisma.enterpriseConsolidatedBill.count()).toBe(0);
  });

  it('财务角色隔离与项目范围：写仅 FINANCE，LEASING/BM/RM 403，跨项目与不存在项目 403', async () => {
    const body = period();
    for (const token of [leasingToken, managerToken, regionalToken]) {
      const denied = await post(scenario.projectId, body, token);
      expect([denied.status, denied.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    }
    expect((await post(scenario.projectId, body)).status).toBe(201);
    const projectB = await seedBillingScenario(prisma);
    const cross = await post(projectB.projectId, period(), financeToken);
    expect([cross.status, cross.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    const missing = await post(randomUUID(), period(), allProjectsToken);
    expect([missing.status, missing.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
  });
});
