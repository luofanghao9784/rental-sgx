/**
 * 时光序租赁账期引擎。
 *
 * 移植自参考仓库 `packages/domain-rules/src/leasing-rules.ts` 的账期切分与应收日算法
 * （原 `splitBillingPeriodsQft` / `computeStageDueDateQft`），保留链式推进与日期夹取逻辑，
 * 去掉全房通专属语义（Qft 命名、房东应付四级拆分、递增租金表、赠送天数、代金券等）。
 *
 * 时光序口径（RQ-006 / RQ-008）：
 * - 账期从签约日往后排，每 3 个月一期；
 * - 第 k+1 期起日 = 第 k 期止日 + 1 天；每期止日 = addMonthsClamped(本期起日, 步长月数) - 1 天；
 *   末期止日 = 合同止日；
 * - 第 1 期应收日 = 账期起日（签约当天收第一期），第 2 期起 = 账期起日 - 提前天数（默认 15 天）；
 * - 押金（履约保证金）固定 1000 元，单列一张押金单；
 * - 定金 500 元，签约时可抵房租或抵押金，默认抵房租；
 * - 不满一月按一月算（合同数值，可调整）。
 *
 * 客户口径样例（必须能复算）：
 * 3/10 签约当天入住，月租 1200 → 签约当天收第一期 3600（3/10–6/9）+ 押金 1000，
 * 500 定金抵房租，当天实收 4100；第二期管 6/10–9/9，5/26 前交。
 */
import Decimal from 'decimal.js';
import { toDecimal, toMoneyStr, type DecimalInput } from './money';

const DAY_MS = 86_400_000;

/** 时光序默认提前交租天数（RQ-008：每期提前 15 天交）。 */
export const DEFAULT_ADVANCE_DAYS = 15;

/** 时光序默认交租周期：每 3 个月一期（RQ-008）。 */
export const DEFAULT_CYCLE_MONTHS = 3;

/** 履约保证金固定金额（RQ-006 合同数值，可调整）。 */
export const DEFAULT_DEPOSIT_AMOUNT = '1000.00';

/** 留房定金金额（RQ-004）。 */
export const DEFAULT_EARNEST_AMOUNT = '500.00';

export interface ParsedIsoDate {
  year: number;
  month: number;
  day: number;
  date: Date;
}

/** 严格解析 `YYYY-MM-DD`；不存在的日期（如 2026-02-30）返回 null。 */
export function parseIsoDateStrict(iso: string): ParsedIsoDate | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day, date };
}

export function formatUtcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDaysIso(iso: string, days: number): string {
  const parsed = parseIsoDateStrict(iso);
  if (!parsed) throw new Error(`Invalid ISO date: ${iso}`);
  return formatUtcDate(new Date(parsed.date.getTime() + days * DAY_MS));
}

/** 加月并夹取到目标月最后一天：1/31 + 1 月 = 2/28（闰年 2/29）。 */
export function addMonthsClampedUtc(date: Date, months: number): Date {
  const desiredDay = date.getUTCDate();
  const firstOfMonth = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  const lastDayOfMonth = new Date(
    Date.UTC(firstOfMonth.getUTCFullYear(), firstOfMonth.getUTCMonth() + 1, 0),
  ).getUTCDate();
  return new Date(
    Date.UTC(
      firstOfMonth.getUTCFullYear(),
      firstOfMonth.getUTCMonth(),
      Math.min(desiredDay, lastDayOfMonth),
    ),
  );
}

/** 两个日期之间的整天数，含首尾。 */
export function inclusiveDays(start: Date, end: Date): number {
  return Math.round((end.getTime() - start.getTime()) / DAY_MS) + 1;
}

/**
 * 区间折算月数：先数整月（按起日锚定夹取），余下天数按 30 天折算。
 * 3/10–6/9 这类整季度区间得到 3；跨月被夹的区间同样按链式结果折算。
 */
export function computeMonthsEquivalent(start: Date, end: Date): Decimal {
  if (end < start) return new Decimal(0);
  let wholeMonths = 0;
  let cursor = start;
  while (wholeMonths < 1200) {
    const next = addMonthsClampedUtc(start, wholeMonths + 1);
    const periodEnd = new Date(next.getTime() - DAY_MS);
    if (periodEnd <= end) {
      wholeMonths += 1;
      cursor = next;
    } else {
      break;
    }
  }
  const remDays = cursor <= end ? inclusiveDays(cursor, end) : 0;
  return new Decimal(wholeMonths).plus(new Decimal(remDays).div(30));
}

export interface BillingPeriod {
  startDate: string;
  endDate: string;
  days: number;
  monthsEquivalent: Decimal;
}

/**
 * 账期切分（链式推进）。
 *
 * - `cycleMonths === 0`：整份合同一期。
 * - 否则：第 k+1 期起日 = 第 k 期止日 + 1 天；每期止日 = addMonthsClamped(本期起日, cycleMonths) - 1 天；
 *   末期止日 = 合同止日。
 *
 * `requireFullTerm` 为真时，账期必须覆盖到合同止日，否则抛错。
 */
export function splitBillingPeriods(
  startIso: string,
  endIso: string,
  cycleMonths: number = DEFAULT_CYCLE_MONTHS,
  requireFullTerm = false,
): BillingPeriod[] {
  const start = parseIsoDateStrict(startIso);
  const end = parseIsoDateStrict(endIso);
  if (!start || !end || end.date < start.date) {
    throw new Error('合同止日必须不早于起日');
  }

  if (cycleMonths === 0) {
    return [
      {
        startDate: startIso,
        endDate: endIso,
        days: inclusiveDays(start.date, end.date),
        monthsEquivalent: computeMonthsEquivalent(start.date, end.date),
      },
    ];
  }

  const stepMonths = cycleMonths > 0 ? cycleMonths : 1;
  const periods: BillingPeriod[] = [];
  let cursor = start.date;
  let guard = 0;

  while (cursor <= end.date && guard < 2400) {
    const candidateEnd = new Date(addMonthsClampedUtc(cursor, stepMonths).getTime() - DAY_MS);
    const periodEnd = candidateEnd >= end.date ? end.date : candidateEnd;
    if (periodEnd < cursor) throw new Error('账期止日早于起日');

    periods.push({
      startDate: formatUtcDate(cursor),
      endDate: formatUtcDate(periodEnd),
      days: inclusiveDays(cursor, periodEnd),
      monthsEquivalent: computeMonthsEquivalent(cursor, periodEnd),
    });

    if (periodEnd.getTime() === end.date.getTime()) break;
    cursor = new Date(periodEnd.getTime() + DAY_MS);
    guard += 1;
  }

  if (requireFullTerm) assertPeriodsReachEnd(periods, endIso);
  return periods;
}

/** 账期必须覆盖到合同止日，否则后续出账会漏段。 */
export function assertPeriodsReachEnd(periods: Array<{ endDate: string }>, contractEnd: string): void {
  const lastEnd = periods.at(-1)?.endDate;
  if (lastEnd && lastEnd < contractEnd) {
    throw new Error(`账期未覆盖 ${addDaysIso(lastEnd, 1)} 至 ${contractEnd}`);
  }
}

/**
 * 应收日。
 *
 * - 第 1 期：直接取账期起日（签约当天收第一期，不提前）。
 * - 第 2 期起：账期起日 - 提前天数。
 */
export function computeStageDueDate(
  stageIndex: number,
  stageStartIso: string,
  advanceDays: number = DEFAULT_ADVANCE_DAYS,
): string {
  if (!parseIsoDateStrict(stageStartIso)) throw new Error(`Invalid stageStartIso: ${stageStartIso}`);
  if (stageIndex === 1) return stageStartIso;
  return addDaysIso(stageStartIso, -Math.max(0, Math.floor(advanceDays)));
}

/** 定金抵扣方向：抵房租（默认）或抵押金。 */
export type EarnestTarget = 'RENT' | 'DEPOSIT';

export interface TenantReceivableInput {
  /** 签约日，同时是账期起点（RQ-008：账期从签约日往后排）。 */
  leaseStartDate: string;
  leaseEndDate: string;
  /** 月租（元）。按面积计价时由调用方先乘出月租。 */
  monthlyRent: DecimalInput;
  /** 交租周期月数；0 表示整份合同一期。 */
  cycleMonths?: number;
  /** 每期提前交租天数。 */
  advanceDays?: number;
  /** 履约保证金金额。 */
  depositAmount?: DecimalInput;
  /** 已收定金金额。 */
  earnestAmount?: DecimalInput;
  /** 定金抵扣方向，默认抵房租。 */
  earnestTarget?: EarnestTarget;
  /** 不满一月按一月算（RQ-006 合同数值，可调整）。 */
  roundPartialMonthUp?: boolean;
}

export interface TenantReceivableStage {
  /** 第几期，从 1 开始。 */
  stageIndex: number;
  startDate: string;
  endDate: string;
  days: number;
  /** 折算月数。 */
  monthsEquivalent: string;
  dueDate: string;
  /** 本期房租（未扣定金）。 */
  grossRent: string;
  /** 本期抵扣的定金。 */
  earnestDeduction: string;
  /** 本期应收净额（房租 - 定金抵扣）。 */
  netReceivable: string;
}

export interface TenantDepositBill {
  name: '缴纳押金';
  startDate: string;
  endDate: string;
  dueDate: string;
  amount: string;
  /** 定金抵扣掉的押金金额。 */
  earnestDeduction: string;
  /** 押金单应收净额。 */
  netReceivable: string;
}

export interface TenantReceivableResult {
  stages: TenantReceivableStage[];
  depositBill: TenantDepositBill | null;
  totalRent: string;
  totalDeposit: string;
  totalEarnestApplied: string;
  /** 各期净额 + 押金单净额。 */
  totalReceivable: string;
  /** 签约当天实收（= 第 1 期净额 + 押金单净额）。 */
  firstDueTotal: string;
}

/**
 * 租客应收预览。
 *
 * 押金单列一张「缴纳押金」，账期覆盖整个合同，应收日 = 合同起日；押金为 0 时不生成。
 * 定金只作用于一个方向：`earnestTarget === 'RENT'` 时抵第 1 期房租（默认），
 * `'DEPOSIT'` 时抵押金单。
 */
export function previewTenantReceivable(input: TenantReceivableInput): TenantReceivableResult {
  const startParsed = parseIsoDateStrict(input.leaseStartDate);
  const endParsed = parseIsoDateStrict(input.leaseEndDate);
  if (!startParsed || !endParsed || endParsed.date < startParsed.date) {
    throw new Error('leaseEndDate must be >= leaseStartDate');
  }

  const cycleMonths = input.cycleMonths ?? DEFAULT_CYCLE_MONTHS;
  const advanceDays = input.advanceDays ?? DEFAULT_ADVANCE_DAYS;
  const roundPartialMonthUp = input.roundPartialMonthUp ?? true;
  const earnestTarget = input.earnestTarget ?? 'RENT';

  const monthlyRent = toDecimal(input.monthlyRent);
  if (monthlyRent.isNegative()) throw new Error('monthlyRent must be non-negative');

  const deposit = toDecimal(input.depositAmount ?? '0.00');
  if (deposit.isNegative()) throw new Error('depositAmount must be non-negative');

  const maxEarnest = toDecimal(input.earnestAmount ?? '0.00');
  if (maxEarnest.isNegative()) throw new Error('earnestAmount must be non-negative');

  const periods = splitBillingPeriods(input.leaseStartDate, input.leaseEndDate, cycleMonths);

  let earnestLeft = maxEarnest;
  let totalRent = new Decimal(0);
  let totalEarnestApplied = new Decimal(0);

  const stages: TenantReceivableStage[] = periods.map((period, index) => {
    let months = period.monthsEquivalent;
    if (roundPartialMonthUp && months.lt(1)) months = new Decimal(1);
    const gross = monthlyRent.mul(months);
    const earnest =
      earnestTarget === 'RENT' && index === 0 ? Decimal.min(gross, earnestLeft) : new Decimal(0);
    if (earnestTarget === 'RENT' && index === 0) earnestLeft = earnestLeft.minus(earnest);

    totalRent = totalRent.plus(gross);
    totalEarnestApplied = totalEarnestApplied.plus(earnest);

    return {
      stageIndex: index + 1,
      startDate: period.startDate,
      endDate: period.endDate,
      days: period.days,
      monthsEquivalent: months.toFixed(4),
      dueDate: computeStageDueDate(index + 1, period.startDate, advanceDays),
      grossRent: toMoneyStr(gross),
      earnestDeduction: toMoneyStr(earnest),
      netReceivable: toMoneyStr(gross.minus(earnest)),
    };
  });

  const depositEarnest =
    earnestTarget === 'DEPOSIT' ? Decimal.min(deposit, earnestLeft) : new Decimal(0);
  totalEarnestApplied = totalEarnestApplied.plus(depositEarnest);

  const depositBill: TenantDepositBill | null = deposit.gt(0)
    ? {
        name: '缴纳押金',
        startDate: input.leaseStartDate,
        endDate: input.leaseEndDate,
        dueDate: input.leaseStartDate,
        amount: toMoneyStr(deposit),
        earnestDeduction: toMoneyStr(depositEarnest),
        netReceivable: toMoneyStr(deposit.minus(depositEarnest)),
      }
    : null;

  const stageNetSum = stages.reduce((sum, stage) => sum.plus(toDecimal(stage.netReceivable)), new Decimal(0));
  const depositNet = depositBill ? toDecimal(depositBill.netReceivable) : new Decimal(0);
  const totalReceivable = stageNetSum.plus(depositNet);
  const firstStageNet = stages.length > 0 ? toDecimal(stages[0].netReceivable) : new Decimal(0);

  return {
    stages,
    depositBill,
    totalRent: toMoneyStr(totalRent),
    totalDeposit: toMoneyStr(deposit),
    totalEarnestApplied: toMoneyStr(totalEarnestApplied),
    totalReceivable: toMoneyStr(totalReceivable),
    firstDueTotal: toMoneyStr(firstStageNet.plus(depositNet)),
  };
}
