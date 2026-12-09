import { randomUUID } from 'node:crypto';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { maskName } from '@sgx/domain-rules/masking';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createBillingHarness, createStaffToken, disposeBillingHarness, idempotencyKey, request, resetBillingData, seedBillingScenario,
  type BillingHarness, type BillingScenario, type HttpResult,
} from './billing-pg-harness';

const SCHEMA_NAME = `sgx_test_landlord_payable_${randomUUID().slice(0, 8)}`;
let harness: BillingHarness;
let app: NestFastifyApplication;
let prisma: BillingHarness['prisma'];
let scenario: BillingScenario;
let projectB: BillingScenario;
let financeToken: string;
let leasingToken: string;
let managerToken: string;
let regionalToken: string;
let allProjectsFinanceToken: string;
type JsonRecord = Record<string, unknown>;
interface SettlementView extends JsonRecord { settlementId: string; entrustPartyId: string; phaseCode: string; periodStart: string; periodEnd: string; cumulativeAreaSqm: string; totalPayable: string; items: Array<{ itemKind: string; monthsCount: number; amount: string; note: string | null }> }
const payablesUrl = (projectId: string) => `/api/v1/projects/${projectId}/landlord-payables`;
const dataOf = (res: HttpResult): SettlementView => res.body.data as SettlementView;
const listOf = (res: HttpResult) => (res.body.data as { items: SettlementView[] }).items;
const post = (projectId: string, body: Record<string, unknown>, token = financeToken, headers = idempotencyKey('lp')) => request(app, 'POST', payablesUrl(projectId), { token, headers, body });
const getList = (projectId: string, token = financeToken) => request(app, 'GET', payablesUrl(projectId), { token });
const settlementAudits = () => prisma.auditLog.findMany({ where: { actionCode: 'landlord_payable:generate' }, orderBy: { seqNo: 'asc' } });
const periodBody = (phaseCode: string, periodStart: string, periodEnd: string, extra: Record<string, unknown> = {}) => ({ phaseCode, periodStart, periodEnd, expectedProjectVersion: 0, ...extra });
const itemOf = (view: SettlementView, kind: string) => view.items.find((item) => item.itemKind === kind);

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
  await prisma.project.update({ where: { id: scenario.projectId }, data: { cumulativeHandoverAreaSqm: '32015.20' } });
  financeToken = (await createStaffToken(app, prisma, ['FINANCE'], [scenario.projectId])).token;
  allProjectsFinanceToken = (await createStaffToken(app, prisma, ['FINANCE'], [], 'ALL_PROJECTS')).token;
  leasingToken = (await createStaffToken(app, prisma, ['LEASING'], [scenario.projectId])).token;
  managerToken = (await createStaffToken(app, prisma, ['BUSINESS_MANAGER'], [scenario.projectId])).token;
  regionalToken = (await createStaffToken(app, prisma, ['REGIONAL_MANAGER'], [scenario.projectId])).token;
});

describe('RQ-008 #75 委托方应付结算（真 PG 集成，AC-4）', () => {
  it('AC-4 四段金额：培育期 0.00、2 个月 774767.84、4 个月 1549535.68、按月 387383.92 并落到 item 级', async () => {
    const cultivation = await post(scenario.projectId, periodBody('CULTIVATION', '2026-01-01', '2026-03-31'));
    expect(cultivation.status).toBe(201);
    expect(dataOf(cultivation)).toMatchObject({ cumulativeAreaSqm: '32015.20', totalPayable: '0.00' });
    expect(itemOf(dataOf(cultivation), 'RENT')).toMatchObject({ monthsCount: 3, amount: '0.00' });
    expect(itemOf(dataOf(cultivation), 'PROPERTY_FEE')).toMatchObject({ monthsCount: 3, amount: '0.00' });
    const twoMonth = await post(scenario.projectId, periodBody('TWO_MONTH', '2026-04-01', '2026-05-31'));
    expect(twoMonth.status).toBe(201);
    expect(dataOf(twoMonth)).toMatchObject({ phaseCode: 'TWO_MONTH', totalPayable: '774767.84', rentUnitPrice: '11.00', propertyUnitPrice: '1.10' });
    expect(itemOf(dataOf(twoMonth), 'RENT')).toMatchObject({ monthsCount: 2, amount: '704334.40' });
    expect(itemOf(dataOf(twoMonth), 'PROPERTY_FEE')).toMatchObject({ monthsCount: 2, amount: '70433.44' });
    const fourMonth = await post(scenario.projectId, periodBody('FOUR_MONTH', '2026-06-01', '2026-09-30'));
    expect(dataOf(fourMonth).totalPayable).toBe('1549535.68');
    const monthly = await post(scenario.projectId, periodBody('MONTHLY', '2026-10-01', '2026-10-31'));
    expect(dataOf(monthly).totalPayable).toBe('387383.92');
    expect((await settlementAudits())).toHaveLength(4);
  });

  it('福利房抵减与边界：抵减落 WELFARE_DEDUCTION、超额/负面积 400、面积 0 归零', async () => {
    const deducted = await post(scenario.projectId, periodBody('MONTHLY', '2026-10-01', '2026-10-31', { welfareDeductionAmount: '10000.00' }));
    expect(deducted.status).toBe(201);
    expect(dataOf(deducted).totalPayable).toBe('377383.92');
    expect(itemOf(dataOf(deducted), 'WELFARE_DEDUCTION')).toMatchObject({ amount: '10000.00' });
    expect(itemOf(dataOf(deducted), 'WELFARE_DEDUCTION')?.note).toBe('福利房抵减（itemKind 记负向，金额存绝对值）');
    const exceeded = await post(scenario.projectId, periodBody('MONTHLY', '2026-11-01', '2026-11-30', { welfareDeductionAmount: '400000.00' }));
    expect([exceeded.status, exceeded.body.error?.code]).toEqual([400, 'REDUCTION_EXCEEDS_PAYABLE']);
    await prisma.project.update({ where: { id: scenario.projectId }, data: { cumulativeHandoverAreaSqm: '-1.00' } });
    const negative = await post(scenario.projectId, periodBody('MONTHLY', '2026-12-01', '2026-12-31'));
    expect([negative.status, negative.body.error?.code]).toEqual([400, 'HANDOVER_AREA_NEGATIVE']);
    await prisma.project.update({ where: { id: scenario.projectId }, data: { cumulativeHandoverAreaSqm: '0.00' } });
    const zero = await post(scenario.projectId, periodBody('MONTHLY', '2026-12-01', '2026-12-31'));
    expect(dataOf(zero).totalPayable).toBe('0.00');
    expect(await prisma.landlordPayableSettlement.count({ where: { projectId: scenario.projectId } })).toBe(2);
  });

  it('幂等：同键同载荷重放返回原结算且台账/审计各 1 条，同键异载荷 409 CONFLICT', async () => {
    const headers = idempotencyKey('replay');
    const first = await post(scenario.projectId, periodBody('MONTHLY', '2026-10-01', '2026-10-31'), financeToken, headers);
    expect(first.status).toBe(201);
    const replay = await post(scenario.projectId, periodBody('MONTHLY', '2026-10-01', '2026-10-31'), financeToken, headers);
    expect([replay.status, dataOf(replay).settlementId]).toEqual([201, dataOf(first).settlementId]);
    expect(await prisma.landlordPayableSettlement.count({ where: { projectId: scenario.projectId } })).toBe(1);
    expect((await settlementAudits())).toHaveLength(1);
    const conflict = await post(scenario.projectId, periodBody('FOUR_MONTH', '2026-06-01', '2026-09-30'), financeToken, headers);
    expect([conflict.status, conflict.body.error?.code]).toEqual([409, 'CONFLICT']);
  });

  it('重复账期：不同幂等键同一账期 409 CONFLICT，零重复写入', async () => {
    expect((await post(scenario.projectId, periodBody('MONTHLY', '2026-10-01', '2026-10-31'))).status).toBe(201);
    const duplicate = await post(scenario.projectId, periodBody('MONTHLY', '2026-10-01', '2026-10-31'), financeToken, idempotencyKey('dup'));
    expect([duplicate.status, duplicate.body.error?.code]).toEqual([409, 'CONFLICT']);
    expect(await prisma.landlordPayableSettlement.count({ where: { projectId: scenario.projectId } })).toBe(1);
    expect((await settlementAudits())).toHaveLength(1);
  });

  it('项目版本与项目范围：expectedProjectVersion 过期 409，跨项目与不存在项目统一 403', async () => {
    const stale = await post(scenario.projectId, { ...periodBody('MONTHLY', '2026-10-01', '2026-10-31'), expectedProjectVersion: 1 });
    expect([stale.status, stale.body.error?.code]).toEqual([409, 'VERSION_CONFLICT']);
    expect(await prisma.landlordPayableSettlement.count({ where: { projectId: scenario.projectId } })).toBe(0);
    const cross = await post(projectB.projectId, periodBody('MONTHLY', '2026-10-01', '2026-10-31'));
    expect([cross.status, cross.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    const missing = await post(randomUUID(), periodBody('MONTHLY', '2026-10-01', '2026-10-31'), allProjectsFinanceToken);
    expect([missing.status, missing.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
  });

  it('委托方：缺省按项目合同唯一委托方推导，显式不存在 400，多委托方 400 要求显式传入', async () => {
    const derived = await post(scenario.projectId, periodBody('MONTHLY', '2026-10-01', '2026-10-31'));
    expect(dataOf(derived).entrustPartyId).toBe(scenario.entrustPartyId);
    const unknown = await post(scenario.projectId, periodBody('TWO_MONTH', '2026-04-01', '2026-05-31', { entrustPartyId: randomUUID() }));
    expect([unknown.status, unknown.body.error?.code]).toEqual([400, 'VALIDATION_ERROR']);
    const otherParty = await prisma.entrustParty.create({ data: { oralName: '测试-勿用-委托方B', agreementPartyName: '测试-勿用-委托方B' } });
    const { id: _activeId, createdAt: _createdAt, updatedAt: _updatedAt, ...activeFields } = await prisma.contract.findUniqueOrThrow({ where: { id: scenario.contractId } });
    await prisma.contract.create({ data: { ...activeFields, contractNo: `测试-勿用-LP-${randomUUID().slice(0, 8)}`, entrustPartyId: otherParty.id, status: 'TERMINATED' } });
    const ambiguous = await post(scenario.projectId, periodBody('MONTHLY', '2026-12-01', '2026-12-31'));
    expect([ambiguous.status, ambiguous.body.error?.code]).toEqual([400, 'VALIDATION_ERROR']);
  });

  it('财务角色隔离：写操作仅 FINANCE，读操作 LEASING 可用、BM/RM 因待签字 403', async () => {
    const body = periodBody('MONTHLY', '2026-10-01', '2026-10-31');
    for (const token of [leasingToken, managerToken, regionalToken]) {
      const denied = await post(scenario.projectId, body, token);
      expect([denied.status, denied.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    }
    expect((await post(scenario.projectId, body)).status).toBe(201);
    const leasingRead = await getList(scenario.projectId, leasingToken);
    expect(leasingRead.status).toBe(200);
    expect(listOf(leasingRead)).toHaveLength(1);
    for (const token of [managerToken, regionalToken]) {
      const denied = await getList(scenario.projectId, token);
      expect([denied.status, denied.body.error?.code]).toEqual([403, 'AUTH_FORBIDDEN']);
    }
  });

  it('审计与列表投影：landlord_payable:generate 记录 0.00→总额、资源类型与脱敏名称，GET 按账期倒序', async () => {
    await post(scenario.projectId, periodBody('TWO_MONTH', '2026-04-01', '2026-05-31'));
    await post(scenario.projectId, periodBody('MONTHLY', '2026-10-01', '2026-10-31'));
    const audits = await settlementAudits();
    expect(audits).toHaveLength(2);
    expect(audits[0]).toMatchObject({ resourceType: 'LANDLORD_PAYABLE', projectId: scenario.projectId });
    expect([audits[0].amountBefore?.toFixed(2), audits[0].amountAfter?.toFixed(2), audits[0].deltaAmount?.toFixed(2)]).toEqual(['0.00', '774767.84', '774767.84']);
    expect(audits[0].actorNameMasked).toBe(maskName('测试-勿用-员工'));
    const list = await getList(scenario.projectId);
    expect(list.status).toBe(200);
    const items = listOf(list);
    expect(items.map((item) => item.phaseCode)).toEqual(['MONTHLY', 'TWO_MONTH']);
    expect(items[1].periodStart).toBe('2026-04-01');
    expect(itemOf(items[1], 'RENT')).toMatchObject({ monthsCount: 2, amount: '704334.40' });
    expect(itemOf(items[1], 'PROPERTY_FEE')).toMatchObject({ monthsCount: 2, amount: '70433.44' });
  });
});
