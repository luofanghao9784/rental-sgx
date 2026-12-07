/**
 * 原型日期工具。
 *
 * 全部按 `YYYY-MM-DD` 字符串做纯 UTC 运算，不经过本地时区，
 * 避免「今天」在跨时区或夏令时下漂移一天。金额与账期的所有推导都建立在这些函数上。
 */

export type DateStr = string;

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 86_400_000;

export function isDateStr(value: unknown): value is DateStr {
  return typeof value === 'string' && DATE_PATTERN.test(value);
}

function toUtcMs(value: DateStr): number {
  if (!isDateStr(value)) throw new Error(`非法日期：${String(value)}`);
  const [year, month, day] = value.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

function fromUtcMs(ms: number): DateStr {
  const date = new Date(ms);
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addDays(value: DateStr, days: number): DateStr {
  return fromUtcMs(toUtcMs(value) + days * MS_PER_DAY);
}

/** 加月份，落在不存在的日期时收敛到当月最后一天（2026-01-31 + 1 月 = 2026-02-28）。 */
export function addMonths(value: DateStr, months: number): DateStr {
  if (!isDateStr(value)) throw new Error(`非法日期：${String(value)}`);
  const [year, month, day] = value.split('-').map(Number);
  const total = year * 12 + (month - 1) + months;
  const nextYear = Math.floor(total / 12);
  const nextMonth = (total % 12) + 1;
  const clampedDay = Math.min(day, daysInMonth(nextYear, nextMonth));
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}-${String(
    clampedDay,
  ).padStart(2, '0')}`;
}

/** `to - from` 的整天数；`from` 晚于 `to` 时为负数。 */
export function diffDays(from: DateStr, to: DateStr): number {
  return Math.round((toUtcMs(to) - toUtcMs(from)) / MS_PER_DAY);
}

export function isBefore(left: DateStr, right: DateStr): boolean {
  return diffDays(left, right) > 0;
}

export function isAfter(left: DateStr, right: DateStr): boolean {
  return diffDays(left, right) < 0;
}

export function isOnOrBefore(left: DateStr, right: DateStr): boolean {
  return diffDays(left, right) >= 0;
}

export function maxDate(left: DateStr, right: DateStr): DateStr {
  return isBefore(left, right) ? right : left;
}

export function minDate(left: DateStr, right: DateStr): DateStr {
  return isBefore(left, right) ? left : right;
}
