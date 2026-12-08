/**
 * 空置天数只读投影（RQ-002 §4.5 / #59 AC-4）。
 *
 * 红线：
 * - 纯函数、严禁落库（rooms 表不得存在 vacant_days 列）。
 * - 业务自然日一律按 Asia/Shanghai 解释，只能通过 ClockPort.todayIso() 取今天。
 * - 禁止浮点：本函数只做自然日整数差与 Math.max 夹取。
 */
import { diffDaysIso } from './clock';
import { parseIsoDateStrict } from './leasing-rules';

export type VacantDayRoomStatus = 'UNCLEARED' | 'AVAILABLE' | 'OCCUPIED' | 'CHECKING_OUT';

export interface VacantDaysInput {
  roomStatus: VacantDayRoomStatus;
  /** 是否存在未终止有效合同（含 CHECKING_OUT 退租中）。 */
  hasActiveContract: boolean;
  /** 最近已终止租约生效自然日（YYYY-MM-DD, Asia/Shanghai）；从未签约传 null。 */
  lastLeaseEndedDate: string | null;
}

function assertIsoDate(value: string, fieldName: string): void {
  if (!parseIsoDateStrict(value)) {
    throw new Error(`${fieldName} 非法（必须为 YYYY-MM-DD 自然日）：${value}`);
  }
}

/**
 * 按房态与最近退租生效日推算空置天数，恒 >= 0。
 *
 * 口径（RQ-002 §4.5）：
 * - OCCUPIED / CHECKING_OUT / hasActiveContract=true → 0；
 * - UNCLEARED（未配完）→ 0；
 * - 退租当日（todayIso <= 退租生效日 D）→ 0，退租次日（D+1）→ 1，其后取自然日差；
 * - 从未签约的房间起算基准日属 TBD-RQ002-05 待确认，未确认前按 0 兜底（不臆造口径）。
 */
export function computeVacantDays(input: VacantDaysInput, todayIso: string): number {
  assertIsoDate(todayIso, 'todayIso');
  if (input.hasActiveContract || input.roomStatus === 'OCCUPIED' || input.roomStatus === 'CHECKING_OUT') {
    return 0;
  }
  if (input.roomStatus === 'UNCLEARED') {
    return 0;
  }
  if (input.lastLeaseEndedDate === null) {
    // TBD-RQ002-05：从未签约的首次可租起算基准日未拍板，无基准日可算，保守返回 0。
    return 0;
  }
  assertIsoDate(input.lastLeaseEndedDate, 'lastLeaseEndedDate');
  return Math.max(0, diffDaysIso(input.lastLeaseEndedDate, todayIso));
}
