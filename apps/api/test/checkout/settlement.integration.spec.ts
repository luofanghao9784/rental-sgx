import { randomUUID } from 'node:crypto';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startCheckoutInspectionContext, type CheckoutInspectionContext, type CheckoutInspectionSeed, type Envelope } from './helpers/checkout-inspection-context';
interface SettlementPayload {
  checkoutId: string; settlementId: string; checkoutType: string; status: string; currentApprovalNode: number; version: number;
  depositAmount: string; unpaidRentFee: string; overdueFee: string; cleaningFee: string; damageFee: string;
  exchangeServiceFee: string; deductionTotal: string; electricBalance: string;
  electricRefundAmount: string; electricReceivableAmount: string; unearnedRentRefund: string;
  refundableAmount: string; supplementAmount: string; refundDeadline: string; replenishDeadline: string | null;
  amountPendingConfirm: boolean; settledConfirmDate: string;
}
let ctx: CheckoutInspectionContext;
let seed: CheckoutInspectionSeed;
const settleUrl = (checkoutId: string) => '/api/v1/checkouts/' + checkoutId + '/settlement';
const writeHeaders = () => ({ 'idempotency-key': '测试-勿用-idem-settle-' + randomUUID() });
const settlementBody = (overrides: Record<string, unknown> = {}) => ({ confirmedDate: '2026-12-09', expectedVersion: 1, ...overrides });
const dataOf = <T>(body: Envelope): T => (body as { data: T }).data;
const errorOf = (body: Envelope) => (body as { error: { code: string; message: string } }).error;
async function prepareInspected(checkoutId: string, damageAmount = '200.00'): Promise<string> {
  const inspection = await ctx.prisma.checkoutInspection.create({ data: {
    projectId: seed.projectId, checkoutId, inspectionVersion: 1, inspectedDate: new Date('2026-12-09'),
    meterReading: '12345.60', isLatest: true, inspectorId: randomUUID(), inspectorNameMasked: '测*****',
    confirmedAt: new Date('2026-12-08T02:00:00.000Z'), idempotencyKey: '测试-勿用-insp-' + randomUUID(),
  } });
  await ctx.prisma.checkoutInspectionItem.create({ data: { inspectionId: inspection.id, itemName: '测试-勿用-餐桌', isIntact: false, damageAmount } });
  const updated = await ctx.prisma.checkoutOrder.updateMany({ where: { id: checkoutId, version: 0 }, data: {
    status: 'INSPECTED', currentInspectionId: inspection.id, refundDeadline: new Date('2026-12-16'), version: { increment: 1 },
  } });
  expect(updated.count).toBe(1);
  return inspection.id;
}
async function createBill(status: 'PARTIAL' | 'OVERDUE', receivable: string, received: string, periodNo: number, lateFee?: string): Promise<string> {
  const contract = await ctx.prisma.contract.findUniqueOrThrow({ where: { id: seed.contractId } });
  const bill = await ctx.prisma.bill.create({ data: {
    billNo: '测试-勿用-BILL-' + randomUUID().slice(0, 8), projectId: seed.projectId, contractId: seed.contractId,
    roomId: seed.roomId, tenantRefId: contract.tenantRefId, billKind: 'RENT', periodNo,
    periodStart: new Date('2026-12-01'), periodEnd: new Date('2026-12-31'), dueDate: new Date('2026-12-15'),
    monthlyRent: '1200.00', receivableAmount: receivable, receivedAmount: received, waivedAmount: '0.00', status,
  } });
  if (lateFee) {
    await ctx.prisma.billLine.create({ data: { projectId: seed.projectId, billId: bill.id, lineKind: 'LATE_FEE', label: '测试-勿用-逾期费', amount: lateFee } });
  }
  return bill.id;
}
describe('退租结算生成接口（真 PG 集成）', () => {
  beforeAll(async () => { ctx = await startCheckoutInspectionContext('settlement'); });
  afterAll(async () => { await ctx.dispose(); });
  beforeEach(async () => { ctx.clock.reset(); seed = await ctx.seed(); });
  it('服务端从账单派生欠租与滞纳金并落库结算与审批起始节点', async () => {
    const token = await ctx.createAndLogin(['LEASING'], [seed.projectId]);
    await prepareInspected(seed.checkoutId);
    await createBill('PARTIAL', '800.00', '0.00', 1);
    await createBill('OVERDUE', '1200.00', '1200.00', 2, '120.00');
    const res = await ctx.req('POST', settleUrl(seed.checkoutId), { token, body: settlementBody(), headers: writeHeaders() });
    expect(res.status).toBe(200);
    const payload = dataOf<SettlementPayload>(res.body);
    expect(payload.checkoutId).toBe(seed.checkoutId);
    expect(payload.depositAmount).toBe('1000.00');
    expect(payload.unpaidRentFee).toBe('800.00');
    expect(payload.overdueFee).toBe('120.00');
    expect(payload.cleaningFee).toBe('375.00');
    expect(payload.damageFee).toBe('200.00');
    expect(payload.exchangeServiceFee).toBe('0.00');
    expect(payload.deductionTotal).toBe('1495.00');
    expect(payload.electricBalance).toBe('0.00');
    expect(payload.refundableAmount).toBe('0.00');
    expect(payload.supplementAmount).toBe('495.00');
    expect(payload.refundDeadline).toBe('2026-12-16');
    expect(payload.replenishDeadline).toBe('2026-12-14');
    expect(payload.amountPendingConfirm).toBe(true);
    expect(payload.status).toBe('IN_APPROVAL');
    expect(payload.currentApprovalNode).toBe(1);
    expect(payload.version).toBe(2);
    const settlement = await ctx.prisma.checkoutSettlement.findUniqueOrThrow({ where: { checkoutId: seed.checkoutId } });
    expect(settlement.inspectionVersion).toBe(1);
    expect(toMoneyStr(settlement.unpaidRentFee)).toBe('800.00');
    expect(toMoneyStr(settlement.overdueFee)).toBe('120.00');
    expect(toMoneyStr(settlement.cleaningFee)).toBe('375.00');
    expect(toMoneyStr(settlement.damageFee)).toBe('200.00');
    expect(toMoneyStr(settlement.deductionTotal)).toBe('1495.00');
    expect(toMoneyStr(settlement.refundableAmount)).toBe('0.00');
    expect(toMoneyStr(settlement.supplementAmount)).toBe('495.00');
    const order = await ctx.prisma.checkoutOrder.findUniqueOrThrow({ where: { id: seed.checkoutId } });
    expect(order.status).toBe('IN_APPROVAL');
    expect(order.currentApprovalNode).toBe(1);
    expect(order.amountPendingConfirm).toBe(true);
    expect(order.refundDeadline?.toISOString().slice(0, 10)).toBe('2026-12-16');
    expect(order.replenishDeadline?.toISOString().slice(0, 10)).toBe('2026-12-14');
    const approvalNodes = await ctx.prisma.checkoutApprovalNode.findMany({ where: { checkoutId: seed.checkoutId }, orderBy: { nodeOrder: 'asc' } });
    expect(approvalNodes.map((node) => ({ nodeOrder: node.nodeOrder, roleCode: node.roleCode, status: node.status, version: node.version }))).toEqual([
      { nodeOrder: 1, roleCode: 'LEASING', status: 'PENDING', version: 0 },
      { nodeOrder: 2, roleCode: 'BUSINESS_MANAGER', status: 'PENDING', version: 0 },
      { nodeOrder: 3, roleCode: 'REGIONAL_MANAGER', status: 'PENDING', version: 0 },
      { nodeOrder: 4, roleCode: 'FINANCE', status: 'PENDING', version: 0 },
    ]);
    const audit = await ctx.prisma.auditLog.findFirst({ where: { actionCode: 'checkout:settle', resourceId: seed.checkoutId } });
    expect(audit).not.toBeNull();
    if (!audit) throw new Error('缺少结算审计记录');
    expect(audit.projectId).toBe(seed.projectId);
    expect(audit.amountBefore).toBeNull();
    expect(audit.afterSnapshot).toEqual({
      settlementId: payload.settlementId, checkoutId: seed.checkoutId, inspectionVersion: 1,
      depositAmount: '1000.00', unpaidRentFee: '800.00', overdueFee: '120.00', cleaningFee: '375.00',
      damageFee: '200.00', exchangeServiceFee: '0.00', deductionTotal: '1495.00', electricBalance: '0.00',
      unearnedRentRefund: '0.00', refundableAmount: '0.00', supplementAmount: '495.00',
      refundDeadline: '2026-12-16', replenishDeadline: '2026-12-14', amountPendingConfirm: true, status: 'IN_APPROVAL',
    });
  });
  it('无账单时按押金减扣款结算，幂等重放与版本 CAS 冲突可复现', async () => {
    const token = await ctx.createAndLogin(['LEASING'], [seed.projectId]);
    await prepareInspected(seed.checkoutId);
    const stale = await ctx.req('POST', settleUrl(seed.checkoutId), { token, body: settlementBody({ expectedVersion: 0 }), headers: writeHeaders() });
    expect(stale.status).toBe(409);
    expect(errorOf(stale.body).code).toBe('VERSION_CONFLICT');
    const headers = writeHeaders();
    const first = await ctx.req('POST', settleUrl(seed.checkoutId), { token, body: settlementBody(), headers });
    expect(first.status).toBe(200);
    const payload = dataOf<SettlementPayload>(first.body);
    expect(payload.unpaidRentFee).toBe('0.00');
    expect(payload.overdueFee).toBe('0.00');
    expect(payload.deductionTotal).toBe('575.00');
    expect(payload.refundableAmount).toBe('425.00');
    expect(payload.supplementAmount).toBe('0.00');
    expect(payload.replenishDeadline).toBeNull();
    const replay = await ctx.req('POST', settleUrl(seed.checkoutId), { token, body: settlementBody(), headers });
    expect(replay.status).toBe(200);
    expect(dataOf<SettlementPayload>(replay.body).settlementId).toBe(payload.settlementId);
    expect(await ctx.prisma.checkoutSettlement.count({ where: { checkoutId: seed.checkoutId } })).toBe(1);
    const conflict = await ctx.req('POST', settleUrl(seed.checkoutId), { token, body: settlementBody({ expectedVersion: 2 }), headers });
    expect(conflict.status).toBe(409);
    expect(errorOf(conflict.body).code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    const duplicate = await ctx.req('POST', settleUrl(seed.checkoutId), { token, body: settlementBody({ expectedVersion: 2 }), headers: writeHeaders() });
    expect(duplicate.status).toBe(409);
    expect(errorOf(duplicate.body).code).toBe('CONFLICT');
    const missing = await ctx.req('POST', settleUrl(seed.checkoutId), { token, body: settlementBody() });
    expect(missing.status).toBe(400);
    expect(errorOf(missing.body).code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });
  it('权限、隔离、状态与服务费开关按合同拒绝且不落库', async () => {
    const leasing = await ctx.createAndLogin(['LEASING'], [seed.projectId]);
    const finance = await ctx.createAndLogin(['FINANCE'], [seed.projectId]);
    const business = await ctx.createAndLogin(['BUSINESS_MANAGER'], [seed.projectId]);
    await prepareInspected(seed.checkoutId);
    const businessRes = await ctx.req('POST', settleUrl(seed.checkoutId), { token: business, body: settlementBody(), headers: writeHeaders() });
    expect(businessRes.status).toBe(403);
    expect(errorOf(businessRes.body).code).toBe('AUTH_FORBIDDEN');
    const feeRes = await ctx.req('POST', settleUrl(seed.checkoutId), { token: leasing, body: settlementBody({ exchangeServiceFee: '1.00' }), headers: writeHeaders() });
    expect(feeRes.status).toBe(400);
    expect(errorOf(feeRes.body).code).toBe('EXCHANGE_FEE_MUST_BE_ZERO');
    const invalidDate = await ctx.req('POST', settleUrl(seed.checkoutId), { token: leasing, body: settlementBody({ confirmedDate: '2026-02-30' }), headers: writeHeaders() });
    expect(invalidDate.status).toBe(400);
    expect(errorOf(invalidDate.body).code).toBe('VALIDATION_ERROR');
    expect(await ctx.prisma.checkoutSettlement.count({ where: { checkoutId: seed.checkoutId } })).toBe(0);
    const financeRes = await ctx.req('POST', settleUrl(seed.checkoutId), { token: finance, body: settlementBody(), headers: writeHeaders() });
    expect(financeRes.status).toBe(200);
    expect(await ctx.prisma.checkoutSettlement.count({ where: { checkoutId: seed.checkoutId } })).toBe(1);
    const locked = await ctx.req('POST', settleUrl(seed.lockedCheckoutId), { token: leasing, body: settlementBody({ expectedVersion: 0 }), headers: writeHeaders() });
    expect(locked.status).toBe(409);
    expect(errorOf(locked.body).code).toBe('CONFLICT');
    const cross = await ctx.req('POST', settleUrl(seed.crossProjectCheckoutId), { token: leasing, body: settlementBody(), headers: writeHeaders() });
    expect(cross.status).toBe(403);
    const missing = await ctx.req('POST', settleUrl(randomUUID()), { token: leasing, body: settlementBody(), headers: writeHeaders() });
    expect(missing.status).toBe(403);
    expect(errorOf(cross.body)).toEqual(errorOf(missing.body));
    const anonymous = await ctx.req('POST', settleUrl(seed.checkoutId), { body: settlementBody(), headers: writeHeaders() });
    expect(anonymous.status).toBe(401);
  });
});
