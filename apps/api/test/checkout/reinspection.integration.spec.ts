import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  startCheckoutInspectionContext,
  type CheckoutInspectionContext,
  type CheckoutInspectionSeed,
  type Envelope,
} from './helpers/checkout-inspection-context';
interface ReinspectionPayload {
  checkoutId: string; inspectionId: string; inspectionVersion: number; inspectedDate: string;
  meterReading: string; isLatest: true; reinspectReason: string | null; refundDeadline: string; version: number;
}
let ctx: CheckoutInspectionContext;
let seed: CheckoutInspectionSeed;
const inspectionUrl = (checkoutId: string) => '/api/v1/checkouts/' + checkoutId + '/inspections';
const writeHeaders = () => ({ 'idempotency-key': '测试-勿用-idem-reinspect-' + randomUUID() });
const inspectionBody = (overrides: Record<string, unknown> = {}) => ({
  inspectedDate: '2026-12-09', meterReading: '12345.60',
  items: [{ itemName: '测试-勿用-餐桌', isIntact: false, damageAmount: '200.00' }], expectedVersion: 0, ...overrides,
});
const dataOf = <T>(body: Envelope): T => (body as { data: T }).data;
const errorOf = (body: Envelope) => (body as { error: { code: string; message: string } }).error;
describe('重新验房版本保留（真 PG 集成）', () => {
  beforeAll(async () => { ctx = await startCheckoutInspectionContext('reinspection'); });
  afterAll(async () => { await ctx.dispose(); });
  beforeEach(async () => { ctx.clock.reset(); seed = await ctx.seed(); });
  it('重新验房版本递增、旧版本 isLatest 置否并更新退款截止日与审计', async () => {
    const token = await ctx.createAndLogin(['LEASING'], [seed.projectId]);
    const first = await ctx.req('POST', inspectionUrl(seed.checkoutId), { token, body: inspectionBody(), headers: writeHeaders() });
    expect(first.status).toBe(201);
    const firstPayload = dataOf<ReinspectionPayload>(first.body);
    const evidenceFileId = await ctx.createFileAsset(seed.projectId);
    const second = await ctx.req('POST', inspectionUrl(seed.checkoutId), {
      token, headers: writeHeaders(),
      body: inspectionBody({
        inspectedDate: '2026-12-10', meterReading: '12350.00', expectedVersion: 1,
        reinspectReason: '测试-勿用-墙皮脱落需复验',
        items: [{
          itemName: '测试-勿用-餐桌', isIntact: false, damageAmount: '250.00', evidenceFileId,
        }],
      }),
    });
    expect(second.status).toBe(201);
    const secondPayload = dataOf<ReinspectionPayload>(second.body);
    expect(secondPayload.inspectionVersion).toBe(2);
    expect(secondPayload.inspectedDate).toBe('2026-12-10');
    expect(secondPayload.meterReading).toBe('12350.00');
    expect(secondPayload.reinspectReason).toBe('测试-勿用-墙皮脱落需复验');
    expect(secondPayload.refundDeadline).toBe('2026-12-17');
    expect(secondPayload.version).toBe(2);
    const inspections = await ctx.prisma.checkoutInspection.findMany({
      where: { checkoutId: seed.checkoutId }, orderBy: { inspectionVersion: 'asc' },
    });
    expect(inspections.length).toBe(2);
    expect(inspections[0].id).toBe(firstPayload.inspectionId);
    expect(inspections[0].isLatest).toBe(false);
    expect(inspections[0].inspectionVersion).toBe(1);
    expect(inspections[1].id).toBe(secondPayload.inspectionId);
    expect(inspections[1].isLatest).toBe(true);
    expect(inspections[1].reinspectReason).toBe('测试-勿用-墙皮脱落需复验');
    const file = await ctx.prisma.fileAsset.findUniqueOrThrow({ where: { id: evidenceFileId } });
    expect(file.bizRefId).toBe(secondPayload.inspectionId);
    const order = await ctx.prisma.checkoutOrder.findUniqueOrThrow({ where: { id: seed.checkoutId } });
    expect(order.currentInspectionId).toBe(secondPayload.inspectionId);
    expect(order.version).toBe(2);
    const audit = await ctx.prisma.auditLog.findFirst({ where: { actionCode: 'checkout:reinspect', resourceId: seed.checkoutId } });
    expect(audit).not.toBeNull();
    if (!audit) throw new Error('缺少重新验房审计记录');
    expect(audit.beforeSnapshot).toEqual({ inspectionVersion: 1, status: 'INSPECTED' });
    expect(audit.afterSnapshot).toEqual({
      inspectionId: secondPayload.inspectionId, inspectionVersion: 2, inspectedDate: '2026-12-10',
      meterReading: '12350.00', itemCount: 1, damageTotal: '250.00',
      reinspectReason: '测试-勿用-墙皮脱落需复验', refundDeadline: '2026-12-17',
    });
  });
  it('重新验房缺原因返回 400 且不产生新版本', async () => {
    const token = await ctx.createAndLogin(['LEASING'], [seed.projectId]);
    const first = await ctx.req('POST', inspectionUrl(seed.checkoutId), { token, body: inspectionBody(), headers: writeHeaders() });
    expect(first.status).toBe(201);
    const retry = await ctx.req('POST', inspectionUrl(seed.checkoutId), {
      token, body: inspectionBody({ expectedVersion: 1 }), headers: writeHeaders(),
    });
    expect(retry.status).toBe(400);
    expect(errorOf(retry.body).code).toBe('INSPECTION_REASON_REQUIRED');
    expect(await ctx.prisma.checkoutInspection.count({ where: { checkoutId: seed.checkoutId } })).toBe(1);
    const order = await ctx.prisma.checkoutOrder.findUniqueOrThrow({ where: { id: seed.checkoutId } });
    expect(order.version).toBe(1);
  });
  it('审批开始后重新验房返回 409 INSPECTION_LOCKED 且不落库', async () => {
    const token = await ctx.createAndLogin(['LEASING'], [seed.projectId]);
    const res = await ctx.req('POST', inspectionUrl(seed.lockedCheckoutId), {
      token, body: inspectionBody(), headers: writeHeaders(),
    });
    expect(res.status).toBe(409);
    expect(errorOf(res.body).code).toBe('INSPECTION_LOCKED');
    expect(await ctx.prisma.checkoutInspection.count({ where: { checkoutId: seed.lockedCheckoutId } })).toBe(0);
  });
});
