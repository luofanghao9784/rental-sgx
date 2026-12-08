/**
 * RQ-011 退租结算纯领域规则（#203 / §4.1、§7 AC-2）：
 * 四类扣款（欠租/滞纳金、5.00 元/㎡ 清洁费、损坏赔付、换房服务费恒 0.00）、电费余额联动、
 * 扣款超押金应补 +5 天截止、验房完 +7 天退款截止、换房余额转用 A/B 类分记、双规则独立纯函数。
 */
import { createFixedClock, DEFAULT_BUSINESS_DATE, type ClockPort } from './clock';
import { addDaysIso, addMonthsClampedUtc, DEFAULT_DEPOSIT_AMOUNT, parseIsoDateStrict } from './leasing-rules';
import {
  addMoney, assertNonNegativeMoney, compareMoney, isNegativeMoney, mulMoney, subMoney, toDecimal, toMoneyStr,
  type DecimalInput,
} from './money';

export const DEFAULT_CLEANING_UNIT_PRICE = '5.00';
export const DEFAULT_EXCHANGE_SERVICE_FEE = '0.00';
export const DEFAULT_REFUND_DEADLINE_DAYS = 7;
export const DEFAULT_REPLENISH_DEADLINE_DAYS = 5;

export type CheckoutType = 'NORMAL' | 'EARLY_TENANT' | 'EARLY_HOUSE_ISSUE' | 'EXCHANGE';
export type CheckoutSettlementErrorCode =
  | 'EXCHANGE_FEE_MUST_BE_ZERO' | 'INVALID_AMOUNT' | 'INVALID_DATE' | 'INVALID_DAYS' | 'RULE_USAGE_MISMATCH';

export class CheckoutSettlementError extends Error {
  readonly code: CheckoutSettlementErrorCode;
  constructor(code: CheckoutSettlementErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'CheckoutSettlementError';
    this.code = code;
  }
}

function assertValidIsoDate(iso: string, fieldName: string): void {
  if (!parseIsoDateStrict(iso)) {
    throw new CheckoutSettlementError('INVALID_DATE', `${fieldName} 必须为合法 YYYY-MM-DD 日期: ${iso}`);
  }
}

function requireNonNegativeMoney(value: DecimalInput, fieldName: string): string {
  try {
    return toMoneyStr(assertNonNegativeMoney(value, fieldName));
  } catch (err) {
    throw new CheckoutSettlementError('INVALID_AMOUNT', err instanceof Error ? err.message : `${fieldName} 非法`);
  }
}

export function calculateCleaningFee(roomAreaSqm: DecimalInput, unitPrice: DecimalInput = DEFAULT_CLEANING_UNIT_PRICE): string {
  try {
    return mulMoney(assertNonNegativeMoney(roomAreaSqm, 'roomAreaSqm'), assertNonNegativeMoney(unitPrice, 'unitPrice'));
  } catch (err) {
    throw new CheckoutSettlementError('INVALID_AMOUNT', err instanceof Error ? err.message : '清洁费参数非法');
  }
}

export interface DamageItemInput { itemName: string; damageAmount: DecimalInput }
export interface CheckoutSettlementInput {
  checkoutType: CheckoutType; depositAmount?: DecimalInput; roomAreaSqm: DecimalInput;
  cleaningUnitPrice?: DecimalInput; unpaidRentFee?: DecimalInput; overdueFee?: DecimalInput;
  damageFee?: DecimalInput; damageItems?: readonly DamageItemInput[]; electricBalance?: DecimalInput;
  unearnedRentRefund?: DecimalInput; exchangeServiceFee?: DecimalInput; exchangeServiceFeeEnabled?: boolean;
  inspectedDate: string; settledConfirmDate?: string; clock?: ClockPort;
}
export interface CheckoutSettlementResult {
  checkoutType: CheckoutType; depositAmount: string; unpaidRentFee: string; overdueFee: string;
  cleaningFee: string; damageFee: string; exchangeServiceFee: string; deductionTotal: string;
  electricRefundAmount: string; electricReceivableAmount: string; unearnedRentRefund: string;
  depositForfeited: boolean; refundableAmount: string; supplementAmount: string;
  refundDeadline: string; replenishDeadline: string | null; amountPendingConfirm: boolean;
}

export function calculateCheckoutSettlement(input: CheckoutSettlementInput): CheckoutSettlementResult {
  assertValidIsoDate(input.inspectedDate, 'inspectedDate');
  const confirmDate = input.settledConfirmDate ?? (input.clock ?? createFixedClock(DEFAULT_BUSINESS_DATE)).todayIso();
  assertValidIsoDate(confirmDate, 'settledConfirmDate');

  const feeInput = requireNonNegativeMoney(input.exchangeServiceFee ?? DEFAULT_EXCHANGE_SERVICE_FEE, 'exchangeServiceFee');
  if (!input.exchangeServiceFeeEnabled && compareMoney(feeInput, '0.00') > 0) {
    throw new CheckoutSettlementError('EXCHANGE_FEE_MUST_BE_ZERO', '换房服务费开关未开启，服务费必须为 0.00');
  }

  const depositAmount = requireNonNegativeMoney(input.depositAmount ?? DEFAULT_DEPOSIT_AMOUNT, 'depositAmount');
  const unpaidRentFee = requireNonNegativeMoney(input.unpaidRentFee ?? '0.00', 'unpaidRentFee');
  const overdueFee = requireNonNegativeMoney(input.overdueFee ?? '0.00', 'overdueFee');
  const cleaningFee = calculateCleaningFee(input.roomAreaSqm, input.cleaningUnitPrice ?? DEFAULT_CLEANING_UNIT_PRICE);
  const damageFee = input.damageItems
    ? input.damageItems.reduce((acc, item) => addMoney(acc, requireNonNegativeMoney(item.damageAmount, 'damageAmount')), '0.00')
    : requireNonNegativeMoney(input.damageFee ?? '0.00', 'damageFee');

  const deductionTotal = addMoney(addMoney(unpaidRentFee, overdueFee), addMoney(cleaningFee, damageFee));
  const electricRaw = toMoneyStr(input.electricBalance ?? '0.00');
  const electricNegative = isNegativeMoney(electricRaw);
  const electricRefundAmount = electricNegative ? '0.00' : electricRaw;
  const electricReceivableAmount = electricNegative ? toMoneyStr(toDecimal(electricRaw).abs()) : '0.00';
  const depositForfeited = input.checkoutType === 'EARLY_TENANT';
  const unearnedRentRefund = depositForfeited ? '0.00' : requireNonNegativeMoney(input.unearnedRentRefund ?? '0.00', 'unearnedRentRefund');

  let refundableAmount: string;
  let supplementAmount = '0.00';
  let replenishDeadline: string | null = null;
  if (depositForfeited) {
    refundableAmount = electricRefundAmount;
  } else if (compareMoney(deductionTotal, depositAmount) > 0) {
    supplementAmount = subMoney(deductionTotal, depositAmount);
    refundableAmount = addMoney(electricRefundAmount, unearnedRentRefund);
    replenishDeadline = addDaysIso(confirmDate, DEFAULT_REPLENISH_DEADLINE_DAYS);
  } else {
    refundableAmount = addMoney(addMoney(subMoney(depositAmount, deductionTotal), electricRefundAmount), unearnedRentRefund);
  }

  return {
    checkoutType: input.checkoutType,
    depositAmount, unpaidRentFee, overdueFee, cleaningFee, damageFee,
    exchangeServiceFee: feeInput, deductionTotal, electricRefundAmount, electricReceivableAmount,
    unearnedRentRefund, depositForfeited, refundableAmount, supplementAmount,
    refundDeadline: addDaysIso(input.inspectedDate, DEFAULT_REFUND_DEADLINE_DAYS),
    replenishDeadline, amountPendingConfirm: electricNegative,
  };
}

export interface ExchangeTransferInput {
  transferDepositAmount: DecimalInput;
  transferRentAmount: DecimalInput;
  newContractReceivable: DecimalInput;
  exchangeServiceFee?: DecimalInput;
  exchangeServiceFeeEnabled?: boolean;
}

export interface ExchangeTransferResult {
  transferDepositAmount: string; transferRentAmount: string; exchangeServiceFee: string;
  categoryATransferTotal: string; categoryBActualCollect: string;
  excessRefundAmount: string; shortfallCollectAmount: string;
}

export function calculateExchangeTransfer(input: ExchangeTransferInput): ExchangeTransferResult {
  const fee = requireNonNegativeMoney(input.exchangeServiceFee ?? DEFAULT_EXCHANGE_SERVICE_FEE, 'exchangeServiceFee');
  if (!input.exchangeServiceFeeEnabled && compareMoney(fee, '0.00') > 0) {
    throw new CheckoutSettlementError('EXCHANGE_FEE_MUST_BE_ZERO', '换房服务费开关未开启，服务费必须为 0.00');
  }
  const transferDepositAmount = requireNonNegativeMoney(input.transferDepositAmount, 'transferDepositAmount');
  const transferRentAmount = requireNonNegativeMoney(input.transferRentAmount, 'transferRentAmount');
  const newContractReceivable = requireNonNegativeMoney(input.newContractReceivable, 'newContractReceivable');
  const categoryATransferTotal = addMoney(transferDepositAmount, transferRentAmount);
  const diff = compareMoney(categoryATransferTotal, newContractReceivable);
  const excessRefundAmount = diff > 0 ? subMoney(categoryATransferTotal, newContractReceivable) : '0.00';
  const shortfallCollectAmount = diff < 0 ? subMoney(newContractReceivable, categoryATransferTotal) : '0.00';
  return {
    transferDepositAmount, transferRentAmount, exchangeServiceFee: fee,
    categoryATransferTotal, categoryBActualCollect: shortfallCollectAmount,
    excessRefundAmount, shortfallCollectAmount,
  };
}

/** 规则 A「不满一月按一月算」—— 仅用于账期计费，严禁用于退租退款。 */
export function calculateBillingFullMonthRule(input: {
  usage: 'BILLING_ONLY'; monthlyRent: DecimalInput; periodStartDate: string; periodEndDate: string;
}): { usage: 'BILLING_ONLY'; chargedMonths: number; billedAmount: string } {
  if (input.usage !== 'BILLING_ONLY') throw new CheckoutSettlementError('RULE_USAGE_MISMATCH', '不满一月按一月算仅可用于账期计费');
  assertValidIsoDate(input.periodStartDate, 'periodStartDate');
  assertValidIsoDate(input.periodEndDate, 'periodEndDate');
  const start = parseIsoDateStrict(input.periodStartDate)!.date;
  const end = parseIsoDateStrict(input.periodEndDate)!.date;
  if (end < start) throw new CheckoutSettlementError('INVALID_DATE', 'periodEndDate 不能早于 periodStartDate');

  const monthlyRent = requireNonNegativeMoney(input.monthlyRent, 'monthlyRent');
  let wholeMonths = 0;
  let cursor = start;
  while (wholeMonths < 1200) {
    const next = addMonthsClampedUtc(start, wholeMonths + 1);
    if (new Date(next.getTime() - 86_400_000) <= end) {
      wholeMonths += 1;
      cursor = next;
    } else break;
  }
  const chargedMonths = wholeMonths + (cursor <= end ? 1 : 0);
  return { usage: 'BILLING_ONLY', chargedMonths, billedAmount: mulMoney(monthlyRent, String(chargedMonths)) };
}

/** 规则 B「房间问题提前退租按天退」—— 仅用于退款（Q-08 金额待确认，仅断言按天口径）。 */
export function calculateHouseIssueDailyRefund(input: {
  usage: 'REFUND_ONLY'; paidRentAmount: DecimalInput; totalPeriodDays: number; stayedDays: number;
}): { usage: 'REFUND_ONLY'; refundBasis: 'DAILY'; amountPendingConfirm: true; refundableRentAmount: string } {
  if (input.usage !== 'REFUND_ONLY') throw new CheckoutSettlementError('RULE_USAGE_MISMATCH', '按天退仅可用于房屋问题提前退租退款');
  if (!Number.isInteger(input.totalPeriodDays) || input.totalPeriodDays <= 0) {
    throw new CheckoutSettlementError('INVALID_DAYS', 'totalPeriodDays 必须为正整数');
  }
  if (!Number.isInteger(input.stayedDays) || input.stayedDays < 0 || input.stayedDays > input.totalPeriodDays) {
    throw new CheckoutSettlementError('INVALID_DAYS', 'stayedDays 必须介于 0 与 totalPeriodDays 之间');
  }
  const paid = requireNonNegativeMoney(input.paidRentAmount, 'paidRentAmount');
  const refundableRentAmount = toMoneyStr(toDecimal(paid).mul(input.totalPeriodDays - input.stayedDays).div(input.totalPeriodDays));
  return { usage: 'REFUND_ONLY', refundBasis: 'DAILY', amountPendingConfirm: true, refundableRentAmount };
}
