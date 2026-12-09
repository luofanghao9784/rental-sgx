import { randomUUID } from 'node:crypto';
import { maskName } from '@sgx/domain-rules/masking';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  startCheckoutInspectionContext,
  type CheckoutInspectionContext,
  type CheckoutInspectionSeed,
} from './helpers/checkout-inspection-context';

const CLOCK_ISO = new Date('2026-12-08T00:00:00+08:00').toISOString();

const writeHeaders = () => ({ 'idempotency-key': '测试-勿用-refund-' + randomUUID() });
const refundUrl = (checkoutId: string) => '/api/v1/checkouts/' + checkoutId + '/refund';
const refundBody = (overrides: Record<string, unknown> = {}) => ({
  refundMode: 'ORIGINAL_ACCOUNT',
  originalAccountSnapshot: '测试-勿用·账户-尾号0001',
  expectedVersion: 0,
  ...overrides,
});

describe('财务退款与退租收口（真 PG 集成）', () => {
  let ctx: CheckoutInspectionContext;
  let seed: CheckoutInspectionSeed;
  let financeToken: string;

  beforeAll(async () => {
    ctx = await startCheckoutInspectionContext('checkout-refund');
  });

  beforeEach(async () => {
    seed = await ctx.seed();
    financeToken = await ctx.createAndLogin(['FINANCE'], [seed.projectId]);
  });

  afterAll(async () => {
    await ctx.dispose();
  });

  it('财务原路退款 510.50 并单向释放房态、终止合同、留痕审计', async () => {
    const approved = await ctx.seedApproved(seed.projectId);
    const headers = writeHeaders();
    const res = await ctx.req('POST', refundUrl(approved.checkoutId), {
      token: financeToken,
      headers,
      body: refundBody(),
    });
    expect(res.status).toBe(200);
    const record = await ctx.prisma.checkoutRefundRecord.findUniqueOrThrow({
      where: { checkoutId: approved.checkoutId },
    });
    expect(res.body.data).toEqual({
      checkoutId: approved.checkoutId,
      refundId: record.id,
      refundMode: 'ORIGINAL_ACCOUNT',
      refundAmount: '510.50',
      transferDepositAmount: '0.00',
      transferRentAmount: '0.00',
      actualCollectAmount: '0.00',
      status: 'REFUNDED',
      version: 1,
      refundedAt: CLOCK_ISO,
    });
    expect(record.originalAccountSnapshot).toBe('测试-勿用·账户-尾号0001');
    expect(record.operatorNameMasked).toBe(maskName(record.operatorId));
    expect(record.refundedAt.toISOString()).toBe(CLOCK_ISO);
    const checkout = await ctx.prisma.checkoutOrder.findUniqueOrThrow({
      where: { id: approved.checkoutId },
    });
    expect(checkout.status).toBe('REFUNDED');
    expect(checkout.version).toBe(1);
    const room = await ctx.prisma.room.findUniqueOrThrow({ where: { id: approved.roomId } });
    expect(room.status).toBe('AVAILABLE');
    expect(room.version).toBe(1);
    const contract = await ctx.prisma.contract.findUniqueOrThrow({
      where: { id: approved.contractId },
    });
    expect(contract.status).toBe('TERMINATED');
    const history = await ctx.prisma.roomStatusHistory.findUniqueOrThrow({
      where: { roomId_idempotencyKey: { roomId: approved.roomId, idempotencyKey: headers['idempotency-key'] } },
    });
    expect(history.fromStatus).toBe('CHECKING_OUT');
    expect(history.toStatus).toBe('AVAILABLE');
    expect(history.eventType).toBe('COMPLETE_CHECKOUT');
    expect(history.checkoutId).toBe(approved.checkoutId);
    expect(history.contractId).toBe(approved.contractId);
    const audit = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { actionCode: 'checkout:refund', resourceId: approved.checkoutId },
    });
    expect(audit.amountBefore).toBeNull();
    expect(audit.amountAfter).toBeNull();
    expect(audit.beforeSnapshot).toEqual({
      status: 'APPROVED',
      version: 0,
      refundableAmount: '510.50',
    });
    expect(audit.afterSnapshot).toEqual({
      refundId: record.id,
      refundMode: 'ORIGINAL_ACCOUNT',
      refundAmount: '510.50',
      transferDepositAmount: '0.00',
      transferRentAmount: '0.00',
      actualCollectAmount: '0.00',
      status: 'REFUNDED',
      roomStatus: 'AVAILABLE',
      contractStatus: 'TERMINATED',
      targetContractId: null,
      accountSnapshotRegistered: true,
      version: 1,
    });
  });

  it('退款幂等重放、同键异载荷与重复退款拒绝', async () => {
    const approved = await ctx.seedApproved(seed.projectId);
    const headers = writeHeaders();
    const first = await ctx.req('POST', refundUrl(approved.checkoutId), {
      token: financeToken,
      headers,
      body: refundBody(),
    });
    expect(first.status).toBe(200);
    const replay = await ctx.req('POST', refundUrl(approved.checkoutId), {
      token: financeToken,
      headers,
      body: refundBody(),
    });
    expect(replay.status).toBe(200);
    expect(replay.body.data).toEqual(first.body.data);
    expect(await ctx.prisma.checkoutRefundRecord.count({ where: { checkoutId: approved.checkoutId } })).toBe(1);
    const conflict = await ctx.req('POST', refundUrl(approved.checkoutId), {
      token: financeToken,
      headers,
      body: refundBody({ originalAccountSnapshot: '测试-勿用·账户-尾号0002' }),
    });
    expect(conflict.status).toBe(409);
    expect((conflict.body.error as { code: string }).code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    const repeated = await ctx.req('POST', refundUrl(approved.checkoutId), {
      token: financeToken,
      headers: writeHeaders(),
      body: refundBody(),
    });
    expect(repeated.status).toBe(409);
    expect(repeated.body.error).toEqual({
      code: 'REFUND_ALREADY_COMPLETED',
      message: '该退租单已完成退款，禁止重复退款',
    });
    const missing = await ctx.req('POST', refundUrl(approved.checkoutId), {
      token: financeToken,
      body: refundBody(),
    });
    expect(missing.status).toBe(400);
    expect((missing.body.error as { code: string }).code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const short = await ctx.req('POST', refundUrl(approved.checkoutId), {
      token: financeToken,
      headers: { 'idempotency-key': 'short-key' },
      body: refundBody(),
    });
    expect(short.status).toBe(400);
    expect((short.body.error as { code: string }).code).toBe('IDEMPOTENCY_KEY_TOO_SHORT');
  });

  it('仅财务可退款，未审完、跨项目、CAS 冲突与金额校验均拒绝', async () => {
    const approved = await ctx.seedApproved(seed.projectId);
    for (const role of ['LEASING', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER'] as const) {
      const token = await ctx.createAndLogin([role], [seed.projectId]);
      const res = await ctx.req('POST', refundUrl(approved.checkoutId), {
        token,
        headers: writeHeaders(),
        body: refundBody(),
      });
      expect(res.status).toBe(403);
      expect((res.body.error as { code: string }).code).toBe('AUTH_FORBIDDEN');
    }
    const unauthenticated = await ctx.req('POST', refundUrl(approved.checkoutId), {
      headers: writeHeaders(),
      body: refundBody(),
    });
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.body.data).toBeUndefined();
    const crossProject = await ctx.req('POST', refundUrl(seed.crossProjectCheckoutId), {
      token: financeToken,
      headers: writeHeaders(),
      body: refundBody(),
    });
    expect(crossProject.status).toBe(403);
    const missing = await ctx.req('POST', refundUrl(randomUUID()), {
      token: financeToken,
      headers: writeHeaders(),
      body: refundBody(),
    });
    expect(missing.status).toBe(403);
    expect(crossProject.body.error).toEqual(missing.body.error);
    const notApproved = await ctx.req('POST', refundUrl(seed.checkoutId), {
      token: financeToken,
      headers: writeHeaders(),
      body: refundBody(),
    });
    expect(notApproved.status).toBe(409);
    expect(notApproved.body.error).toEqual({
      code: 'APPROVAL_NOT_COMPLETED',
      message: '退租单未完成审批，禁止退款',
    });
    const stale = await ctx.req('POST', refundUrl(approved.checkoutId), {
      token: financeToken,
      headers: writeHeaders(),
      body: refundBody({ expectedVersion: 9 }),
    });
    expect(stale.status).toBe(409);
    expect((stale.body.error as { code: string }).code).toBe('VERSION_CONFLICT');
    const noSnapshot = await ctx.req('POST', refundUrl(approved.checkoutId), {
      token: financeToken,
      headers: writeHeaders(),
      body: refundBody({ originalAccountSnapshot: undefined }),
    });
    expect(noSnapshot.status).toBe(400);
    expect((noSnapshot.body.error as { code: string }).code).toBe('VALIDATION_ERROR');
    const zero = await ctx.seedApproved(seed.projectId);
    await ctx.prisma.checkoutSettlement.update({
      where: { checkoutId: zero.checkoutId },
      data: { refundableAmount: '0.00' },
    });
    const invalidAmount = await ctx.req('POST', refundUrl(zero.checkoutId), {
      token: financeToken,
      headers: writeHeaders(),
      body: refundBody(),
    });
    expect(invalidAmount.status).toBe(400);
    expect((invalidAmount.body.error as { code: string }).code).toBe('INVALID_AMOUNT');
    expect(await ctx.prisma.checkoutRefundRecord.count({ where: { checkoutId: approved.checkoutId } })).toBe(0);
    const untouched = await ctx.prisma.checkoutOrder.findUniqueOrThrow({
      where: { id: approved.checkoutId },
    });
    expect(untouched.status).toBe('APPROVED');
    expect(untouched.version).toBe(0);
  });
});
