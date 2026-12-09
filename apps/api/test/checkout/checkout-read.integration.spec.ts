import { randomUUID } from 'node:crypto';
import { maskName } from '@sgx/domain-rules/masking';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  startCheckoutInspectionContext,
  type CheckoutInspectionContext,
  type CheckoutInspectionSeed,
  type Envelope,
} from './helpers/checkout-inspection-context';
interface InspectionItemDetail { id: string; handoverItemId: string | null; itemName: string; isIntact: boolean; damageAmount: string; evidenceFileId: string | null; remark: string | null }
interface InspectionDetail { inspectionId: string; inspectionVersion: number; inspectedDate: string; meterReading: string; isLatest: boolean; reinspectReason: string | null; items: InspectionItemDetail[] }
interface SettlementDetail {
  settlementId: string; inspectionVersion: number; depositAmount: string; unpaidRentFee: string; overdueFee: string;
  cleaningFee: string; damageFee: string; exchangeServiceFee: string; deductionTotal: string; electricBalance: string;
  unearnedRentRefund: string; refundableAmount: string; supplementAmount: string; version: number;
}
interface ApprovalNodeDetail { nodeOrder: number; roleCode: string; status: string; actorNameMasked: string | null; comment: string | null; actedAt: string | null }
interface CheckoutDetail {
  checkoutId: string; checkoutNo: string; projectId: string; roomId: string; contractId: string; contractNo: string;
  roomNumber: string; tenantNameMasked: string; checkoutType: string; status: string; applyDate: string; expectedDate: string;
  noticeDays: number; earlyTermination: boolean; amountPendingConfirm: boolean; currentApprovalNode: number | null;
  refundDeadline: string | null; replenishDeadline: string | null; version: number; createdAt: string;
  inspection: InspectionDetail | null; settlement: SettlementDetail | null; approvalNodes: ApprovalNodeDetail[];
}
const checkoutUrl = (checkoutId: string) => '/api/v1/checkouts/' + checkoutId;
const dataOf = <T>(body: Envelope): T => (body as { data: T }).data;
const errorOf = (body: Envelope) => (body as { error: { code: string; message: string } }).error;
let ctx: CheckoutInspectionContext;
let seed: CheckoutInspectionSeed;
beforeAll(async () => { ctx = await startCheckoutInspectionContext('read'); });
afterAll(async () => { await ctx.dispose(); });
beforeEach(async () => { ctx.clock.reset(); seed = await ctx.seed(); });
describe('退租详情只读接口（真 PG 集成）', () => {
  it('返回验房版本、结算明细、脱敏主体与退款截止日', async () => {
    const leasing = await ctx.createAndLogin(['LEASING'], [seed.projectId]);
    const inspection = await ctx.prisma.checkoutInspection.create({
      data: {
        projectId: seed.projectId, checkoutId: seed.checkoutId, inspectionVersion: 1, inspectedDate: new Date('2026-12-09'),
        meterReading: '12345.60', isLatest: true, inspectorId: randomUUID(), inspectorNameMasked: '测*****',
        confirmedAt: new Date('2026-12-09T02:00:00.000Z'), idempotencyKey: '测试-勿用-idem-read-' + randomUUID(),
      },
    });
    const tableItem = await ctx.prisma.checkoutInspectionItem.create({
      data: { inspectionId: inspection.id, itemName: '测试-勿用-餐桌', isIntact: false, damageAmount: '200.00', remark: '测试-勿用-桌角破损' },
    });
    const cabinetItem = await ctx.prisma.checkoutInspectionItem.create({
      data: { inspectionId: inspection.id, itemName: '测试-勿用-衣柜', isIntact: true, damageAmount: '0.00' },
    });
    const settlement = await ctx.prisma.checkoutSettlement.create({
      data: {
        projectId: seed.projectId, checkoutId: seed.checkoutId, inspectionVersion: 1, depositAmount: '1000.00',
        unpaidRentFee: '0.00', overdueFee: '0.00', cleaningFee: '375.00', damageFee: '200.00', exchangeServiceFee: '0.00',
        deductionTotal: '575.00', electricBalance: '0.00', unearnedRentRefund: '0.00', refundableAmount: '425.00',
        supplementAmount: '0.00', version: 0,
      },
    });
    await ctx.prisma.checkoutOrder.update({
      where: { id: seed.checkoutId },
      data: { status: 'INSPECTED', currentInspectionId: inspection.id, refundDeadline: new Date('2026-12-16') },
    });
    const res = await ctx.req('GET', checkoutUrl(seed.checkoutId), { token: leasing });
    expect(res.status).toBe(200);
    const detail = dataOf<CheckoutDetail>(res.body);
    expect(detail.checkoutId).toBe(seed.checkoutId);
    expect(detail.checkoutNo).toMatch(/^CO-/);
    expect(detail.projectId).toBe(seed.projectId);
    expect(detail.contractId).toBe(seed.contractId);
    expect(detail.roomNumber).toBe('20-01-01');
    expect(detail.tenantNameMasked).toBe(maskName('测试-勿用-验房租客'));
    expect(detail.checkoutType).toBe('NORMAL');
    expect(detail.status).toBe('INSPECTED');
    expect(detail.applyDate).toBe('2026-12-08');
    expect(detail.expectedDate).toBe('2026-12-09');
    expect(detail.noticeDays).toBe(1);
    expect(detail.earlyTermination).toBe(true);
    expect(detail.refundDeadline).toBe('2026-12-16');
    expect(detail.replenishDeadline).toBeNull();
    expect(detail.version).toBe(0);
    const expectedItems = [
      { id: tableItem.id, handoverItemId: null, itemName: '测试-勿用-餐桌', isIntact: false, damageAmount: '200.00', evidenceFileId: null, remark: '测试-勿用-桌角破损' },
      { id: cabinetItem.id, handoverItemId: null, itemName: '测试-勿用-衣柜', isIntact: true, damageAmount: '0.00', evidenceFileId: null, remark: null },
    ].sort((left, right) => (left.id < right.id ? -1 : 1));
    expect(detail.inspection).toEqual({
      inspectionId: inspection.id, inspectionVersion: 1, inspectedDate: '2026-12-09', meterReading: '12345.60',
      isLatest: true, reinspectReason: null,
      items: expectedItems,
    });
    expect(detail.settlement).toEqual({
      settlementId: settlement.id, inspectionVersion: 1, depositAmount: '1000.00', unpaidRentFee: '0.00', overdueFee: '0.00',
      cleaningFee: '375.00', damageFee: '200.00', exchangeServiceFee: '0.00', deductionTotal: '575.00', electricBalance: '0.00',
      unearnedRentRefund: '0.00', refundableAmount: '425.00', supplementAmount: '0.00', version: 0,
    });
    expect(detail.approvalNodes).toEqual([]);
  });
  it('审批中退租单返回四级节点与当前节点，未验房未结算时明细为空', async () => {
    const leasing = await ctx.createAndLogin(['LEASING'], [seed.projectId]);
    const res = await ctx.req('GET', checkoutUrl(seed.lockedCheckoutId), { token: leasing });
    expect(res.status).toBe(200);
    const detail = dataOf<CheckoutDetail>(res.body);
    expect(detail.status).toBe('IN_APPROVAL');
    expect(detail.currentApprovalNode).toBe(1);
    expect(detail.inspection).toBeNull();
    expect(detail.settlement).toBeNull();
    expect(detail.approvalNodes.map((node) => node.nodeOrder)).toEqual([1, 2, 3, 4]);
    expect(detail.approvalNodes.map((node) => node.roleCode)).toEqual(['LEASING', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER', 'FINANCE']);
    expect(detail.approvalNodes.map((node) => node.status)).toEqual(['PENDING', 'PENDING', 'PENDING', 'PENDING']);
    for (const node of detail.approvalNodes) {
      expect(node.actorNameMasked).toBeNull();
      expect(node.comment).toBeNull();
      expect(node.actedAt).toBeNull();
    }
  });
  it('四个内部角色均可读，跨项目与不存在退租单 403 同构且未认证 401', async () => {
    for (const role of ['LEASING', 'FINANCE', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER'] as const) {
      const token = await ctx.createAndLogin([role], [seed.projectId]);
      const res = await ctx.req('GET', checkoutUrl(seed.lockedCheckoutId), { token });
      expect(res.status).toBe(200);
      expect(dataOf<CheckoutDetail>(res.body).checkoutId).toBe(seed.lockedCheckoutId);
    }
    const leasing = await ctx.createAndLogin(['LEASING'], [seed.projectId]);
    const cross = await ctx.req('GET', checkoutUrl(seed.crossProjectCheckoutId), { token: leasing });
    const missing = await ctx.req('GET', checkoutUrl(randomUUID()), { token: leasing });
    const malformed = await ctx.req('GET', checkoutUrl('not-a-uuid'), { token: leasing });
    expect(cross.status).toBe(403);
    expect(missing.status).toBe(403);
    expect(malformed.status).toBe(403);
    expect(errorOf(cross.body)).toEqual(errorOf(missing.body));
    expect(errorOf(malformed.body)).toEqual(errorOf(missing.body));
    const anonymous = await ctx.req('GET', checkoutUrl(seed.lockedCheckoutId));
    expect(anonymous.status).toBe(401);
    expect((anonymous.body as { data?: unknown }).data).toBeUndefined();
  });
});