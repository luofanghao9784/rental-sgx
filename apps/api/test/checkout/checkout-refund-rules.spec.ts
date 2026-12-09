import { describe, expect, it } from 'vitest';
import { DomainHttpException } from '../../src/common/http-envelope';
import {
  assertRefundAccountSnapshot,
  buildExchangeTransferRefundPlan,
  buildOriginalAccountRefundPlan,
  type RefundSettlementAmounts,
} from '../../src/checkout/checkout-refund';

const baseSettlement: RefundSettlementAmounts = {
  depositAmount: '1000.00',
  unearnedRentRefund: '0.00',
  refundableAmount: '510.50',
  supplementAmount: '0.00',
  exchangeServiceFee: '0.00',
};

function expectDomainError(run: () => unknown, status: number, code: string): void {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    expect((error as DomainHttpException).getStatus()).toBe(status);
    expect((error as DomainHttpException).errorCode).toBe(code);
    return;
  }
  throw new Error('预期抛出 DomainHttpException，但调用成功返回');
}

describe('RQ-011 退款金额与换房余额转用规则', () => {
  it('原路退款取结算应退金额，不转用余额，状态 REFUNDED', () => {
    const plan = buildOriginalAccountRefundPlan(baseSettlement);
    expect(plan).toEqual({
      refundMode: 'ORIGINAL_ACCOUNT',
      refundAmount: '510.50',
      transferDepositAmount: '0.00',
      transferRentAmount: '0.00',
      actualCollectAmount: '0.00',
      nextStatus: 'REFUNDED',
    });
  });

  it('原路退款应退金额为 0 或负数返回 400 INVALID_AMOUNT，即使存在应补金额也不退款', () => {
    expectDomainError(() => buildOriginalAccountRefundPlan({ ...baseSettlement, refundableAmount: '0.00', supplementAmount: '495.00' }), 400, 'INVALID_AMOUNT');
    expectDomainError(() => buildOriginalAccountRefundPlan({ ...baseSettlement, refundableAmount: '-1.00' }), 400, 'INVALID_AMOUNT');
  });

  it('换房结清把押金与未住房租分记为 A 类转用，状态 CLOSED', () => {
    const plan = buildExchangeTransferRefundPlan({
      settlement: { ...baseSettlement, unearnedRentRefund: '3600.00', refundableAmount: '4600.00' },
      newContractReceivable: '4600.00',
    });
    expect(plan).toEqual({
      refundMode: 'EXCHANGE_TRANSFER',
      refundAmount: '0.00',
      transferDepositAmount: '1000.00',
      transferRentAmount: '3600.00',
      actualCollectAmount: '0.00',
      nextStatus: 'CLOSED',
    });
  });

  it('换房转用额高于新合同应收时多退，低于时少补记为 B 类实收', () => {
    const excess = buildExchangeTransferRefundPlan({
      settlement: { ...baseSettlement, unearnedRentRefund: '3600.00', refundableAmount: '4600.00' },
      newContractReceivable: '4000.00',
    });
    expect(excess.refundAmount).toBe('600.00');
    expect(excess.actualCollectAmount).toBe('0.00');
    const shortfall = buildExchangeTransferRefundPlan({
      settlement: { ...baseSettlement, unearnedRentRefund: '3600.00', refundableAmount: '4600.00' },
      newContractReceivable: '5000.00',
    });
    expect(shortfall.refundAmount).toBe('0.00');
    expect(shortfall.actualCollectAmount).toBe('400.00');
    expect(shortfall.transferDepositAmount).toBe('1000.00');
    expect(shortfall.transferRentAmount).toBe('3600.00');
  });

  it('换房服务费开关未开启时传非零服务费返回 400 EXCHANGE_FEE_MUST_BE_ZERO', () => {
    expectDomainError(() => buildExchangeTransferRefundPlan({
      settlement: { ...baseSettlement, exchangeServiceFee: '1.00' },
      newContractReceivable: '4600.00',
    }), 400, 'EXCHANGE_FEE_MUST_BE_ZERO');
  });

  it('原路退款必须登记原账户快照，换房结清可不登记', () => {
    expectDomainError(() => assertRefundAccountSnapshot('ORIGINAL_ACCOUNT', undefined), 400, 'VALIDATION_ERROR');
    expectDomainError(() => assertRefundAccountSnapshot('ORIGINAL_ACCOUNT', '   '), 400, 'VALIDATION_ERROR');
    expect(assertRefundAccountSnapshot('ORIGINAL_ACCOUNT', '测试-勿用·账户-尾号0001')).toBeUndefined();
    expect(assertRefundAccountSnapshot('EXCHANGE_TRANSFER', undefined)).toBeUndefined();
  });
});