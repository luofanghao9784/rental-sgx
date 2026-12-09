import { formatShanghaiDate } from '@sgx/domain-rules/clock';
import { addMoney, mulMoney, toMoneyStr } from '@sgx/domain-rules/money';
import { DomainHttpException } from '../common/http-envelope';

/**
 * RQ-008 §4.1 账期引擎（季付）：3 个月一期、每期提前 payAheadDays 天收租、末期止日=合同 endDate。
 * 全部按 Asia/Shanghai 自然日计算，日期以 YYYY-MM-DD 传递，与宿主时区无关；金额一律 Decimal(14,2) 字符串。
 * 说明：账期生成纯函数按 Issue #200「仅改 apps/api/**」落在 API 侧；如后续 Spec §9.1 要求下沉 domain-rules 另立 Issue。
 */
export const QUARTERLY_MONTHS = 3;
const DAY_MS = 86_400_000;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export type BillingPaymentMethod = 'QUARTERLY';

interface CivilDate { readonly year: number; readonly month: number; readonly day: number; }

export interface BillingPeriodPlan {
  readonly periodNo: number;
  readonly billKind: 'RENT';
  readonly billNo: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly dueDate: string;
  readonly monthsCharged: number;
  readonly receivableAmount: string;
}

export interface DepositBillPlan {
  readonly periodNo: 0;
  readonly billKind: 'DEPOSIT';
  readonly billNo: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly dueDate: string;
  readonly monthsCharged: number;
  readonly receivableAmount: string;
}

export interface QuarterlyBillingSchedule {
  readonly periods: readonly BillingPeriodPlan[];
  readonly depositBill: DepositBillPlan;
  readonly totalReceivable: string;
}

export interface QuarterlyBillingInput {
  readonly contractNo: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly monthlyRent: string;
  readonly depositAmount: string;
  readonly payAheadDays: number;
  readonly paymentMethod: string;
  readonly roundPartialMonthUp: boolean;
}

function invalidDates(): never {
  throw new DomainHttpException(400, 'VALIDATION_ERROR', '合同起止日期不合法，必须为 YYYY-MM-DD 且起始日不晚于到期日');
}

function parseCivilDate(iso: string): CivilDate {
  const matched = ISO_DATE_PATTERN.exec(iso);
  if (!matched) invalidDates();
  const year = Number(matched[1]);
  const month = Number(matched[2]);
  const day = Number(matched[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) invalidDates();
  return { year, month, day };
}

function toDayNumber(iso: string): number {
  const civil = parseCivilDate(iso);
  return Math.floor(Date.UTC(civil.year, civil.month - 1, civil.day) / DAY_MS);
}

function fromDayNumber(dayNumber: number): string {
  return new Date(dayNumber * DAY_MS).toISOString().slice(0, 10);
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function addMonthsIso(iso: string, months: number): string {
  const civil = parseCivilDate(iso);
  const total = civil.year * 12 + (civil.month - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const day = Math.min(civil.day, daysInMonth(year, month));
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function addDaysIso(iso: string, days: number): string {
  return fromDayNumber(toDayNumber(iso) + days);
}

/** 不足一月按一月计费（roundPartialMonthUp=true 时的口径）；返回覆盖的整月数。 */
function monthsCovered(periodStart: string, periodEnd: string, roundPartialMonthUp: boolean): number {
  let months = 0;
  while (addDaysIso(addMonthsIso(periodStart, months + 1), -1) <= periodEnd) months += 1;
  if (!roundPartialMonthUp) return Math.max(months, 1);
  const exactEnd = addDaysIso(addMonthsIso(periodStart, months), -1);
  return months + (periodEnd > exactEnd ? 1 : 0);
}

function parsePositiveMoney(value: string, fieldName: string): string {
  let normalized: string;
  try {
    normalized = toMoneyStr(value);
  } catch {
    throw new DomainHttpException(400, 'INVALID_AMOUNT', `${fieldName}不合法，必须为 Decimal(14,2) 非负金额`);
  }
  if (normalized.startsWith('-')) throw new DomainHttpException(400, 'INVALID_AMOUNT', `${fieldName}不合法，必须为 Decimal(14,2) 非负金额`);
  return normalized;
}

function earlier(isoA: string, isoB: string): string {
  return isoA <= isoB ? isoA : isoB;
}

function later(isoA: string, isoB: string): string {
  return isoA >= isoB ? isoA : isoB;
}

/** 生成季付账期（不含押金单）；非季付返回 400 PAYMENT_METHOD_UNSUPPORTED（RQ-008 §4.1）。 */
export function generateQuarterlyBillingPeriods(input: QuarterlyBillingInput): BillingPeriodPlan[] {
  if (input.paymentMethod !== 'QUARTERLY') {
    throw new DomainHttpException(400, 'PAYMENT_METHOD_UNSUPPORTED', '当前仅支持季付账期生成');
  }
  if (!Number.isInteger(input.payAheadDays) || input.payAheadDays < 0) {
    throw new DomainHttpException(400, 'VALIDATION_ERROR', '提前收租天数必须为非负整数');
  }
  const start = input.startDate;
  const end = input.endDate;
  if (toDayNumber(start) > toDayNumber(end)) invalidDates();
  const monthlyRent = parsePositiveMoney(input.monthlyRent, '月租金额');
  const periods: BillingPeriodPlan[] = [];
  let periodStart = start;
  while (toDayNumber(periodStart) <= toDayNumber(end)) {
    const fullEnd = addDaysIso(addMonthsIso(periodStart, QUARTERLY_MONTHS), -1);
    const periodEnd = earlier(fullEnd, end);
    const monthsCharged = periodEnd === fullEnd ? QUARTERLY_MONTHS : monthsCovered(periodStart, periodEnd, input.roundPartialMonthUp);
    const periodNo = periods.length + 1;
    const payAheadDate = addDaysIso(periodStart, -input.payAheadDays);
    periods.push({
      periodNo,
      billKind: 'RENT',
      billNo: `${input.contractNo}-R${String(periodNo).padStart(2, '0')}`,
      periodStart,
      periodEnd,
      dueDate: periodNo === 1 ? later(periodStart, payAheadDate) : payAheadDate,
      monthsCharged,
      receivableAmount: mulMoney(monthlyRent, String(monthsCharged)),
    });
    periodStart = addDaysIso(periodEnd, 1);
  }
  return periods;
}

/** 生成完整出账计划：季付各期 + 押金单（periodNo=0，应收日=合同起始日）。 */
export function buildQuarterlyBillingSchedule(input: QuarterlyBillingInput): QuarterlyBillingSchedule {
  const periods = generateQuarterlyBillingPeriods(input);
  const depositAmount = parsePositiveMoney(input.depositAmount, '押金金额');
  const depositBill: DepositBillPlan = {
    periodNo: 0,
    billKind: 'DEPOSIT',
    billNo: `${input.contractNo}-D0`,
    periodStart: input.startDate,
    periodEnd: input.startDate,
    dueDate: input.startDate,
    monthsCharged: 0,
    receivableAmount: depositAmount,
  };
  const total = periods.reduce((sum, period) => addMoney(sum, period.receivableAmount), depositAmount);
  return { periods, depositBill, totalReceivable: total };
}

/** 合同 Date 字段按 Asia/Shanghai 自然日转 YYYY-MM-DD；跨零点不漂移。 */
export function toShanghaiIsoDate(date: Date): string {
  return formatShanghaiDate(date);
}
