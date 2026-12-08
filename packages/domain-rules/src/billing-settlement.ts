/**
 * 时光序账单违约金加行减免、委托方应付结算与单位整租汇总纯领域规则（RQ-008 `#73`/`#75`/`#76`）。
 * 全程使用 `@sgx/domain-rules/money` Decimal(14,2)/(14,4)，禁止浮点；日期统一 YYYY-MM-DD（Asia/Shanghai）。
 */
import { diffDaysIso } from './clock';
import { parseIsoDateStrict } from './leasing-rules';
import { addMoney, compareMoney, isNegativeMoney, isZeroMoney, mulMoney, mulRate, subMoney, toDecimal, toMoneyStr, type DecimalInput } from './money';
import { DEFAULT_OVERDUE_DAILY_RATE, OVERDUE_TERMINABLE_AFTER_DAYS } from './overdue-fee';

export const DEFAULT_LANDLORD_RENT_UNIT_PRICE = '11.00';
export const DEFAULT_LANDLORD_PROPERTY_UNIT_PRICE = '1.10';
export const DEFAULT_CULTIVATION_MONTHS = 3;

export type BillingDomainErrorCode =
  | 'INVALID_OVERDUE_DAYS' | 'INVALID_DATE' | 'INVALID_AMOUNT' | 'REDUCTION_EXCEEDS_PRINCIPAL'
  | 'HANDOVER_AREA_NEGATIVE' | 'REDUCTION_EXCEEDS_PAYABLE' | 'INVALID_MONTHS_COUNT'
  | 'ENTERPRISE_NO_ROOMS' | 'BILLING_CYCLE_REQUIRED' | 'BILL_TOTAL_MISMATCH';

export class BillingDomainError extends Error {
  readonly code: BillingDomainErrorCode;
  constructor(code: BillingDomainErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'BillingDomainError';
    this.code = code;
  }
}

function assertValidIsoDate(iso: string, fieldName: string): void {
  if (!parseIsoDateStrict(iso)) throw new BillingDomainError('INVALID_DATE', `${fieldName} 必须为合法 YYYY-MM-DD 日期: ${iso}`);
}

export function calculateOverdueDays(dueDateIso: string, asOfDateIso: string): number {
  assertValidIsoDate(dueDateIso, 'dueDate');
  assertValidIsoDate(asOfDateIso, 'asOfDate');
  const diff = diffDaysIso(dueDateIso, asOfDateIso);
  return diff > 0 ? diff : 0;
}

export function isOverdueTerminable(overdueDays: number, thresholdDays: number = OVERDUE_TERMINABLE_AFTER_DAYS): boolean {
  if (!Number.isInteger(overdueDays) || overdueDays < 0) {
    throw new BillingDomainError('INVALID_OVERDUE_DAYS', `overdueDays 不能为负数或非整数: ${String(overdueDays)}`);
  }
  return overdueDays >= thresholdDays;
}

export function calculateOverdueFee(input: { monthlyRent: DecimalInput; overdueDays: number; dailyRate?: DecimalInput }): string {
  if (!Number.isInteger(input.overdueDays) || input.overdueDays < 0) {
    throw new BillingDomainError('INVALID_OVERDUE_DAYS', `overdueDays 不能为负数或非整数: ${String(input.overdueDays)}`);
  }
  if (isNegativeMoney(input.monthlyRent)) throw new BillingDomainError('INVALID_AMOUNT', 'monthlyRent 不能为负数');
  if (input.overdueDays === 0) return '0.00';
  const dailyRate = input.dailyRate ?? DEFAULT_OVERDUE_DAILY_RATE;
  if (isNegativeMoney(dailyRate)) throw new BillingDomainError('INVALID_AMOUNT', 'dailyRate 不能为负数');
  return mulMoney(mulRate(input.monthlyRent, dailyRate), String(input.overdueDays));
}

export type BillLineKind = 'RENT' | 'DEPOSIT' | 'LATE_FEE' | 'PARKING_FEE' | 'OTHER';
export interface BillLineItem { id: string; lineKind: BillLineKind; label: string; amount: string; accruedForDate?: string; }
export interface AccrueLateFeeInput {
  lines: readonly BillLineItem[]; monthlyRent: DecimalInput; dueDate: string; asOfDate: string;
  receivedAmount?: DecimalInput; waivedAmount?: DecimalInput; terminated?: boolean;
  terminatedAt?: string; dailyRate?: DecimalInput; lineId?: string;
}
export interface AccrueLateFeeResult {
  overdueDays: number; accruedAmount: string; addedLine: BillLineItem | null;
  lines: BillLineItem[]; receivableAmount: string; currentDebt: string; terminable: boolean;
}

const sumBillLines = (lines: readonly BillLineItem[]): string => lines.reduce((acc, line) => addMoney(acc, line.amount), '0.00');

export function accrueLateFeeLine(input: AccrueLateFeeInput): AccrueLateFeeResult {
  const received = toMoneyStr(input.receivedAmount ?? '0.00');
  const waived = toMoneyStr(input.waivedAmount ?? '0.00');
  const existingReceivable = sumBillLines(input.lines);
  const existingDebt = subMoney(subMoney(existingReceivable, received), waived);

  if (compareMoney(existingDebt, '0.00') <= 0 || input.terminated) {
    return {
      overdueDays: 0, accruedAmount: '0.00', addedLine: null, lines: [...input.lines],
      receivableAmount: existingReceivable, currentDebt: compareMoney(existingDebt, '0.00') < 0 ? '0.00' : existingDebt, terminable: false,
    };
  }

  const effectiveAsOf = input.terminatedAt && input.asOfDate > input.terminatedAt ? input.terminatedAt : input.asOfDate;
  const overdueDays = calculateOverdueDays(input.dueDate, effectiveAsOf);
  const feeAmount = calculateOverdueFee({ monthlyRent: input.monthlyRent, overdueDays, dailyRate: input.dailyRate });
  if (isZeroMoney(feeAmount)) {
    return {
      overdueDays, accruedAmount: '0.00', addedLine: null, lines: [...input.lines],
      receivableAmount: existingReceivable, currentDebt: existingDebt, terminable: isOverdueTerminable(overdueDays),
    };
  }

  const addedLine: BillLineItem = { id: input.lineId ?? `late-fee-${effectiveAsOf}`, lineKind: 'LATE_FEE', label: '逾期违约金', amount: feeAmount, accruedForDate: effectiveAsOf };
  const nextLines = [...input.lines, addedLine];
  const receivableAmount = sumBillLines(nextLines);
  return {
    overdueDays, accruedAmount: feeAmount, addedLine, lines: nextLines, receivableAmount,
    currentDebt: subMoney(subMoney(receivableAmount, received), waived), terminable: isOverdueTerminable(overdueDays),
  };
}

export function applyBillWaiver(input: { receivableAmount: DecimalInput; receivedAmount: DecimalInput; waivedAmount?: DecimalInput; waiveAmount: DecimalInput }): {
  waivedDelta: string; nextWaivedAmount: string; remainingDebt: string; settled: boolean;
} {
  const waivedSoFar = toMoneyStr(input.waivedAmount ?? '0.00');
  const currentDebt = subMoney(subMoney(input.receivableAmount, input.receivedAmount), waivedSoFar);
  if (compareMoney(input.waiveAmount, '0.00') <= 0) throw new BillingDomainError('INVALID_AMOUNT', '减免金额必须大于 0');
  if (compareMoney(input.waiveAmount, currentDebt) > 0) {
    throw new BillingDomainError('REDUCTION_EXCEEDS_PRINCIPAL', `减免金额 ${toMoneyStr(input.waiveAmount)} 超过当前欠款 ${currentDebt}`);
  }
  const waivedDelta = toMoneyStr(input.waiveAmount);
  const remainingDebt = subMoney(currentDebt, waivedDelta);
  return { waivedDelta, nextWaivedAmount: addMoney(waivedSoFar, waivedDelta), remainingDebt, settled: isZeroMoney(remainingDebt) };
}

export type LandlordPayablePhaseCode = 'CULTIVATION' | 'TWO_MONTH' | 'FOUR_MONTH' | 'MONTHLY';
export type LandlordPayableItemKind = 'RENT' | 'PROPERTY_FEE' | 'WELFARE_DEDUCTION';
export interface LandlordPayableItem { itemKind: LandlordPayableItemKind; monthsCount: number; amount: string; }
export interface LandlordPayableResult {
  phaseCode: LandlordPayablePhaseCode; effectiveFrom?: string; cumulativeAreaSqm: string;
  rentUnitPrice: string; propertyUnitPrice: string; monthlyRent: string; monthlyPropertyFee: string;
  monthlyTotal: string; grossPayable: string; welfareDeductionAmount: string; totalPayable: string; items: LandlordPayableItem[];
}

const PHASE_DEFAULT_MONTHS: Record<LandlordPayablePhaseCode, number> = { CULTIVATION: DEFAULT_CULTIVATION_MONTHS, TWO_MONTH: 2, FOUR_MONTH: 4, MONTHLY: 1 };

export function calculateLandlordPayable(input: {
  cumulativeAreaSqm: DecimalInput; phaseCode: LandlordPayablePhaseCode; monthsCount?: number;
  effectiveFrom?: string; rentUnitPrice?: DecimalInput; propertyUnitPrice?: DecimalInput; welfareDeductionAmount?: DecimalInput;
}): LandlordPayableResult {
  if (isNegativeMoney(input.cumulativeAreaSqm)) throw new BillingDomainError('HANDOVER_AREA_NEGATIVE', '累计移交建筑面积不能为负数');
  if (input.effectiveFrom !== undefined) assertValidIsoDate(input.effectiveFrom, 'effectiveFrom');
  const monthsCount = input.monthsCount ?? PHASE_DEFAULT_MONTHS[input.phaseCode];
  if (!Number.isInteger(monthsCount) || monthsCount < 0) throw new BillingDomainError('INVALID_MONTHS_COUNT', '结算月数必须为非负整数');

  const rentUnitPrice = toMoneyStr(input.rentUnitPrice ?? DEFAULT_LANDLORD_RENT_UNIT_PRICE);
  const propertyUnitPrice = toMoneyStr(input.propertyUnitPrice ?? DEFAULT_LANDLORD_PROPERTY_UNIT_PRICE);
  const deduction = toMoneyStr(input.welfareDeductionAmount ?? '0.00');
  if (isNegativeMoney(rentUnitPrice) || isNegativeMoney(propertyUnitPrice) || isNegativeMoney(deduction)) {
    throw new BillingDomainError('INVALID_AMOUNT', '单价与抵减金额不能为负数');
  }

  const area = toMoneyStr(input.cumulativeAreaSqm);
  const monthlyRent = mulMoney(area, rentUnitPrice);
  const monthlyPropertyFee = mulMoney(area, propertyUnitPrice);
  const monthlyTotal = addMoney(monthlyRent, monthlyPropertyFee);
  const isCultivation = input.phaseCode === 'CULTIVATION';
  const rentAmount = isCultivation ? '0.00' : mulMoney(monthlyRent, String(monthsCount));
  const propertyFeeAmount = isCultivation ? '0.00' : mulMoney(monthlyPropertyFee, String(monthsCount));
  const grossPayable = addMoney(rentAmount, propertyFeeAmount);
  if (compareMoney(deduction, grossPayable) > 0) {
    throw new BillingDomainError('REDUCTION_EXCEEDS_PAYABLE', `福利房抵减 ${deduction} 超过应付金额 ${grossPayable}`);
  }

  const items: LandlordPayableItem[] = [{ itemKind: 'RENT', monthsCount, amount: rentAmount }, { itemKind: 'PROPERTY_FEE', monthsCount, amount: propertyFeeAmount }];
  if (compareMoney(deduction, '0.00') > 0) items.push({ itemKind: 'WELFARE_DEDUCTION', monthsCount, amount: toMoneyStr(toDecimal(deduction).neg()) });
  return {
    phaseCode: input.phaseCode, effectiveFrom: input.effectiveFrom, cumulativeAreaSqm: area, rentUnitPrice, propertyUnitPrice,
    monthlyRent, monthlyPropertyFee, monthlyTotal, grossPayable, welfareDeductionAmount: deduction, totalPayable: subMoney(grossPayable, deduction), items,
  };
}

export interface EnterpriseBillRoomInput {
  roomId: string; contractId: string; tenantId: string; employeeNameMasked: string;
  rentAmount: DecimalInput; depositAmount?: DecimalInput; receivedAmount?: DecimalInput;
}
export interface EnterpriseBillItem {
  roomId: string; contractId: string; tenantId: string; employeeNameMasked: string;
  rentAmount: string; depositAmount: string; lineTotal: string; receivedAmount: string; outstandingAmount: string;
}
export interface EnterpriseConsolidatedBill {
  subjectName: string; billingCycle: string; totalRent: string; totalDeposit: string;
  totalAmount: string; totalReceived: string; totalOutstanding: string; items: EnterpriseBillItem[];
}

function summarizeEnterpriseItems(subjectName: string, billingCycle: string, items: EnterpriseBillItem[], expectedTotalAmount?: DecimalInput): EnterpriseConsolidatedBill {
  let totalRent = '0.00', totalDeposit = '0.00', totalReceived = '0.00', sumLineTotals = '0.00';
  for (const item of items) {
    totalRent = addMoney(totalRent, item.rentAmount);
    totalDeposit = addMoney(totalDeposit, item.depositAmount);
    totalReceived = addMoney(totalReceived, item.receivedAmount);
    sumLineTotals = addMoney(sumLineTotals, item.lineTotal);
  }
  const totalAmount = addMoney(totalRent, totalDeposit);
  if (compareMoney(totalAmount, sumLineTotals) !== 0) throw new BillingDomainError('BILL_TOTAL_MISMATCH', '汇总总额与明细之和不相等');
  if (expectedTotalAmount !== undefined && compareMoney(expectedTotalAmount, totalAmount) !== 0) {
    throw new BillingDomainError('BILL_TOTAL_MISMATCH', `期望汇总总额 ${toMoneyStr(expectedTotalAmount)} 与明细之和 ${totalAmount} 不一致`);
  }
  return { subjectName, billingCycle, totalRent, totalDeposit, totalAmount, totalReceived, totalOutstanding: subMoney(totalAmount, totalReceived), items };
}

export function consolidateEnterpriseBill(input: {
  subjectName: string; billingCycle: string; rooms: readonly EnterpriseBillRoomInput[]; expectedTotalAmount?: DecimalInput;
}): EnterpriseConsolidatedBill {
  if (!input.billingCycle || input.billingCycle.trim() === '') throw new BillingDomainError('BILLING_CYCLE_REQUIRED', '单位交租周期不能为空');
  if (input.rooms.length === 0) throw new BillingDomainError('ENTERPRISE_NO_ROOMS', '单位下至少需要 1 间房才能生成汇总账单');
  const items: EnterpriseBillItem[] = input.rooms.map((room) => {
    const rent = toMoneyStr(room.rentAmount), deposit = toMoneyStr(room.depositAmount ?? '0.00'), received = toMoneyStr(room.receivedAmount ?? '0.00');
    if (isNegativeMoney(rent) || isNegativeMoney(deposit) || isNegativeMoney(received)) throw new BillingDomainError('INVALID_AMOUNT', '房间租金、押金或已收金额不能为负数');
    const lineTotal = addMoney(rent, deposit);
    if (compareMoney(received, lineTotal) > 0) throw new BillingDomainError('INVALID_AMOUNT', '已收金额不能超过房间应收总额');
    return { roomId: room.roomId, contractId: room.contractId, tenantId: room.tenantId, employeeNameMasked: room.employeeNameMasked, rentAmount: rent, depositAmount: deposit, lineTotal, receivedAmount: received, outstandingAmount: subMoney(lineTotal, received) };
  });
  return summarizeEnterpriseItems(input.subjectName, input.billingCycle, items, input.expectedTotalAmount);
}

export function applyEmployeeCollection(bill: EnterpriseConsolidatedBill, input: { tenantId: string; amount: DecimalInput }): EnterpriseConsolidatedBill {
  if (compareMoney(input.amount, '0.00') <= 0) throw new BillingDomainError('INVALID_AMOUNT', '收款金额必须大于 0');
  const collectAmount = toMoneyStr(input.amount);
  let matched = false;
  const nextItems = bill.items.map((item) => {
    if (item.tenantId !== input.tenantId) return item;
    matched = true;
    if (compareMoney(collectAmount, item.outstandingAmount) > 0) throw new BillingDomainError('INVALID_AMOUNT', '职工收款金额不能超过该职工当前欠款');
    const nextReceived = addMoney(item.receivedAmount, collectAmount);
    return { ...item, receivedAmount: nextReceived, outstandingAmount: subMoney(item.lineTotal, nextReceived) };
  });
  if (!matched) throw new BillingDomainError('BILL_TOTAL_MISMATCH', `未找到职工 ${input.tenantId} 对应的账单明细`);
  return summarizeEnterpriseItems(bill.subjectName, bill.billingCycle, nextItems);
}
