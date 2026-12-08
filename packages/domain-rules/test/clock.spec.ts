import { describe, expect, it } from 'vitest';
import {
  BUSINESS_TIMEZONE,
  CLOCK_PORT,
  DEFAULT_BUSINESS_DATE,
  FixedClock,
  SystemClock,
  createFixedClock,
  diffDaysIso,
} from '../src/clock';

describe('统一业务时钟 ClockPort / FixedClock', () => {
  it('暴露固定基准日期 2026-12-08、时区 Asia/Shanghai 与 DI 令牌', () => {
    expect(DEFAULT_BUSINESS_DATE).toBe('2026-12-08');
    expect(BUSINESS_TIMEZONE).toBe('Asia/Shanghai');
    expect(typeof CLOCK_PORT).toBe('symbol');

    const clock = createFixedClock();
    expect(clock).toBeInstanceOf(FixedClock);
    expect(clock.todayIso()).toBe('2026-12-08');
    expect(clock.nowShanghaiIso()).toBe('2026-12-08T00:00:00+08:00');
    expect(clock.now().toISOString()).toBe('2026-12-07T16:00:00.000Z');

    const snapshot = clock.now();
    snapshot.setUTCFullYear(2099);
    expect(clock.todayIso()).toBe('2026-12-08');
  });

  it('DATE-07：按 Asia/Shanghai 正确处理 UTC 跨日边界（15:59:59Z vs 16:00:00Z）', () => {
    const clock = createFixedClock('2026-12-07T15:59:59Z');
    expect(clock.todayIso()).toBe('2026-12-07');
    expect(clock.nowShanghaiIso()).toBe('2026-12-07T23:59:59+08:00');

    clock.freeze('2026-12-07T16:00:00Z');
    expect(clock.todayIso()).toBe('2026-12-08');
    expect(clock.nowShanghaiIso()).toBe('2026-12-08T00:00:00+08:00');
  });

  it('支持 freeze、advanceDays、advanceMs 与 reset 推进控制', () => {
    const clock = createFixedClock();
    clock.freeze('2026-03-10');
    expect(clock.todayIso()).toBe('2026-03-10');
    expect(clock.nowShanghaiIso()).toBe('2026-03-10T00:00:00+08:00');

    clock.advanceDays(7);
    expect(clock.todayIso()).toBe('2026-03-17');

    clock.advanceMs(1000);
    expect(clock.nowShanghaiIso()).toBe('2026-03-17T00:00:01+08:00');

    clock.reset();
    expect(clock.todayIso()).toBe('2026-12-08');
    expect(clock.nowShanghaiIso()).toBe('2026-12-08T00:00:00+08:00');
  });

  it('拒绝非法日期与未带显式时区的时间戳', () => {
    const clock = createFixedClock();
    expect(() => clock.freeze('2026-02-29')).toThrow();
    expect(() => clock.freeze('2026-12-08T00:00:00')).toThrow();
    expect(() => clock.freeze('not-a-timestamp')).toThrow();
    expect(() => clock.advanceDays(Number.NaN)).toThrow();
    expect(() => clock.advanceMs(Number.POSITIVE_INFINITY)).toThrow();
  });

  it('diffDaysIso 精确计算自然日差并校验日期合法性', () => {
    expect(diffDaysIso('2026-11-28', '2026-11-28')).toBe(0);
    expect(diffDaysIso('2026-11-28', '2026-12-03')).toBe(5);
    expect(diffDaysIso('2026-12-08', '2026-12-03')).toBe(-5);
    expect(() => diffDaysIso('2026-02-30', '2026-03-01')).toThrow();
  });

  it('SystemClock 返回有效 Date 与上海时区格式字符串', () => {
    const sys = new SystemClock();
    expect(sys.now()).toBeInstanceOf(Date);
    expect(sys.todayIso()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(sys.nowShanghaiIso()).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/);
  });
});
