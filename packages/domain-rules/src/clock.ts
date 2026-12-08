/** 统一业务时钟与 Asia/Shanghai 日期工具（基于 `X-3-6` §6.1，纯 UTC+8 偏移，与宿主时区无关）。 */
import { parseIsoDateStrict } from './leasing-rules';

const SHANGHAI_OFFSET_MS = 8 * 3_600_000;
const DAY_MS = 86_400_000;
const EXPLICIT_TZ_PATTERN = /(?:Z|[+-]\d{2}:?\d{2})$/i;

export const DEFAULT_BUSINESS_DATE = '2026-12-08';
export const BUSINESS_TIMEZONE = 'Asia/Shanghai';
export const CLOCK_PORT = Symbol('CLOCK_PORT');

export interface ClockPort {
  now(): Date;
  todayIso(): string;
  nowShanghaiIso(): string;
}

export interface ControllableClock extends ClockPort {
  freeze(isoDateOrTimestamp: string): void;
  advanceDays(days: number): void;
  advanceMs(ms: number): void;
  reset(): void;
}

export function formatShanghaiDate(date: Date): string {
  return new Date(date.getTime() + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

export function formatShanghaiTimestamp(date: Date): string {
  return `${new Date(date.getTime() + SHANGHAI_OFFSET_MS).toISOString().slice(0, 19)}+08:00`;
}

export function diffDaysIso(fromIso: string, toIso: string): number {
  const from = parseIsoDateStrict(fromIso);
  const to = parseIsoDateStrict(toIso);
  if (!from || !to) throw new Error(`Invalid ISO date for diffDaysIso: ${fromIso} -> ${toIso}`);
  return Math.round((to.date.getTime() - from.date.getTime()) / DAY_MS);
}

function parseClockInputMs(isoDateOrTimestamp: string): number {
  const raw = String(isoDateOrTimestamp ?? '').trim();
  const isoDate = parseIsoDateStrict(raw);
  if (isoDate) return isoDate.date.getTime() - SHANGHAI_OFFSET_MS;
  if (!EXPLICIT_TZ_PATTERN.test(raw)) {
    throw new Error(`Timestamp must be YYYY-MM-DD or include explicit timezone: ${isoDateOrTimestamp}`);
  }
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) throw new Error(`Invalid timestamp: ${isoDateOrTimestamp}`);
  return ms;
}

export class FixedClock implements ControllableClock {
  private readonly initialInput: string;
  private instantMs: number;

  constructor(initial: string = DEFAULT_BUSINESS_DATE) {
    this.initialInput = initial;
    this.instantMs = parseClockInputMs(initial);
  }

  now(): Date { return new Date(this.instantMs); }
  todayIso(): string { return formatShanghaiDate(new Date(this.instantMs)); }
  nowShanghaiIso(): string { return formatShanghaiTimestamp(new Date(this.instantMs)); }
  freeze(isoDateOrTimestamp: string): void { this.instantMs = parseClockInputMs(isoDateOrTimestamp); }

  advanceDays(days: number): void {
    if (!Number.isFinite(days)) throw new Error(`Invalid days to advance: ${String(days)}`);
    this.instantMs += Math.trunc(days) * DAY_MS;
  }

  advanceMs(ms: number): void {
    if (!Number.isFinite(ms)) throw new Error(`Invalid ms to advance: ${String(ms)}`);
    this.instantMs += Math.trunc(ms);
  }

  reset(): void { this.instantMs = parseClockInputMs(this.initialInput); }
}

export class SystemClock implements ClockPort {
  now(): Date { return new Date(); }
  todayIso(): string { return formatShanghaiDate(this.now()); }
  nowShanghaiIso(): string { return formatShanghaiTimestamp(this.now()); }
}

export function createFixedClock(initial: string = DEFAULT_BUSINESS_DATE): ControllableClock {
  return new FixedClock(initial);
}
