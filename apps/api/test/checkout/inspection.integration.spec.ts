import { randomUUID } from 'node:crypto';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  startCheckoutInspectionContext,
  type CheckoutInspectionContext,
  type CheckoutInspectionSeed,
  type Envelope,
} from './helpers/checkout-inspection-context';
interface InspectionItemPayload {
  id: string; handoverItemId: string | null; itemName: string; isIntact: boolean;
  damageAmount: string; evidenceFileId: string | null; remark: string | null;
}
interface InspectionPayload {
  checkoutId: string; inspectionId: string; inspectionVersion: number; inspectedDate: string;
  meterReading: string; isLatest: true; reinspectReason: string | null;
  items: InspectionItemPayload[]; refundDeadline: string; status: string; version: number;
}
const INSPECTED_DATE = '2026-12-09';
let ctx: CheckoutInspectionContext;
let seed: CheckoutInspectionSeed;
const inspectionUrl = (checkoutId: string) => '/api/v1/checkouts/' + checkoutId + '/inspections';
const writeHeaders = () => ({ 'idempotency-key': '测试-勿用-idem-inspect-' + randomUUID() });
const buildItems = (evidenceFileId?: string) =>
  Array.from({ length: 15 }, (_, index) => ({
    itemName: '测试-勿用-清单项' + index,
    isIntact: index !== 3,
    damageAmount: index === 3 ? '200.00' : '0.00',
    ...(index === 3 && evidenceFileId ? { evidenceFileId } : {}),
  }));
const inspectionBody = (overrides: Record<string, unknown> = {}, evidenceFileId?: string) => ({
  inspectedDate: INSPECTED_DATE, meterReading: '12345.60', items: buildItems(evidenceFileId), expectedVersion: 0, ...overrides,
});
const dataOf = <T>(body: Envelope): T => (body as { data: T }).data;
const errorOf = (body: Envelope) => (body as { error: { code: string; message: string } }).error;
describe('退房验房接口（真 PG 集成）', () => {
  beforeAll(async () => { ctx = await startCheckoutInspectionContext('inspection'); });
  afterAll(async () => { await ctx.dispose(); });
  beforeEach(async () => { ctx.clock.reset(); seed = await ctx.seed(); });
  it('AC-1：首次验房返回读数、清单与退款截止日并落库审计', async () => {
    const token = await ctx.createAndLogin(['LEASING'], [seed.projectId]);
    const evidenceFileId = await ctx.createFileAsset(seed.projectId);
    const res = await ctx.req('POST', inspectionUrl(seed.checkoutId), {
      token, body: inspectionBody({}, evidenceFileId), headers: writeHeaders(),
    });
    expect(res.status).toBe(201);
    const payload = dataOf<InspectionPayload>(res.body);
    expect(payload.checkoutId).toBe(seed.checkoutId);
    expect(payload.inspectionVersion).toBe(1);
    expect(payload.meterReading).toBe('12345.60');
    expect(payload.inspectedDate).toBe(INSPECTED_DATE);
    expect(payload.isLatest).toBe(true);
    expect(payload.reinspectReason).toBeNull();
    expect(payload.items.length).toBe(15);
    expect(payload.items[3].itemName).toBe('测试-勿用-清单项3');
    expect(payload.items[3].isIntact).toBe(false);
    expect(payload.items[3].damageAmount).toBe('200.00');
    expect(payload.items[3].evidenceFileId).toBe(evidenceFileId);
    expect(payload.items[0].damageAmount).toBe('0.00');
    expect(payload.refundDeadline).toBe('2026-12-16');
    expect(payload.status).toBe('INSPECTED');
    expect(payload.version).toBe(1);
    const inspections = await ctx.prisma.checkoutInspection.findMany({ where: { checkoutId: seed.checkoutId } });
    expect(inspections.length).toBe(1);
    expect(inspections[0].inspectionVersion).toBe(1);
    expect(inspections[0].isLatest).toBe(true);
    expect(toMoneyStr(inspections[0].meterReading)).toBe('12345.60');
    const items = await ctx.prisma.checkoutInspectionItem.findMany({ where: { inspectionId: payload.inspectionId } });
    expect(items.length).toBe(15);
    const order = await ctx.prisma.checkoutOrder.findUniqueOrThrow({ where: { id: seed.checkoutId } });
    expect(order.status).toBe('INSPECTED');
    expect(order.version).toBe(1);
    expect(order.currentInspectionId).toBe(payload.inspectionId);
    expect(order.refundDeadline?.toISOString().slice(0, 10)).toBe('2026-12-16');
    const file = await ctx.prisma.fileAsset.findUniqueOrThrow({ where: { id: evidenceFileId } });
    expect(file.bizRefId).toBe(payload.inspectionId);
    const audit = await ctx.prisma.auditLog.findFirst({ where: { actionCode: 'checkout:inspect', resourceId: seed.checkoutId } });
    expect(audit).not.toBeNull();
    if (!audit) throw new Error('缺少验房审计记录');
    expect(audit.projectId).toBe(seed.projectId);
    expect(audit.roomId).toBe(seed.roomId);
    expect(audit.amountBefore).toBeNull();
    expect(audit.amountAfter).toBeNull();
    expect(audit.beforeSnapshot).toEqual({ inspectionVersion: null, status: 'APPLIED' });
    expect(audit.afterSnapshot).toEqual({
      inspectionId: payload.inspectionId, inspectionVersion: 1, inspectedDate: INSPECTED_DATE,
      meterReading: '12345.60', itemCount: 15, damageTotal: '200.00', reinspectReason: null, refundDeadline: '2026-12-16',
    });
  });
  it('幂等重放返回同一验房单，同键异载荷、缺失与过短幂等键按错误码拒绝', async () => {
    const token = await ctx.createAndLogin(['LEASING'], [seed.projectId]);
    const headers = writeHeaders();
    const first = await ctx.req('POST', inspectionUrl(seed.checkoutId), { token, body: inspectionBody(), headers });
    expect(first.status).toBe(201);
    const firstPayload = dataOf<InspectionPayload>(first.body);
    const replay = await ctx.req('POST', inspectionUrl(seed.checkoutId), { token, body: inspectionBody(), headers });
    expect(replay.status).toBe(201);
    expect(dataOf<InspectionPayload>(replay.body).inspectionId).toBe(firstPayload.inspectionId);
    expect(await ctx.prisma.checkoutInspection.count({ where: { checkoutId: seed.checkoutId } })).toBe(1);
    const conflict = await ctx.req('POST', inspectionUrl(seed.checkoutId), {
      token, body: inspectionBody({ meterReading: '999.99' }), headers,
    });
    expect(conflict.status).toBe(409);
    expect(errorOf(conflict.body).code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    const missing = await ctx.req('POST', inspectionUrl(seed.checkoutId), { token, body: inspectionBody() });
    expect(missing.status).toBe(400);
    expect(errorOf(missing.body).code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const short = await ctx.req('POST', inspectionUrl(seed.checkoutId), {
      token, body: inspectionBody(), headers: { 'idempotency-key': 'short-key' },
    });
    expect(short.status).toBe(400);
    expect(errorOf(short.body).code).toBe('IDEMPOTENCY_KEY_TOO_SHORT');
  });
  it('仅 LEASING 可验房，跨项目与不存在退租单 403 同构且未认证 401', async () => {
    const leasing = await ctx.createAndLogin(['LEASING'], [seed.projectId]);
    const finance = await ctx.createAndLogin(['FINANCE'], [seed.projectId]);
    const business = await ctx.createAndLogin(['BUSINESS_MANAGER'], [seed.projectId]);
    const financeRes = await ctx.req('POST', inspectionUrl(seed.checkoutId), { token: finance, body: inspectionBody(), headers: writeHeaders() });
    expect(financeRes.status).toBe(403);
    expect(errorOf(financeRes.body).code).toBe('AUTH_FORBIDDEN');
    const businessRes = await ctx.req('POST', inspectionUrl(seed.checkoutId), { token: business, body: inspectionBody(), headers: writeHeaders() });
    expect(businessRes.status).toBe(403);
    expect(errorOf(businessRes.body).code).toBe('AUTH_FORBIDDEN');
    const cross = await ctx.req('POST', inspectionUrl(seed.crossProjectCheckoutId), { token: leasing, body: inspectionBody(), headers: writeHeaders() });
    expect(cross.status).toBe(403);
    const missing = await ctx.req('POST', inspectionUrl(randomUUID()), { token: leasing, body: inspectionBody(), headers: writeHeaders() });
    expect(missing.status).toBe(403);
    expect(errorOf(cross.body)).toEqual(errorOf(missing.body));
    const anonymous = await ctx.req('POST', inspectionUrl(seed.checkoutId), { body: inspectionBody(), headers: writeHeaders() });
    expect(anonymous.status).toBe(401);
    expect((anonymous.body as { data?: unknown }).data).toBeUndefined();
  });
  it('读数缺失、清单为空、金额非法、未知字段与版本冲突按错误码拒绝且不落库', async () => {
    const token = await ctx.createAndLogin(['LEASING'], [seed.projectId]);
    const cases: Array<{ body: Record<string, unknown>; status: number; code: string }> = [
      { body: inspectionBody({ meterReading: undefined }), status: 400, code: 'METER_READING_REQUIRED' },
      { body: inspectionBody({ items: [] }), status: 400, code: 'INSPECTION_INCOMPLETE' },
      { body: inspectionBody({ items: [{ itemName: '测试-勿用-坏金额', isIntact: true, damageAmount: 'abc' }] }), status: 400, code: 'INVALID_AMOUNT' },
      { body: inspectionBody({ vacantDays: 3 }), status: 400, code: 'VALIDATION_ERROR' },
      { body: inspectionBody({ expectedVersion: 9 }), status: 409, code: 'VERSION_CONFLICT' },
    ];
    for (const testCase of cases) {
      const res = await ctx.req('POST', inspectionUrl(seed.checkoutId), { token, body: testCase.body, headers: writeHeaders() });
      expect(res.status).toBe(testCase.status);
      expect(errorOf(res.body).code).toBe(testCase.code);
    }
    expect(await ctx.prisma.checkoutInspection.count({ where: { checkoutId: seed.checkoutId } })).toBe(0);
    const order = await ctx.prisma.checkoutOrder.findUniqueOrThrow({ where: { id: seed.checkoutId } });
    expect(order.status).toBe('APPLIED');
    expect(order.version).toBe(0);
  });
});
