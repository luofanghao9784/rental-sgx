import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { BillingService, type BillingActor } from '../../src/billing/billing.service';
import { DomainHttpException } from '../../src/common/http-envelope';
import {
  createBillingHarness,
  createStaffToken,
  disposeBillingHarness,
  idempotencyKey,
  request,
  resetBillingData,
  seedBillingScenario,
  TEST_CLOCK,
  type BillingHarness,
  type BillingScenario,
} from './billing-pg-harness';

const SCHEMA_NAME = `sgx_test_billing_settle_${randomUUID().slice(0, 8)}`;

let harness: BillingHarness;
let app: NestFastifyApplication;
let prisma: BillingHarness['prisma'];
let service: BillingService;
let scenario: BillingScenario;
let leasingToken: string;
let financeToken: string;
let financeStaffId: string;

interface BillRow {
  id: string;
  billKind: 'RENT' | 'DEPOSIT' | 'OTHER';
  periodNo: number;
  version: number;
  receivableAmount: string;
}

const generateUrl = (contractId: string) => `/api/v1/contracts/${contractId}/bills/generate`;
const signingUrl = (contractId: string) => `/api/v1/contracts/${contractId}/signing-collections`;
const accrueUrl = (billId: string) => `/api/v1/bills/${billId}/late-fee/accrue`;
const waiversUrl = (billId: string) => `/api/v1/bills/${billId}/waivers`;
const generate = () => request(app, 'POST', generateUrl(scenario.contractId), { token: leasingToken, headers: idempotencyKey('gen'), body: { expectedContractVersion: 0 } });
const bills = () => prisma.bill.findMany({ where: { contractId: scenario.contractId }, orderBy: { periodNo: 'asc' } }) as unknown as Promise<BillRow[]>;
const auditsOf = (actionCode: string) => prisma.auditLog.findMany({ where: { actionCode }, orderBy: { seqNo: 'asc' } });
const firstRent = async () => (await bills()).find((bill) => bill.billKind === 'RENT' && bill.periodNo === 1)!;
const depositBill = async () => (await bills()).find((bill) => bill.billKind === 'DEPOSIT')!;
const actor = (): BillingActor => ({ actorType: 'INTERNAL_STAFF', actorId: financeStaffId, roles: ['FINANCE'], projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [scenario.projectId] } });

async function expectDomainError(promise: Promise<unknown>, status: number, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    expect((error as DomainHttpException).getStatus()).toBe(status);
    expect((error as DomainHttpException).errorCode).toBe(code);
    return;
  }
  throw new Error('预期的领域拒绝未抛出');
}

beforeAll(async () => {
  harness = await createBillingHarness(SCHEMA_NAME);
  app = harness.app;
  prisma = harness.prisma;
  service = app.get(BillingService);
});

afterAll(async () => {
  await disposeBillingHarness(harness);
});

beforeEach(async () => {
  await resetBillingData(harness);
  scenario = await seedBillingScenario(prisma);
  leasingToken = (await createStaffToken(app, prisma, ['LEASING'], [scenario.projectId])).token;
  const finance = await createStaffToken(app, prisma, ['FINANCE'], [scenario.projectId]);
  financeToken = finance.token;
  financeStaffId = finance.staffId;
  expect((await generate()).status).toBe(201);
});

describe('RQ-008 签约首日合并收款（真 PG 集成，AC-2：4100 算例 + 定金抵扣）', () => {
  it('4100.00 = 首期 3600（定金抵 500 + 现金 3100）+ 押金 1000，两单分别结清并各写 collect 审计', async () => {
    const rentBill = await firstRent();
    const deposit = await depositBill();
    const headers = idempotencyKey('signing');
    const body = {
      amount: '4100.00', collectionChannel: 'CORPORATE_TRANSFER', expectedContractVersion: 0,
      expectedBillVersions: [{ billId: deposit.id, expectedVersion: 0 }, { billId: rentBill.id, expectedVersion: 0 }],
    };
    const res = await request(app, 'POST', signingUrl(scenario.contractId), { token: financeToken, headers, body });
    expect(res.status).toBe(201);
    const data = res.body.data as { totalAmount: string; collections: Array<Record<string, unknown>> };
    expect(data.totalAmount).toBe('4100.00');
    expect(data.collections).toHaveLength(2);
    const rent = await prisma.bill.findUniqueOrThrow({ where: { id: rentBill.id } });
    const depositRow = await prisma.bill.findUniqueOrThrow({ where: { id: deposit.id } });
    expect(toMoneyStr(rent.receivedAmount)).toBe('3600.00');
    expect(rent.status).toBe('PAID');
    expect(toMoneyStr(depositRow.receivedAmount)).toBe('1000.00');
    expect(depositRow.status).toBe('PAID');
    const collections = await prisma.collection.findMany({ where: { contractId: scenario.contractId }, orderBy: { amount: 'asc' } });
    expect(collections.map((row) => toMoneyStr(row.amount))).toEqual(['1000.00', '3100.00']);
    expect(collections.every((row) => row.idempotencyKey.startsWith(Object.values(headers)[0]!))).toBe(true);
    const collectAudits = await auditsOf('bill:collect');
    expect(collectAudits).toHaveLength(2);
    // 审计 delta 按账单 receivedAmount 变化计：首期含定金抵扣 500，故为 3600；押金 1000。
    expect(collectAudits.map((audit) => toMoneyStr(audit.deltaAmount!)).sort()).toEqual(['1000.00', '3600.00']);
    const replay = await request(app, 'POST', signingUrl(scenario.contractId), { token: financeToken, headers, body });
    expect(replay.status).toBe(201);
    expect((replay.body.data as { collections: Array<Record<string, unknown>> }).collections.map((row) => row.collectionId)).toEqual(data.collections.map((row) => row.collectionId));
    expect(await prisma.collection.count({ where: { contractId: scenario.contractId } })).toBe(2);
    expect(await auditsOf('bill:collect')).toHaveLength(2);
  });

  it('收款金额与应缴不一致返回 400 INVALID_AMOUNT 且零写入', async () => {
    const rentBill = await firstRent();
    const deposit = await depositBill();
    const res = await request(app, 'POST', signingUrl(scenario.contractId), {
      token: financeToken, headers: idempotencyKey('signing-bad'),
      body: { amount: '4000.00', collectionChannel: 'CORPORATE_TRANSFER', expectedContractVersion: 0, expectedBillVersions: [{ billId: deposit.id, expectedVersion: 0 }, { billId: rentBill.id, expectedVersion: 0 }] },
    });
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe('INVALID_AMOUNT');
    expect(await prisma.collection.count()).toBe(0);
  });
});

describe('RQ-008 逾期违约金加行（真 PG 集成，AC-4）', () => {
  it('逾期 5 天加 LATE_FEE 行 120.00：不动原租金行、审计有符号 delta、同日重复调用幂等', async () => {
    const bill = await firstRent();
    await prisma.bill.update({ where: { id: bill.id }, data: { dueDate: new Date('2026-12-03') } });
    const res = await request(app, 'POST', accrueUrl(bill.id), { token: financeToken, headers: idempotencyKey('late5'), body: { expectedVersion: 0 } });
    expect(res.status).toBe(200);
    const data = res.body.data as Record<string, unknown>;
    expect(data).toMatchObject({ overdueDays: 5, accruedAmount: '120.00', addedLine: true, receivableAmount: '3720.00', currentDebt: '3720.00', terminable: false, version: 1 });
    const lines = await prisma.billLine.findMany({ where: { billId: bill.id }, orderBy: { createdAt: 'asc' } });
    expect(lines.map((line) => [line.lineKind, toMoneyStr(line.amount)])).toEqual([['RENT', '3600.00'], ['LATE_FEE', '120.00']]);
    const audits = await auditsOf('bill:late_fee_accrue');
    expect(audits).toHaveLength(1);
    expect(toMoneyStr(audits[0].deltaAmount!)).toBe('120.00');
    const again = await request(app, 'POST', accrueUrl(bill.id), { token: financeToken, headers: idempotencyKey('late5b'), body: { expectedVersion: 1 } });
    expect(again.status).toBe(200);
    expect(again.body.data).toMatchObject({ addedLine: false, accruedAmount: '120.00', version: 1 });
    expect(await prisma.billLine.count({ where: { billId: bill.id } })).toBe(2);
    expect(await auditsOf('bill:late_fee_accrue')).toHaveLength(1);
  });

  it('逾期 13 天违约金 312.00 且 terminable=true；未逾期账单不加行', async () => {
    const bill = await secondRent();
    await prisma.bill.update({ where: { id: bill.id }, data: { dueDate: new Date('2026-11-25') } });
    const res = await request(app, 'POST', accrueUrl(bill.id), { token: financeToken, headers: idempotencyKey('late13'), body: { expectedVersion: 0 } });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ overdueDays: 13, accruedAmount: '312.00', addedLine: true, terminable: true });
    const future = await createFutureBill('2026-12-31');
    const none = await request(app, 'POST', accrueUrl(future), { token: financeToken, headers: idempotencyKey('late0'), body: { expectedVersion: 0 } });
    expect(none.status).toBe(200);
    expect(none.body.data).toMatchObject({ overdueDays: 0, accruedAmount: '0.00', addedLine: false });
    expect(await prisma.billLine.count({ where: { billId: future, lineKind: 'LATE_FEE' } })).toBe(0);
  });

  async function secondRent() { return (await bills())[2]!; }
  async function createFutureBill(dueDate: string): Promise<string> {
    const bill = await prisma.bill.create({ data: { billNo: `${scenario.contractNo}-R99`, projectId: scenario.projectId, contractId: scenario.contractId, roomId: (await prisma.contract.findUniqueOrThrow({ where: { id: scenario.contractId } })).roomId, tenantRefId: scenario.tenantRefId, billKind: 'RENT', periodNo: 99, periodStart: new Date('2027-01-01'), periodEnd: new Date('2027-03-31'), dueDate: new Date(dueDate), monthlyRent: '1200.00', receivableAmount: '3600.00', status: 'UNPAID' } });
    return bill.id;
  }
});

describe('RQ-008 减免与守恒（真 PG 集成，AC-4：billing:waive PENDING fail-closed + 服务级成功）', () => {
  it('HTTP 减免在矩阵 PENDING 下对 FINANCE/LEASING 均 403；服务级减免写负数 delta 审计与减免行', async () => {
    const bill = await firstRent();
    for (const token of [financeToken, leasingToken]) {
      const denied = await request(app, 'POST', waiversUrl(bill.id), { token, headers: idempotencyKey('waive-http'), body: { amount: '100.00', reason: '测试-勿用-减免', expectedVersion: 0 } });
      expect(denied.status).toBe(403);
      expect(denied.body.error?.code).toBe('AUTH_FORBIDDEN');
    }
    const waiver = await service.waiveBill(bill.id, { actor: actor(), body: { amount: '100.00', reason: '测试-勿用-减免', expectedVersion: 0 }, idempotencyKey: 'idem-测试-勿用-waiver-1', requestId: '测试-勿用-请求' });
    expect(waiver).toMatchObject({ amount: '100.00', waivedAmount: '100.00', remainingDebt: '3500.00', settled: false, status: 'OVERDUE', version: 1 });
    const audits = await auditsOf('bill:waive');
    expect(audits).toHaveLength(1);
    expect(toMoneyStr(audits[0].deltaAmount!)).toBe('-100.00');
    const replay = await service.waiveBill(bill.id, { actor: actor(), body: { amount: '100.00', reason: '测试-勿用-减免', expectedVersion: 0 }, idempotencyKey: 'idem-测试-勿用-waiver-1', requestId: '测试-勿用-请求' });
    expect(replay.waiverId).toBe(waiver.waiverId);
    expect(await prisma.billWaiver.count()).toBe(1);
    expect(await auditsOf('bill:waive')).toHaveLength(1);
    await expectDomainError(service.waiveBill(bill.id, { actor: actor(), body: { amount: '9999.00', reason: '测试-勿用-减免', expectedVersion: 1 }, idempotencyKey: 'idem-测试-勿用-waiver-2', requestId: '测试-勿用-请求' }), 400, 'REDUCTION_EXCEEDS_PRINCIPAL');
    await expectDomainError(service.waiveBill(bill.id, { actor: actor(), body: { amount: '0.00', reason: '测试-勿用-减免', expectedVersion: 1 }, idempotencyKey: 'idem-测试-勿用-waiver-3', requestId: '测试-勿用-请求' }), 400, 'INVALID_AMOUNT');
    expect(await prisma.billWaiver.count()).toBe(1);
  });

  it('全流程后账单/行/收款/减免数量守恒，原租金行金额未被改写', async () => {
    const rentBill = await firstRent();
    const deposit = await depositBill();
    await request(app, 'POST', signingUrl(scenario.contractId), {
      token: financeToken, headers: idempotencyKey('signing'),
      body: { amount: '4100.00', collectionChannel: 'CORPORATE_TRANSFER', expectedContractVersion: 0, expectedBillVersions: [{ billId: deposit.id, expectedVersion: 0 }, { billId: rentBill.id, expectedVersion: 0 }] },
    });
    const second = (await bills())[2]!;
    await prisma.bill.update({ where: { id: second.id }, data: { dueDate: new Date('2026-12-03') } });
    await request(app, 'POST', accrueUrl(second.id), { token: financeToken, headers: idempotencyKey('late'), body: { expectedVersion: 0 } });
    await service.waiveBill(second.id, { actor: actor(), body: { amount: '50.00', reason: '测试-勿用-减免', expectedVersion: 1 }, idempotencyKey: 'idem-测试-勿用-waiver-final', requestId: '测试-勿用-请求' });
    expect(await prisma.bill.count({ where: { contractId: scenario.contractId } })).toBe(5);
    expect(await prisma.billLine.count({ where: { bill: { contractId: scenario.contractId } } })).toBe(6);
    expect(await prisma.collection.count({ where: { contractId: scenario.contractId } })).toBe(2);
    expect(await prisma.billWaiver.count()).toBe(1);
    const rentLines = await prisma.billLine.findMany({ where: { billId: rentBill.id } });
    expect(rentLines.map((line) => [line.lineKind, toMoneyStr(line.amount)])).toEqual([['RENT', '3600.00']]);
    expect(TEST_CLOCK.now()).toBeInstanceOf(Date);
  });
});
