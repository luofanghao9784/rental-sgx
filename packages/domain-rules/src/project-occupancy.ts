/** 项目出租率双口径只读投影（RQ-002 §4.2 / §6.3，决策 #29 / #30）。
 * 红线：比率经 Decimal(14,4)+ROUND_HALF_UP（toRateStr），严禁浮点；零分母返回 null 绝不产出 NaN；分母口径未拍板（TBD-RQ002-04）固定标记待确认。 */
import { toDecimal, toRateStr } from './money';

export interface ProjectOccupancyInput {
  totalRooms: number;
  readyRooms: number;
  occupiedRooms: number;
  availableRooms: number;
  unclearedRooms: number;
  occupancyTarget: string | null;
}

export interface ProjectOccupancySummary {
  totalRooms: number;
  readyRooms: number;
  occupiedRooms: number;
  availableRooms: number;
  unclearedRooms: number;
  rateByReady: string | null;
  rateByTotal: string | null;
  denominatorPending: true;
  occupancyTarget: string | null;
  targetGapByReady: string | null;
  targetGapByTotal: string | null;
}

function assertCount(value: number, fieldName: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${fieldName} 必须为非负整数，收到：${String(value)}`);
  }
}

function gapOf(occupancyTarget: string | null, rate: string | null): string | null {
  // 目标差值 = 目标值 - 实际值（正数表示尚未达到目标），与比率同口径保留 4 位小数。
  return occupancyTarget === null || rate === null
    ? null
    : toRateStr(toDecimal(occupancyTarget).minus(toDecimal(rate)));
}

export function computeProjectOccupancy(input: ProjectOccupancyInput): ProjectOccupancySummary {
  for (const [value, fieldName] of [[input.totalRooms, 'totalRooms'], [input.readyRooms, 'readyRooms'], [input.occupiedRooms, 'occupiedRooms'], [input.availableRooms, 'availableRooms'], [input.unclearedRooms, 'unclearedRooms']] as const) assertCount(value, fieldName);
  let occupancyTarget: string | null = null;
  if (input.occupancyTarget !== null) {
    try {
      occupancyTarget = toRateStr(input.occupancyTarget);
    } catch {
      throw new Error(`occupancyTarget 非法（必须为十进制字符串）：${input.occupancyTarget}`);
    }
  }
  const rateByReady =
    input.readyRooms === 0
      ? null
      : toRateStr(toDecimal(input.occupiedRooms).div(toDecimal(input.readyRooms)));
  const rateByTotal =
    input.totalRooms === 0
      ? null
      : toRateStr(toDecimal(input.occupiedRooms).div(toDecimal(input.totalRooms)));
  return {
    totalRooms: input.totalRooms,
    readyRooms: input.readyRooms,
    occupiedRooms: input.occupiedRooms,
    availableRooms: input.availableRooms,
    unclearedRooms: input.unclearedRooms,
    rateByReady,
    rateByTotal,
    denominatorPending: true,
    occupancyTarget,
    targetGapByReady: gapOf(occupancyTarget, rateByReady),
    targetGapByTotal: gapOf(occupancyTarget, rateByTotal),
  };
}
