import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { maskName } from '@sgx/domain-rules/masking';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createBillingHarness,
  createStaffToken,
  disposeBillingHarness,
  idempotencyKey,
  request,
  resetBillingData,
  seedBillingScenario,
  type BillingHarness,
  type BillingScenario,
} from './billing-pg-harness';

const SCHEMA_NAME = `sgx_test_invoice_mark_${randomUUID().slice(0, 8)}`;

let harness: BillingHarness;
let app: NestFastifyApplication;
let prisma: BillingHarness['prisma'];
let scenario: BillingScenario;
let projectB: BillingScenario;
let financeToken: string;
let allProjectsFinanceToken: string;
let leasingToken: string;
let managerToken: string;
let regionalToken: string;

type JsonData = Record<string, unknown>;

const markUrl = (billId: string) => `/api/v1/bills/${billId}/invoice-mark`;
const dataOf = (body: { data?: JsonData }): JsonData => body.data as JsonData;

async function seedBill(target: BillingScenario, overrides: Record<string, unknown> = {}) {
  return prisma.bill.create({
    data: {
      billNo: `测试-勿用-INV-${randomUUID().slice(0, 8)}`,
      projectId: target.projectId,
      contractId: target.contractId,
      roomId: target.roomId,
      tenantRefId: target.tenantRefId,
      billKind: 'RENT',
      periodNo: 1,
      periodStart: new Date('2026-03-10'),
      periodEnd: new Date('2026-06-09'),
      dueDate: new Date('2026-03-10'),
      monthlyRent: '1200.00',
      receivableAmount: '3600.00',
      status: 'UNPAID',
      ...overrides,
    },
  });
}

const mark = (billId: string, body: Record<string, unknown>, token = financeToken, headers = idempotencyKey('inv')) =>
  request(app, 'PATCH', markUrl(billId), { token, headers, body });

const invoiceAudits = () => prisma.auditLog.findMany({ where: { actionCode: 'bill:invoice_mark' }, orderBy: { seqNo: 'asc' } });

beforeAll(async () => {
  harness = await createBillingHarness(SCHEMA_NAME);
  app = harness.app;
  prisma = harness.prisma;
});

afterAll(async () => {
  await disposeBillingHarness(harness);
});

beforeEach(async () => {
  await resetBillingData(harness);
  scenario = await seedBillingScenario(prisma);
  projectB = await seedBillingScenario(prisma);
  financeToken = (await createStaffToken(app, prisma, ['FINANCE'], [scenario.projectId])).token;
  allProjectsFinanceToken = (await createStaffToken(app, prisma, ['FINANCE'], [], 'ALL_PROJECTS')).token;
  leasingToken = (await createStaffToken(app, prisma, ['LEASING'], [scenario.projectId])).token;
  managerToken = (await createStaffToken(app, prisma, ['BUSINESS_MANAGER'], [scenario.projectId])).token;
  regionalToken = (await createStaffToken(app, prisma, ['REGIONAL_MANAGER'], [scenario.projectId])).token;
});

describe('RQ-008 #74 账单发票标记（真 PG 集成，AC-4）', () => {
  it('FINANCE 标记三字段并关联发票记录：落库、版本+1、审计 bill:invoice_mark money null', async () => {
    const bill = await seedBill(scenario);
    const invoiceRecordId = randomUUID();
    const res = await mark(bill.id, { invoiceRequired: true, invoiceType: 'VAT_SPECIAL', invoiceIssued: true, invoiceRecordId, expectedVersion: 0 });
    expect(res.status).toBe(200);
    expect(dataOf(res.body)).toMatchObject({ billId: bill.id, invoiceRequired: true, invoiceType: 'VAT_SPECIAL', invoiceIssued: true, invoiceRecordId, version: 1 });
    const row = await prisma.bill.findUniqueOrThrow({ where: { id: bill.id } });
    expect([row.invoiceRequired, row.invoiceType, row.invoiceIssued, row.invoiceRecordId, row.version]).toEqual([true, 'VAT_SPECIAL', true, invoiceRecordId, 1]);
    const audits = await invoiceAudits();
    expect(audits).toHaveLength(1);
    expect([audits[0].resourceType, audits[0].resourceId, audits[0].projectId, audits[0].roomId]).toEqual(['BILL', bill.id, scenario.projectId, scenario.roomId]);
    expect([audits[0].amountBefore, audits[0].amountAfter, audits[0].deltaAmount]).toEqual([null, null, null]);
    expect(audits[0].actorNameMasked).toBe(maskName('测试-勿用-员工'));
  });

  it('重复标记幂等：同键重放与同载荷新键均返回原结果，不重复写审计', async () => {
    const bill = await seedBill(scenario);
    const body = { invoiceRequired: true, invoiceType: 'VAT_SPECIAL', invoiceIssued: true, invoiceRecordId: null, expectedVersion: 0 };
    const headers = idempotencyKey('replay');
    expect((await mark(bill.id, body, financeToken, headers)).status).toBe(200);
    const replay = await mark(bill.id, { ...body, expectedVersion: 1 }, financeToken, headers);
    expect(replay.status).toBe(200);
    expect(dataOf(replay.body).version).toBe(1);
    const stateReplay = await mark(bill.id, { ...body, expectedVersion: 1 }, financeToken, idempotencyKey('replay-state'));
    expect(stateReplay.status).toBe(200);
    expect(dataOf(stateReplay.body).version).toBe(1);
    expect((await invoiceAudits()).length).toBe(1);
  });

  it('同一幂等键携带不同载荷返回 409 CONFLICT', async () => {
    const bill = await seedBill(scenario);
    const headers = idempotencyKey('conflict');
    await mark(bill.id, { invoiceRequired: true, invoiceType: 'VAT_SPECIAL', invoiceIssued: false, expectedVersion: 0 }, financeToken, headers);
    const res = await mark(bill.id, { invoiceRequired: true, invoiceType: 'VAT_NORMAL', invoiceIssued: false, expectedVersion: 1 }, financeToken, headers);
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe('CONFLICT');
  });

  it('票种与开票校验：未开票要求标已开 INVOICE_NOT_ISSUED，开票要求缺票种 INVOICE_TYPE_REQUIRED', async () => {
    const bill = await seedBill(scenario);
    const notIssued = await mark(bill.id, { invoiceRequired: false, invoiceType: 'VAT_SPECIAL', invoiceIssued: true, expectedVersion: 0 });
    expect([notIssued.status, notIssued.body.error?.code]).toEqual([400, 'INVOICE_NOT_ISSUED']);
    const missingType = await mark(bill.id, { invoiceRequired: true, invoiceIssued: false, expectedVersion: 0 });
    expect([missingType.status, missingType.body.error?.code]).toEqual([400, 'INVOICE_TYPE_REQUIRED']);
    const issuedMissingType = await mark(bill.id, { invoiceRequired: true, invoiceIssued: true, expectedVersion: 0 });
    expect([issuedMissingType.status, issuedMissingType.body.error?.code]).toEqual([400, 'INVOICE_TYPE_REQUIRED']);
    expect((await invoiceAudits()).length).toBe(0);
  });

  it('expectedVersion 过期返回 409 VERSION_CONFLICT 且零写入零审计', async () => {
    const bill = await seedBill(scenario);
    await mark(bill.id, { invoiceRequired: true, invoiceType: 'VAT_SPECIAL', invoiceIssued: false, expectedVersion: 0 });
    const res = await mark(bill.id, { invoiceRequired: true, invoiceType: 'VAT_NORMAL', invoiceIssued: false, expectedVersion: 0 });
    expect([res.status, res.body.error?.code]).toEqual([409, 'VERSION_CONFLICT']);
    const row = await prisma.bill.findUniqueOrThrow({ where: { id: bill.id } });
    expect([row.invoiceType, row.version]).toEqual(['VAT_SPECIAL', 1]);
    expect((await invoiceAudits()).length).toBe(1);
  });

  it('跨项目与不存在账单：受限财务一律 403，ALL_PROJECTS 才 404，均不泄露存在性', async () => {
    const otherBill = await seedBill(projectB);
    const cross = await mark(otherBill.id, { invoiceRequired: true, invoiceType: 'VAT_SPECIAL', invoiceIssued: false, expectedVersion: 0 });
    expect([cross.status, cross.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    const missingRestricted = await mark(randomUUID(), { invoiceRequired: true, invoiceType: 'VAT_SPECIAL', invoiceIssued: false, expectedVersion: 0 });
    expect([missingRestricted.status, missingRestricted.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    const missingAllProjects = await mark(randomUUID(), { invoiceRequired: true, invoiceType: 'VAT_SPECIAL', invoiceIssued: false, expectedVersion: 0 }, allProjectsFinanceToken);
    expect([missingAllProjects.status, missingAllProjects.body.error?.code]).toEqual([404, 'BILL_NOT_FOUND']);
  });

  it('财务角色隔离：LEASING/BM/RM 均 403，仅 FINANCE 放行', async () => {
    const bill = await seedBill(scenario);
    const body = { invoiceRequired: true, invoiceType: 'VAT_SPECIAL', invoiceIssued: false, expectedVersion: 0 };
    for (const token of [leasingToken, managerToken, regionalToken]) {
      const denied = await mark(bill.id, body, token);
      expect([denied.status, denied.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    }
    const allowed = await mark(bill.id, body);
    expect(allowed.status).toBe(200);
  });
});
