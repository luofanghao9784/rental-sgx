import { describe, expect, it } from 'vitest';
import { createFixedClock } from '../src/clock';
import { addDaysIso } from '../src/leasing-rules';
import { computeVacantDays, type VacantDaysInput } from '../src/vacant-days';

const AVAILABLE_BASE: VacantDaysInput = { roomStatus: 'AVAILABLE', hasActiveContract: false, lastLeaseEndedDate: '2026-11-28' };

describe('RQ-002 #59 空置天数只读投影 computeVacantDays', () => {
  it('在租、退租中或存在未终止合同时恒返回 0', () => {
    expect(computeVacantDays({ ...AVAILABLE_BASE, roomStatus: 'OCCUPIED' }, '2026-12-08')).toBe(0);
    expect(computeVacantDays({ ...AVAILABLE_BASE, roomStatus: 'CHECKING_OUT' }, '2026-12-08')).toBe(0);
    expect(
      computeVacantDays({ ...AVAILABLE_BASE, hasActiveContract: true, lastLeaseEndedDate: null }, '2026-12-08'),
    ).toBe(0);
  });

  it('未配完 UNCLEARED 恒返回 0，不参与起算', () => {
    expect(computeVacantDays({ ...AVAILABLE_BASE, roomStatus: 'UNCLEARED' }, '2026-12-08')).toBe(0);
  });

  it('退租当日为 0、退租次日为 1、其后按自然日递推', () => {
    const endedDate = '2026-11-28';
    const input: VacantDaysInput = { ...AVAILABLE_BASE, lastLeaseEndedDate: endedDate };
    expect(computeVacantDays(input, endedDate)).toBe(0);
    expect(computeVacantDays(input, addDaysIso(endedDate, 1))).toBe(1);
    expect(computeVacantDays(input, addDaysIso(endedDate, 10))).toBe(10);
    expect(computeVacantDays(input, addDaysIso(endedDate, 365))).toBe(365);
    // 防御性输入：today 早于退租生效日时夹取为 0，绝不产出负数
    expect(computeVacantDays(input, addDaysIso(endedDate, -3))).toBe(0);
  });

  it('从未签约（无最近退租日）时按待确认项兜底返回 0，不臆造起算基准日', () => {
    expect(computeVacantDays({ ...AVAILABLE_BASE, lastLeaseEndedDate: null }, '2027-03-01')).toBe(0);
  });

  it('DATE-07：Asia/Shanghai 跨零点由 ClockPort.todayIso 决定且零漂移', () => {
    const clock = createFixedClock('2026-12-07T15:59:59Z');
    const input: VacantDaysInput = { ...AVAILABLE_BASE, lastLeaseEndedDate: '2026-12-07' };
    expect(clock.todayIso()).toBe('2026-12-07');
    expect(computeVacantDays(input, clock.todayIso())).toBe(0);
    clock.freeze('2026-12-07T16:00:00Z');
    expect(clock.todayIso()).toBe('2026-12-08');
    expect(computeVacantDays(input, clock.todayIso())).toBe(1);
  });

  it('拒绝非法 today 与非法退租日，抛错而非静默产出 NaN', () => {
    expect(() => computeVacantDays(AVAILABLE_BASE, '2026-02-30')).toThrow();
    expect(() => computeVacantDays(AVAILABLE_BASE, '2026-12-08T00:00:00Z')).toThrow();
    expect(() => computeVacantDays({ ...AVAILABLE_BASE, lastLeaseEndedDate: 'not-a-date' }, '2026-12-08')).toThrow();
  });

  it('属性（seed=20261208）：任意日期组合下结果非负、等于自然日差且逐日单调不减', () => {
    const SEED = 20261208;
    let state = SEED >>> 0;
    const rand = (): number => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 0x1_0000_0000;
    };
    const dates: string[] = [];
    let cursor = '2025-01-01';
    for (let index = 0; index < 400; index += 1) {
      cursor = addDaysIso(cursor, 1 + Math.floor(rand() * 3));
      dates.push(cursor);
    }
    for (let index = 0; index < 200; index += 1) {
      const endedDate = dates[Math.floor(rand() * dates.length)];
      const offset = -10 + Math.floor(rand() * 400);
      const todayIso = addDaysIso(endedDate, offset);
      const input: VacantDaysInput = { roomStatus: 'AVAILABLE', hasActiveContract: false, lastLeaseEndedDate: endedDate };
      const days = computeVacantDays(input, todayIso);
      expect(Number.isInteger(days)).toBe(true);
      expect(days).toBeGreaterThanOrEqual(0);
      expect(days).toBe(Math.max(0, offset));
      const nextDays = computeVacantDays(input, addDaysIso(todayIso, 1));
      expect(nextDays).toBe(Math.max(0, offset + 1));
      expect(nextDays).toBeGreaterThanOrEqual(days);
    }
    expect(SEED).toBe(20261208);
  });
});
