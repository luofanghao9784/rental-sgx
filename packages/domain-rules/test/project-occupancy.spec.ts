import { describe, expect, it } from 'vitest';
import { computeProjectOccupancy, type ProjectOccupancyInput } from '../src/project-occupancy';

const BASE_INPUT: ProjectOccupancyInput = {
  totalRooms: 448,
  readyRooms: 120,
  occupiedRooms: 96,
  availableRooms: 24,
  unclearedRooms: 328,
  occupancyTarget: null,
};

describe('RQ-002 #56 项目出租率双口径只读投影', () => {
  it('演示基线 96/120 = 0.8000、96/448 = 0.2143，目标为空时差值 null 且标记分母待确认', () => {
    const summary = computeProjectOccupancy(BASE_INPUT);
    expect(summary.rateByReady).toBe('0.8000');
    expect(summary.rateByTotal).toBe('0.2143');
    expect(summary.denominatorPending).toBe(true);
    expect(summary.targetGapByReady).toBe(null);
    expect(summary.targetGapByTotal).toBe(null);
  });

  it('空项目双口径与目标差值均为 null，绝不产出 NaN', () => {
    const summary = computeProjectOccupancy({ ...BASE_INPUT, totalRooms: 0, readyRooms: 0, occupiedRooms: 0, availableRooms: 0, unclearedRooms: 0, occupancyTarget: '0.8000' });
    expect(summary.rateByReady).toBe(null);
    expect(summary.rateByTotal).toBe(null);
    expect(summary.targetGapByReady).toBe(null);
    expect(summary.targetGapByTotal).toBe(null);
    expect(JSON.stringify(summary)).not.toContain('NaN');
  });

  it('刚导入未配完（readyRooms = 0，totalRooms > 0）：仅口径 A 及其差值兜底 null', () => {
    const summary = computeProjectOccupancy({ ...BASE_INPUT, readyRooms: 0, occupiedRooms: 0, availableRooms: 0, unclearedRooms: 448, occupancyTarget: '0.8000' });
    expect(summary.rateByReady).toBe(null);
    expect(summary.targetGapByReady).toBe(null);
    expect(summary.rateByTotal).toBe('0.0000');
    expect(summary.targetGapByTotal).toBe('0.8000');
  });

  it('目标差值 = 目标 - 实际，保留 4 位小数且正负号正确', () => {
    expect(computeProjectOccupancy({ ...BASE_INPUT, occupancyTarget: '0.8500' }).targetGapByReady).toBe('0.0500');
    expect(computeProjectOccupancy({ ...BASE_INPUT, occupancyTarget: '0.7500' }).targetGapByReady).toBe('-0.0500');
    const normalized = computeProjectOccupancy({ ...BASE_INPUT, occupancyTarget: '0.8' });
    expect(normalized.occupancyTarget).toBe('0.8000');
    expect(normalized.targetGapByReady).toBe('0.0000');
  });

  it('比率按 ROUND_HALF_UP 保留 4 位：1/3 → 0.3333、2/3 → 0.6667、1/8 → 0.1250', () => {
    expect(computeProjectOccupancy({ ...BASE_INPUT, totalRooms: 3, readyRooms: 3, occupiedRooms: 1 }).rateByTotal).toBe('0.3333');
    expect(computeProjectOccupancy({ ...BASE_INPUT, totalRooms: 3, readyRooms: 3, occupiedRooms: 2 }).rateByReady).toBe('0.6667');
    expect(computeProjectOccupancy({ ...BASE_INPUT, totalRooms: 8, readyRooms: 8, occupiedRooms: 1 }).rateByReady).toBe('0.1250');
  });

  it('拒绝非法计数与非法目标值，抛错而非静默产出 NaN', () => {
    expect(() => computeProjectOccupancy({ ...BASE_INPUT, totalRooms: -1 })).toThrow();
    expect(() => computeProjectOccupancy({ ...BASE_INPUT, readyRooms: 1.5 })).toThrow();
    expect(() => computeProjectOccupancy({ ...BASE_INPUT, occupiedRooms: Number.NaN })).toThrow();
    expect(() => computeProjectOccupancy({ ...BASE_INPUT, occupancyTarget: 'abc' })).toThrow();
  });

  it('属性（seed=20261208）：比率恒为 4 位小数且区间 [0,1]，差值恒等于目标减实际', () => {
    let state = 20261208;
    const rand = (): number => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 0x1_0000_0000;
    };
    const count = (max: number): number => Math.floor(rand() * (max + 1));
    for (let index = 0; index < 100; index += 1) {
      const totalRooms = 1 + count(500);
      const readyRooms = count(totalRooms);
      const occupiedRooms = count(readyRooms);
      const occupancyTarget = (count(100) / 100).toFixed(2);
      const summary = computeProjectOccupancy({ totalRooms, readyRooms, occupiedRooms, availableRooms: readyRooms - occupiedRooms, unclearedRooms: totalRooms - readyRooms, occupancyTarget });
      const gap = (rate: string): string => (Number(occupancyTarget) - Number(rate)).toFixed(4);
      expect(summary.rateByTotal).toMatch(/^\d+\.\d{4}$/);
      expect(summary.targetGapByTotal).toBe(gap(summary.rateByTotal as string));
      if (readyRooms === 0) {
        expect(summary.rateByReady).toBe(null);
        expect(summary.targetGapByReady).toBe(null);
      } else {
        expect(summary.rateByReady).toMatch(/^\d+\.\d{4}$/);
        expect(summary.targetGapByReady).toBe(gap(summary.rateByReady as string));
      }
    }
  });
});
