import { calculateExchangeTransfer, CheckoutSettlementError } from '@sgx/domain-rules/checkout-settlement';
import { compareMoney, toMoneyStr } from '@sgx/domain-rules/money';
import { DomainHttpException } from '../common/http-envelope';

export type CheckoutRefundMode = 'ORIGINAL_ACCOUNT' | 'EXCHANGE_TRANSFER';
type MoneyValue = Parameters<typeof toMoneyStr>[0];

/** 结算表中参与退款/转用计算的金额列（Prisma Decimal 或十进制字符串）。 */
export interface RefundSettlementAmounts {
  depositAmount: MoneyValue;
  unearnedRentRefund: MoneyValue;
  refundableAmount: MoneyValue;
  supplementAmount: MoneyValue;
  exchangeServiceFee: MoneyValue;
}

export interface CheckoutRefundPlan {
  refundMode: CheckoutRefundMode;
  refundAmount: string;
  transferDepositAmount: string;
  transferRentAmount: string;
  actualCollectAmount: string;
  nextStatus: 'REFUNDED' | 'CLOSED';
}

function mapExchangeTransferError(error: unknown): never {
  if (error instanceof CheckoutSettlementError) {
    if (error.code === 'EXCHANGE_FEE_MUST_BE_ZERO') throw new DomainHttpException(400, 'EXCHANGE_FEE_MUST_BE_ZERO', error.message);
    throw new DomainHttpException(400, 'VALIDATION_ERROR', error.message);
  }
  throw error;
}

/** RQ-011 §6.1 原路退款：金额只取服务端结算快照，应退金额非正时拒绝。 */
export function buildOriginalAccountRefundPlan(settlement: RefundSettlementAmounts): CheckoutRefundPlan {
  const refundableAmount = toMoneyStr(settlement.refundableAmount);
  if (compareMoney(refundableAmount, '0.00') <= 0) {
    throw new DomainHttpException(400, 'INVALID_AMOUNT', '应退金额必须大于 0.00，请核对结算金额');
  }
  return {
    refundMode: 'ORIGINAL_ACCOUNT',
    refundAmount: refundableAmount,
    transferDepositAmount: '0.00',
    transferRentAmount: '0.00',
    actualCollectAmount: '0.00',
    nextStatus: 'REFUNDED',
  };
}

/** RQ-011 §6.1 换房结清：押金与未住房租记 A 类转用，多退少补与实收拾 B 类。 */
export function buildExchangeTransferRefundPlan(input: {
  settlement: RefundSettlementAmounts;
  newContractReceivable: MoneyValue;
}): CheckoutRefundPlan {
  let transfer: ReturnType<typeof calculateExchangeTransfer>;
  try {
    transfer = calculateExchangeTransfer({
      transferDepositAmount: input.settlement.depositAmount,
      transferRentAmount: input.settlement.unearnedRentRefund,
      newContractReceivable: input.newContractReceivable,
      exchangeServiceFee: input.settlement.exchangeServiceFee,
      exchangeServiceFeeEnabled: false,
    });
  } catch (error) {
    throw mapExchangeTransferError(error);
  }
  return {
    refundMode: 'EXCHANGE_TRANSFER',
    refundAmount: transfer.excessRefundAmount,
    transferDepositAmount: transfer.transferDepositAmount,
    transferRentAmount: transfer.transferRentAmount,
    actualCollectAmount: transfer.categoryBActualCollect,
    nextStatus: 'CLOSED',
  };
}

/** RQ-011 §8 TBD-RQ011-07：原路退款必须在系统内登记原账户快照（脱敏文本）。 */
export function assertRefundAccountSnapshot(refundMode: CheckoutRefundMode, snapshot: string | undefined): void {
  if (refundMode !== 'ORIGINAL_ACCOUNT') return;
  if (snapshot === undefined || snapshot.trim().length === 0) {
    throw new DomainHttpException(400, 'VALIDATION_ERROR', '原路退款必须登记原账户快照');
  }
}