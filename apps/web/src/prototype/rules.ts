/**
 * 原型业务规则与算例口径。
 *
 * 全部来自 `/Users/luofanghao/Documents/rental-sgx-docs/需求基线.md` §3、§4。
 * 金额一律是 Decimal 字符串，比率四位小数；这里不做任何浮点运算。
 */
import {
  addMoney,
  compareMoney,
  isZeroMoney,
  mulMoney,
  mulRate,
  subMoney,
} from '@sgx/domain-rules/money';
import { addDays, addMonths, diffDays, type DateStr } from './date';
import type {
  BillItem,
  CollectionLine,
  DeductionKind,
  EarnestApplied,
  Room,
  RoomStatus,
  Waiver,
} from './types';

/** 违约金每天按月租的 2% 计（需求基线 §0.1）。 */
export const OVERDUE_DAILY_RATE = '0.0200';
/** 逾期满 10 天可解约。 */
export const OVERDUE_TERMINABLE_AFTER_DAYS = 10;
/** 提前 15 天交租。 */
export const PAY_AHEAD_DAYS = 15;
/** 季付：每期 3 个月。 */
export const PERIOD_MONTHS = 3;
/** 租期 1 年 = 4 期。 */
export const PERIOD_COUNT = 4;
/** 押金 1000 元。 */
export const DEPOSIT_AMOUNT = '1000.00';
/** 定金 500 元。 */
export const EARNEST_MONEY = '500.00';
/** 清洁费 5 元/㎡。 */
export const CLEANING_FEE_PER_SQM = '5.00';
/** 押金验房完 7 天内退。 */
export const REFUND_DEADLINE_DAYS = 7;
/** 扣款后 5 日内补足。 */
export const TOP_UP_DEADLINE_DAYS = 5;
/** 退租需提前 30 天申请。 */
export const CHECKOUT_NOTICE_DAYS = 30;
/** 到期前 30 天续租提醒。 */
export const RENEW_REMINDER_DAYS = 30;
/** 电费余额低于 20 元提醒。 */
export const ELECTRICITY_LOW_BALANCE = '20.00';
/** 电费余额提醒三次。 */
export const ELECTRICITY_REMINDER_TIMES = 3;
/** 换房服务费默认不收，恒为 0.00（需求基线 §4.1 B-C3）。 */
export const EXCHANGE_SERVICE_FEE = '0.00';

export interface PeriodPlan {
  periodNo: number;
  start: DateStr;
  end: DateStr;
  dueDate: DateStr;
  amount: string;
}

/**
 * 账期引擎。
 *
 * - `start_n = 签约日 + 3 × (n - 1) 月`
 * - `end_n = start_n + 3 月 − 1 天`
 * - `应缴 = 月租 × 3`
 * - `到期交费日`：第 1 期为签约当天，其余为 `start_n − 15 天`
 */
export function buildPeriods(signDate: DateStr, monthlyRent: string, count = PERIOD_COUNT): PeriodPlan[] {
  const periods: PeriodPlan[] = [];
  for (let periodNo = 1; periodNo <= count; periodNo += 1) {
    const start = addMonths(signDate, PERIOD_MONTHS * (periodNo - 1));
    const end = addDays(addMonths(start, PERIOD_MONTHS), -1);
    const dueDate = periodNo === 1 ? signDate : addDays(start, -PAY_AHEAD_DAYS);
    periods.push({ periodNo, start, end, dueDate, amount: mulMoney(monthlyRent, String(PERIOD_MONTHS)) });
  }
  return periods;
}

/** 合同到期日 = 最后一期结束日。 */
export function contractEndDate(signDate: DateStr, count = PERIOD_COUNT): DateStr {
  const periods = buildPeriods(signDate, '0.00', count);
  return periods[periods.length - 1].end;
}

/** 续租提醒日 = 到期日 − 30 天。 */
export function renewReminderDate(endDate: DateStr): DateStr {
  return addDays(endDate, -RENEW_REMINDER_DAYS);
}

/** 月租 = 面积 × 单价。 */
export function rentForArea(area: string, unitPrice: string): string {
  return mulMoney(area, unitPrice);
}

/** 逾期天数：解约后定格在解约日，不再随今天增长。 */
export function overdueDays(
  dueDate: DateStr,
  today: DateStr,
  terminated = false,
  terminatedAt: DateStr | null = null,
): number {
  const reference = terminated && terminatedAt ? terminatedAt : today;
  const days = diffDays(dueDate, reference);
  return days > 0 ? days : 0;
}

/** 违约金 = 月租 × 日费率 × 逾期天数，逐日累加后按两位小数收敛。 */
export function lateFee(monthlyRent: string, days: number, rate = OVERDUE_DAILY_RATE): string {
  if (days <= 0) return '0.00';
  return mulMoney(mulRate(monthlyRent, rate), String(days));
}

/** 逾期是否已满可解约阈值。 */
export function canTerminate(days: number): boolean {
  return days >= OVERDUE_TERMINABLE_AFTER_DAYS;
}

export function sumAmounts(items: Array<{ amount: string }>): string {
  let total = '0.00';
  for (const item of items) total = addMoney(total, item.amount);
  return total;
}

/** 应收 = 全部明细行之和（违约金以新增明细行的形式落在账单上）。 */
export function billReceivable(items: BillItem[]): string {
  return sumAmounts(items);
}

export function billWaived(waivers: Waiver[]): string {
  return sumAmounts(waivers);
}

/** 欠款 = 应收 − 已收 − 已减免，不允许为负。 */
export function billDebt(receivable: string, received: string, waived: string): string {
  const debt = subMoney(subMoney(receivable, received), waived);
  return compareMoney(debt, '0.00') < 0 ? '0.00' : debt;
}

export type BillState = 'PAID' | 'PARTIAL' | 'UNPAID' | 'OVERDUE';

export function billState(params: {
  receivable: string;
  received: string;
  waived: string;
  overdueDays: number;
}): BillState {
  const debt = billDebt(params.receivable, params.received, params.waived);
  if (isZeroMoney(debt)) return 'PAID';
  if (params.overdueDays > 0) return 'OVERDUE';
  if (compareMoney(params.received, '0.00') > 0) return 'PARTIAL';
  return 'UNPAID';
}

/** 清洁费 = 面积 × 5 元/㎡，只在未保洁时收。 */
export function cleaningFee(area: string, notClean: boolean): string {
  return notClean ? mulMoney(area, CLEANING_FEE_PER_SQM) : '0.00';
}

/**
 * 签约当天收款明细。
 *
 * 算例：月租 1200 → 第一期房租 3600 + 押金 1000 − 定金 500 = 实收 4100。
 * 定金切「抵押金」时实收金额不变，只是科目不同。
 */
export function signingLines(
  monthlyRent: string,
  earnestApplied: EarnestApplied,
  deposit = DEPOSIT_AMOUNT,
  earnest = EARNEST_MONEY,
): CollectionLine[] {
  const firstPeriod = mulMoney(monthlyRent, String(PERIOD_MONTHS));
  const offsetLabel = earnestApplied === 'RENT' ? '定金抵扣（抵房租）' : '定金抵扣（抵押金）';
  return [
    { label: '第一期房租', amount: firstPeriod },
    { label: '押金（履约保证金）', amount: deposit },
    { label: offsetLabel, amount: `-${earnest}` },
  ];
}

export function signingCashAmount(
  monthlyRent: string,
  deposit = DEPOSIT_AMOUNT,
  earnest = EARNEST_MONEY,
): string {
  return addMoney(subMoney(mulMoney(monthlyRent, String(PERIOD_MONTHS)), earnest), deposit);
}

export interface SettlementInput {
  deposit: string;
  arrears: string;
  lateFee: string;
  damage: string;
  cleaning: string;
  electricityBalance: string;
}

export interface SettlementLine {
  kind: DeductionKind;
  label: string;
  amount: string;
}

export interface Settlement {
  lines: SettlementLine[];
  deductionTotal: string;
  electricityBalance: string;
  /** 应退金额；为负时归零并转成应补。 */
  refundable: string;
  /** 应补金额。 */
  topUp: string;
  refundDeadline: DateStr | null;
  topUpDeadline: DateStr | null;
}

/**
 * 退租结算。
 *
 * 应退 = 押金 − 欠费 − 逾期违约金 − 损坏赔付 − 清洁费 + 电费余额。
 * 算例：1000 − 0 − 0 − 200 − 375 + 85.50 = 510.50。
 */
export function settle(
  input: SettlementInput,
  inspectionDate: DateStr | null,
  confirmDate: DateStr | null,
): Settlement {
  const candidates: SettlementLine[] = [
    { kind: '欠费', label: '欠费', amount: input.arrears },
    { kind: '逾期违约金', label: '逾期违约金', amount: input.lateFee },
    { kind: '损坏赔付', label: '损坏赔付', amount: input.damage },
    { kind: '清洁费', label: '清洁费', amount: input.cleaning },
  ];
  const lines = candidates.filter((line) => compareMoney(line.amount, '0.00') > 0);
  const deductionTotal = sumAmounts(lines);
  const net = addMoney(subMoney(input.deposit, deductionTotal), input.electricityBalance);
  const negative = compareMoney(net, '0.00') < 0;
  return {
    lines,
    deductionTotal,
    electricityBalance: input.electricityBalance,
    refundable: negative ? '0.00' : net,
    topUp: negative ? subMoney('0.00', net) : '0.00',
    refundDeadline: inspectionDate ? addDays(inspectionDate, REFUND_DEADLINE_DAYS) : null,
    topUpDeadline: confirmDate ? addDays(confirmDate, TOP_UP_DEADLINE_DAYS) : null,
  };
}

/** 换房服务费恒为 0.00。 */
export function exchangeServiceFee(): string {
  return EXCHANGE_SERVICE_FEE;
}

export interface OccupancyStats {
  total: number;
  cleared: number;
  occupied: number;
  available: number;
  uncleared: number;
}

/** 出租率口径：已配完 = 可租 + 在租。 */
export function occupancyStats(rooms: Room[]): OccupancyStats {
  const count = (status: RoomStatus) => rooms.filter((room) => room.status === status).length;
  const occupied = count('OCCUPIED');
  const available = count('AVAILABLE');
  const uncleared = count('UNCLEARED');
  return {
    total: rooms.length,
    cleared: occupied + available,
    occupied,
    available,
    uncleared,
  };
}

/** 未配完的房间不能招租，返回可读原因。 */
export function roomBlockReason(room: Room): string | null {
  // 房态由「是否配完 + 是否定价」推导，所以不能拿 status 当第一判据：
  // 配完但未定价的房间 status 仍是未配完，这时要给「未定价」的原因而不是「还差 0 项」。
  const missing = room.furnishing.filter((item) => !item.configured).length;
  if (missing > 0 || !room.furnishingCompleted) {
    return `家具家电未配完（还差 ${missing} 项），不可招租`;
  }
  if (room.status === 'OCCUPIED') return '房间已在租，不可重复招租';
  if (!room.monthlyRent) return '房间未定价，不可招租';
  return null;
}
