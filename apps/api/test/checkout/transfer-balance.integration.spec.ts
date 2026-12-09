import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  startCheckoutInspectionContext,
  type CheckoutInspectionContext,
  type CheckoutInspectionSeed,
} from './helpers/checkout-inspection-context';

const CLOCK_ISO = new Date('2026-12-08T00:00:00+08:00').toISOString();

const writeHeaders = () => ({ 'idempotency-key': '测试-勿用-transfer-' + randomUUID() });
const refundUrl = (checkoutId: string) => '/api/v1/checkouts/' + checkoutId + '/refund';
const exchangeBody = (targetContractId: string, expectedVersion = 0) => ({
  refundMode: 'EXCHANGE_TRANSFER',
  targetContractId,
  expectedVersion,
});
const errorOf = (body: unknown) => (body as { error: { code: string; message: string } }).error;

describe('换房余额 A/B 类转用与结清（真 PG 集成）', () => {
  let ctx: CheckoutInspectionContext;
  let seed: CheckoutInspectionSeed;
  let financeToken: string;

  beforeAll(async () => {
    ctx = await startCheckoutInspectionContext('checkout-transfer');
  });

  beforeEach(async () => {
    seed = await ctx.seed();
    financeToken = await ctx.createAndLogin(['FINANCE'], [seed.projectId]);
  });

  afterAll(async () => {
    await ctx.dispose();
  });

  it('押金与未住房租记 A 类转用、实收记 B 类并完成房态与合同收口', async () => {
    const exchange = await ctx.seedExchange(seed.projectId);
    const headers = writeHeaders();
    const res = await ctx.req('POST', refundUrl(exchange.checkoutId), {
      token: financeToken,
      headers,
      body: exchangeBody(exchange.targetContractId),
    });
    expect(res.status).toBe(200);
    const record = await ctx.prisma.checkoutRefundRecord.findUniqueOrThrow({
      where: { checkoutId: exchange.checkoutId },
    });
    expect(res.body.data).toEqual({
      checkoutId: exchange.checkoutId,
      refundId: record.id,
      refundMode: 'EXCHANGE_TRANSFER',
      refundAmount: '0.00',
      transferDepositAmount: '1000.00',
      transferRentAmount: '3600.00',
      actualCollectAmount: '0.00',
      status: 'CLOSED',
      version: 1,
      refundedAt: CLOCK_ISO,
    });
    expect(record.originalAccountSnapshot).toBe('');
    expect(record.transferDepositAmount.toString()).toBe('1000');
    const chain = await ctx.prisma.roomExchangeChain.findUniqueOrThrow({
      where: { id: exchange.chainId },
    });
    expect(chain.chainStatus).toBe('SETTLED');
    expect(chain.targetContractId).toBe(exchange.targetContractId);
    expect(chain.version).toBe(1);
    const checkout = await ctx.prisma.checkoutOrder.findUniqueOrThrow({
      where: { id: exchange.checkoutId },
    });
    expect(checkout.status).toBe('CLOSED');
    expect(checkout.version).toBe(1);
    const sourceRoom = await ctx.prisma.room.findUniqueOrThrow({ where: { id: exchange.roomId } });
    expect(sourceRoom.status).toBe('AVAILABLE');
    const sourceContract = await ctx.prisma.contract.findUniqueOrThrow({
      where: { id: exchange.contractId },
    });
    expect(sourceContract.status).toBe('TERMINATED');
    const targetContract = await ctx.prisma.contract.findUniqueOrThrow({
      where: { id: exchange.targetContractId },
    });
    expect(targetContract.status).toBe('ACTIVE');
    const history = await ctx.prisma.roomStatusHistory.findUniqueOrThrow({
      where: { roomId_idempotencyKey: { roomId: exchange.roomId, idempotencyKey: headers['idempotency-key'] } },
    });
    expect(history.fromStatus).toBe('CHECKING_OUT');
    expect(history.toStatus).toBe('AVAILABLE');
    expect(history.eventType).toBe('COMPLETE_CHECKOUT');
    expect(history.checkoutId).toBe(exchange.checkoutId);
    const audit = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { actionCode: 'checkout:refund', resourceId: exchange.checkoutId },
    });
    expect(audit.afterSnapshot).toEqual({
      refundId: record.id,
      refundMode: 'EXCHANGE_TRANSFER',
      refundAmount: '0.00',
      transferDepositAmount: '1000.00',
      transferRentAmount: '3600.00',
      actualCollectAmount: '0.00',
      status: 'CLOSED',
      roomStatus: 'AVAILABLE',
      contractStatus: 'TERMINATED',
      targetContractId: exchange.targetContractId,
      accountSnapshotRegistered: false,
      version: 1,
    });
  });

  it('新合同应收低于与高于转用额时分别多退、少补一次结清', async () => {
    const lower = await ctx.seedExchange(seed.projectId, '3000.00');
    const lowerRes = await ctx.req('POST', refundUrl(lower.checkoutId), {
      token: financeToken,
      headers: writeHeaders(),
      body: exchangeBody(lower.targetContractId),
    });
    expect(lowerRes.status).toBe(200);
    const lowerData = lowerRes.body.data as { refundAmount: string; actualCollectAmount: string; status: string };
    expect(lowerData.refundAmount).toBe('600.00');
    expect(lowerData.actualCollectAmount).toBe('0.00');
    expect(lowerData.status).toBe('CLOSED');
    const higher = await ctx.seedExchange(seed.projectId, '4000.00');
    const higherRes = await ctx.req('POST', refundUrl(higher.checkoutId), {
      token: financeToken,
      headers: writeHeaders(),
      body: exchangeBody(higher.targetContractId),
    });
    expect(higherRes.status).toBe(200);
    const higherData = higherRes.body.data as { refundAmount: string; actualCollectAmount: string; status: string };
    expect(higherData.refundAmount).toBe('0.00');
    expect(higherData.actualCollectAmount).toBe('400.00');
    expect(higherData.status).toBe('CLOSED');
    const higherRecord = await ctx.prisma.checkoutRefundRecord.findUniqueOrThrow({
      where: { checkoutId: higher.checkoutId },
    });
    expect(higherRecord.actualCollectAmount.toString()).toBe('400');
    expect(higherRecord.refundAmount.toString()).toBe('0');
  });

  it('无换房链、链状态非法、目标合同不一致与跨项目目标均拒绝', async () => {
    const noChain = await ctx.seedApproved(seed.projectId);
    const noChainRes = await ctx.req('POST', refundUrl(noChain.checkoutId), {
      token: financeToken,
      headers: writeHeaders(),
      body: exchangeBody(randomUUID()),
    });
    expect(noChainRes.status).toBe(409);
    expect(errorOf(noChainRes.body)).toEqual({ code: 'CONFLICT', message: '换房链状态不允许结清' });
    const cancelled = await ctx.seedExchange(seed.projectId);
    await ctx.prisma.roomExchangeChain.update({
      where: { id: cancelled.chainId },
      data: { chainStatus: 'CANCELLED' },
    });
    const cancelledRes = await ctx.req('POST', refundUrl(cancelled.checkoutId), {
      token: financeToken,
      headers: writeHeaders(),
      body: exchangeBody(cancelled.targetContractId),
    });
    expect(cancelledRes.status).toBe(409);
    expect(errorOf(cancelledRes.body)).toEqual({ code: 'CONFLICT', message: '换房链状态不允许结清' });
    const mismatch = await ctx.seedExchange(seed.projectId);
    const other = await ctx.seedApproved(seed.projectId);
    await ctx.prisma.roomExchangeChain.update({
      where: { id: mismatch.chainId },
      data: { targetContractId: other.contractId },
    });
    const mismatchRes = await ctx.req('POST', refundUrl(mismatch.checkoutId), {
      token: financeToken,
      headers: writeHeaders(),
      body: exchangeBody(mismatch.targetContractId),
    });
    expect(mismatchRes.status).toBe(409);
    expect(errorOf(mismatchRes.body)).toEqual({ code: 'CONFLICT', message: '换房结清目标合同与换房链不一致' });
    const cross = await ctx.seedExchange(seed.projectId);
    const foreignContract = await ctx.prisma.contract.findFirstOrThrow({
      where: { projectId: { not: cross.projectId } },
      select: { id: true },
    });
    const crossRes = await ctx.req('POST', refundUrl(cross.checkoutId), {
      token: financeToken,
      headers: writeHeaders(),
      body: exchangeBody(foreignContract.id),
    });
    expect(crossRes.status).toBe(409);
    expect(errorOf(crossRes.body)).toEqual({
      code: 'CONFLICT',
      message: '换房结清目标合同不存在或不属于本项目',
    });
    expect(await ctx.prisma.checkoutRefundRecord.count({ where: { checkoutId: cross.checkoutId } })).toBe(0);
    const untouched = await ctx.prisma.checkoutOrder.findUniqueOrThrow({ where: { id: cross.checkoutId } });
    expect(untouched.status).toBe('APPROVED');
    expect(untouched.version).toBe(0);
  });
});
