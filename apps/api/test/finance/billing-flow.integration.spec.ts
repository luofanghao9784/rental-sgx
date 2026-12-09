import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { toMoneyStr } from '@sgx/domain-rules/money';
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

const SCHEMA_NAME = `sgx_test_billing_flow_${randomUUID().slice(0, 8)}`;

let harness: BillingHarness;
let app: NestFastifyApplication;
let prisma: BillingHarness['prisma'];
let scenario: BillingScenario;
let projectB: BillingScenario;
let leasingToken: string;
let financeToken: string;

const generateUrl = (contractId: string) => `/api/v1/contracts/${contractId}/bills/generate`;
const listUrl = (contractId: string) => `/api/v1/contracts/${contractId}/bills`;
const collectUrl = (billId: string) => `/api/v1/bills/${billId}/collections`;
const generate = (contractId = scenario.contractId) =>
  request(app, 'POST', generateUrl(contractId), { token: leasingToken, headers: idempotencyKey('gen'), body: { expectedContractVersion: 0 } });
const billsOf = (contractId = scenario.contractId) =>
  prisma.bill.findMany({ where: { contractId }, orderBy: { periodNo: 'asc' }, include: { billLines: true } });
const auditsOf = () => prisma.auditLog.findMany({ orderBy: { seqNo: 'asc' } });
const billData = (body: { data?: Record<string, unknown> }) => body.data as { bills: Array<Record<string, unknown>>; generated: boolean };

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
  leasingToken = (await createStaffToken(app, prisma, ['LEASING'], [scenario.projectId])).token;
  financeToken = (await createStaffToken(app, prisma, ['FINANCE'], [scenario.projectId])).token;
});

describe('RQ-008 出账生成与账单列表（真 PG 集成，AC-1/AC-2）', () => {
  it('季付出账生成 4 期租金+押金单：日期/金额/审计与 §4.1 算例一致', async () => {
    const res = await generate();
    expect(res.status).toBe(201);
    const parsed = billData(res.body);
    expect(parsed.generated).toBe(true);
    expect(parsed.bills).toHaveLength(5);
    expect(parsed.bills[0]).toMatchObject({ billKind: 'DEPOSIT', periodNo: 0, receivableAmount: '1000.00', status: 'UNPAID' });
    const rentBills = parsed.bills.filter((bill) => bill.billKind === 'RENT');
    expect(rentBills.map((bill) => [bill.periodStart, bill.periodEnd, bill.dueDate, bill.receivableAmount])).toEqual([
      ['2026-03-10', '2026-06-09', '2026-03-10', '3600.00'],
      ['2026-06-10', '2026-09-09', '2026-05-26', '3600.00'],
      ['2026-09-10', '2026-12-09', '2026-08-26', '3600.00'],
      ['2026-12-10', '2027-03-09', '2026-11-25', '3600.00'],
    ]);
    const rows = await billsOf();
    expect(rows).toHaveLength(5);
    expect(rows.reduce((sum, row) => sum + Number(row.receivableAmount), 0)).toBe(15400);
    const audits = await auditsOf();
    expect(audits).toHaveLength(5);
    expect(audits.every((audit) => audit.actionCode === 'bill:generate' && audit.resourceType === 'BILL')).toBe(true);
    expect(audits.map((audit) => toMoneyStr(audit.deltaAmount!)).sort()).toEqual(['1000.00', '3600.00', '3600.00', '3600.00', '3600.00']);
  });

  it('重复出账按自然键幂等：不重复建单、不重复审计，返回 generated=false', async () => {
    expect((await generate()).status).toBe(201);
    const before = (await auditsOf()).length;
    const again = await generate();
    expect(again.status).toBe(201);
    expect(billData(again.body).generated).toBe(false);
    expect(billData(again.body).bills).toHaveLength(5);
    expect(await billsOf()).toHaveLength(5);
    expect((await auditsOf()).length).toBe(before);
  });

  it('账单列表按 periodNo 升序返回，billing:read 对新矩阵行生效', async () => {
    await generate();
    const res = await request(app, 'GET', listUrl(scenario.contractId), { token: leasingToken });
    expect(res.status).toBe(200);
    const data = res.body.data as { bills: Array<Record<string, unknown>> };
    expect(data.bills).toHaveLength(5);
    expect(data.bills.map((bill) => bill.periodNo)).toEqual([0, 1, 2, 3, 4]);
    expect(data.bills[1]).toMatchObject({ billKind: 'RENT', receivableAmount: '3600.00', receivedAmount: '0.00', waivedAmount: '0.00' });
  });
});

describe('RQ-008 单账单收款核销（真 PG 集成，AC-3）', () => {
  async function firstRentBillId(): Promise<string> {
    return (await billsOf()).find((bill) => bill.billKind === 'RENT')!.id;
  }

  it('部分收款：金额/状态/version/审计 delta 正确，同键重放不重复记账', async () => {
    await generate();
    const billId = await firstRentBillId();
    // 未到期账单部分收款应保持 PARTIAL（OVERDUE 场景由违约金用例覆盖），把到期日推到固定时钟之后。
    await prisma.bill.update({ where: { id: billId }, data: { dueDate: new Date('2026-12-31') } });
    const headers = idempotencyKey('collect');
    const res = await request(app, 'POST', collectUrl(billId), { token: financeToken, headers, body: { amount: '1000.00', collectionChannel: 'ONLINE_PAYMENT', expectedVersion: 0 } });
    expect(res.status).toBe(201);
    const data = res.body.data as Record<string, unknown>;
    expect(data).toMatchObject({ billId, amount: '1000.00', receivedAmount: '1000.00', outstandingAmount: '2600.00', status: 'PARTIAL', version: 1 });
    const replay = await request(app, 'POST', collectUrl(billId), { token: financeToken, headers, body: { amount: '1000.00', collectionChannel: 'ONLINE_PAYMENT', expectedVersion: 0 } });
    expect(replay.status).toBe(201);
    expect((replay.body.data as Record<string, unknown>).collectionId).toBe(data.collectionId);
    expect(await prisma.collection.count({ where: { billId } })).toBe(1);
    const audits = (await auditsOf()).filter((audit) => audit.actionCode === 'bill:collect');
    expect(audits).toHaveLength(1);
    expect(toMoneyStr(audits[0].deltaAmount!)).toBe('1000.00');
    const conflict = await request(app, 'POST', collectUrl(billId), { token: financeToken, headers, body: { amount: '1.00', collectionChannel: 'ONLINE_PAYMENT', expectedVersion: 0 } });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error?.code).toBe('CONFLICT');
    const overpay = await request(app, 'POST', collectUrl(billId), { token: financeToken, headers: idempotencyKey('overpay'), body: { amount: '5000.00', collectionChannel: 'ONLINE_PAYMENT', expectedVersion: 1 } });
    expect(overpay.status).toBe(400);
    expect(overpay.body.error?.code).toBe('OVERPAY_NOT_SUPPORTED');
    const invalid = await request(app, 'POST', collectUrl(billId), { token: financeToken, headers: idempotencyKey('invalid'), body: { amount: '0.00', collectionChannel: 'ONLINE_PAYMENT', expectedVersion: 1 } });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error?.code).toBe('INVALID_AMOUNT');
    const forbidden = await request(app, 'POST', collectUrl(billId), { token: leasingToken, headers: idempotencyKey('leasing'), body: { amount: '1.00', collectionChannel: 'ONLINE_PAYMENT', expectedVersion: 1 } });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error?.code).toBe('AUTH_FORBIDDEN');
  });

  it('并发收款同一账单同一版本：advisory lock + CAS 下仅一笔成功', async () => {
    await generate();
    const billId = await firstRentBillId();
    const [first, second] = await Promise.all([
      request(app, 'POST', collectUrl(billId), { token: financeToken, headers: idempotencyKey('race-a'), body: { amount: '1000.00', collectionChannel: 'CORPORATE_TRANSFER', expectedVersion: 0 } }),
      request(app, 'POST', collectUrl(billId), { token: financeToken, headers: idempotencyKey('race-b'), body: { amount: '1000.00', collectionChannel: 'CORPORATE_TRANSFER', expectedVersion: 0 } }),
    ]);
    expect([first.status, second.status].sort()).toEqual([201, 409]);
    const failed = first.status === 409 ? first : second;
    expect(failed.body.error?.code).toBe('VERSION_CONFLICT');
    const row = await prisma.bill.findUniqueOrThrow({ where: { id: billId } });
    expect(row.version).toBe(1);
    expect(toMoneyStr(row.receivedAmount)).toBe('1000.00');
  });

  it('跨项目与不存在账单：受限员工一律 403，ALL_PROJECTS 才 404，均不泄露存在性', async () => {
    const billB = await prisma.bill.create({
      data: {
        billNo: `${projectB.contractNo}-R01`, projectId: projectB.projectId, contractId: projectB.contractId, roomId: projectB.roomId, tenantRefId: projectB.tenantRefId,
        billKind: 'RENT', periodNo: 1, periodStart: new Date('2026-03-10'), periodEnd: new Date('2026-06-09'), dueDate: new Date('2026-03-10'),
        monthlyRent: '1200.00', receivableAmount: '3600.00', status: 'UNPAID',
      },
    });
    const cross = await request(app, 'POST', collectUrl(billB.id), { token: financeToken, headers: idempotencyKey('cross'), body: { amount: '1.00', collectionChannel: 'ONLINE_PAYMENT', expectedVersion: 0 } });
    expect(cross.status).toBe(403);
    expect(cross.body.error?.code).toBe('AUTH_FORBIDDEN');
    const missing = await request(app, 'POST', collectUrl(randomUUID()), { token: financeToken, headers: idempotencyKey('missing'), body: { amount: '1.00', collectionChannel: 'ONLINE_PAYMENT', expectedVersion: 0 } });
    expect(missing.status).toBe(403);
    expect(missing.body.error?.code).toBe('AUTH_FORBIDDEN');
    const allProjects = await createStaffToken(app, prisma, ['FINANCE'], [], 'ALL_PROJECTS');
    const notFound = await request(app, 'POST', collectUrl(randomUUID()), { token: allProjects.token, headers: idempotencyKey('all'), body: { amount: '1.00', collectionChannel: 'ONLINE_PAYMENT', expectedVersion: 0 } });
    expect(notFound.status).toBe(404);
    expect(notFound.body.error?.code).toBe('BILL_NOT_FOUND');
    const beforeB = await billsOf(projectB.contractId);
    const crossGenerate = await generate(projectB.contractId);
    expect(crossGenerate.status).toBe(403);
    expect(crossGenerate.body.error?.code).toBe('AUTH_FORBIDDEN');
    expect(await billsOf(projectB.contractId)).toHaveLength(beforeB.length);
  });

  it('审计写入失败时出账事务回滚，返回 500 AUDIT_WRITE_FAILED 且零账单', async () => {
    await harness.migrator.$executeRawUnsafe(`ALTER TABLE "${SCHEMA_NAME}"."audit_logs" RENAME TO "audit_logs_off"`);
    try {
      const res = await generate();
      expect(res.status).toBe(500);
      expect(res.body.error?.code).toBe('AUDIT_WRITE_FAILED');
      expect(await billsOf()).toHaveLength(0);
    } finally {
      await harness.migrator.$executeRawUnsafe(`ALTER TABLE "${SCHEMA_NAME}"."audit_logs_off" RENAME TO "audit_logs"`);
    }
  });
});
