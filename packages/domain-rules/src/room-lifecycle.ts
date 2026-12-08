/**
 * RQ-004 房态全流程纯领域规则（#61–#66、#27、#32）。
 * 金额全程 Decimal(14,2)/ROUND_HALF_UP（./money）；日期注入 ClockPort（Asia/Shanghai）。
 */
import Decimal from 'decimal.js';
import { type ClockPort, diffDaysIso } from './clock';
import {
  DEFAULT_DEPOSIT_AMOUNT, DEFAULT_EARNEST_AMOUNT, type EarnestTarget,
  addDaysIso, addMonthsClampedUtc, formatUtcDate, parseIsoDateStrict,
} from './leasing-rules';
import {
  type DecimalInput, addMoney, assertNonNegativeMoney,
  compareMoney, isZeroMoney, mulMoney, subMoney, toDecimal, toMoneyStr,
} from './money';

export const RENEWAL_WINDOW_DAYS = 30;
export const EARLY_TERMINATION_NOTICE_DAYS = 30;
export const Q08_PENDING_CONFIRM_LABEL = '金额待确认（Q-08）';

export type RoomStatus = 'UNCLEARED' | 'AVAILABLE' | 'OCCUPIED' | 'CHECKING_OUT';
export type RoomStatusEvent =
  | 'PREPARE_READY' | 'REVERT_PREPARE' | 'CHECK_IN' | 'RENEW'
  | 'START_CHECKOUT' | 'START_EXCHANGE' | 'EARLY_TERMINATE' | 'COMPLETE_CHECKOUT';
export type EarnestStatus = 'HELD' | 'OFFSET' | 'REFUNDED' | 'FORFEITED';
export type RoomLifecycleErrorCode =
  | 'ROOM_STATUS_TRANSITION_INVALID' | 'DEPOSIT_ALREADY_PAID' | 'DEPOSIT_OFFSET_MODE_REQUIRED'
  | 'DEPOSIT_ALREADY_OFFSET' | 'RENEWAL_TOO_EARLY' | 'CONTRACT_EXPIRED'
  | 'DEPOSIT_ALREADY_REFUNDED' | 'RENEWAL_RENT_CHANGE_NOT_ALLOWED'
  | 'EXCHANGE_REASON_REQUIRED' | 'EXCHANGE_FEE_MUST_BE_ZERO' | 'EXCHANGE_NOT_ALLOWED';

export class RoomLifecycleError extends Error {
  readonly code: RoomLifecycleErrorCode;
  constructor(code: RoomLifecycleErrorCode, message: string) {
    super(message);
    this.name = 'RoomLifecycleError';
    this.code = code;
  }
}

const VALID_TRANSITIONS: Record<RoomStatus, Partial<Record<RoomStatusEvent, RoomStatus>>> = {
  UNCLEARED: { PREPARE_READY: 'AVAILABLE' },
  AVAILABLE: { REVERT_PREPARE: 'UNCLEARED', CHECK_IN: 'OCCUPIED' },
  OCCUPIED: { RENEW: 'OCCUPIED', START_CHECKOUT: 'CHECKING_OUT', START_EXCHANGE: 'CHECKING_OUT', EARLY_TERMINATE: 'CHECKING_OUT' },
  CHECKING_OUT: { COMPLETE_CHECKOUT: 'AVAILABLE' },
};

export interface RoomTransitionInput {
  fromStatus: RoomStatus;
  event: RoomStatusEvent;
  furnitureConfigured?: boolean;
  priced?: boolean;
  checkoutApprovedAndSettled?: boolean;
}

export function transitionRoomStatus(input: RoomTransitionInput) {
  const next = VALID_TRANSITIONS[input.fromStatus]?.[input.event];
  if (!next) {
    throw new RoomLifecycleError('ROOM_STATUS_TRANSITION_INVALID', `非法房态转移: ${input.fromStatus} -> ${input.event}`);
  }
  if (input.event === 'PREPARE_READY' && (!input.furnitureConfigured || !input.priced)) {
    throw new RoomLifecycleError('ROOM_STATUS_TRANSITION_INVALID', '房间未配完或未定价，禁止转为可租');
  }
  if (input.event === 'COMPLETE_CHECKOUT' && !input.checkoutApprovedAndSettled) {
    throw new RoomLifecycleError('ROOM_STATUS_TRANSITION_INVALID', '退租未完成审批与结算，禁止直回可租');
  }
  return { fromStatus: input.fromStatus, toStatus: next, event: input.event };
}

export interface RoomStatusHistoryEntry {
  fromStatus: RoomStatus;
  toStatus: RoomStatus;
  event: RoomStatusEvent;
  occurredAt: string;
  reason: string;
}

export function replayRoomStatusHistory(initialStatus: RoomStatus, entries: RoomStatusHistoryEntry[]) {
  const sorted = [...entries].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  let cursor = initialStatus;
  for (const item of sorted) {
    if (item.fromStatus !== cursor || VALID_TRANSITIONS[cursor]?.[item.event] !== item.toStatus) {
      throw new RoomLifecycleError('ROOM_STATUS_TRANSITION_INVALID', `历史回放断链: ${cursor} -> ${item.fromStatus}/${item.event}`);
    }
    cursor = item.toStatus;
  }
  return { currentStatus: cursor, entries: sorted };
}

export function receiveEarnestDeposit(input: { roomLabel: string; tenantLabel: string; amount?: DecimalInput; hasActiveHeldEarnest: boolean }) {
  if (input.hasActiveHeldEarnest) {
    throw new RoomLifecycleError('DEPOSIT_ALREADY_PAID', '当前房间已存在有效留房定金');
  }
  const amount = assertNonNegativeMoney(input.amount ?? DEFAULT_EARNEST_AMOUNT, 'earnestAmount');
  return { roomLabel: input.roomLabel, tenantLabel: input.tenantLabel, amount: toMoneyStr(amount), status: 'HELD' as EarnestStatus };
}

export function settleEarnestDeposit(input: {
  currentStatus: EarnestStatus; amount: DecimalInput; action: 'REFUND' | 'FORFEIT' | 'OFFSET'; offsetMode?: EarnestTarget; reason: string;
}) {
  if (input.currentStatus === 'OFFSET') throw new RoomLifecycleError('DEPOSIT_ALREADY_OFFSET', '留房定金已抵扣，禁止重复抵扣');
  if (input.currentStatus !== 'HELD') throw new RoomLifecycleError('ROOM_STATUS_TRANSITION_INVALID', `当前定金状态不可操作: ${input.currentStatus}`);
  const amountStr = toMoneyStr(assertNonNegativeMoney(input.amount, 'earnestAmount'));
  if (input.action === 'FORFEIT') return { status: 'FORFEITED' as EarnestStatus, eventType: 'DEPOSIT_FORFEITED' as const, refundAmount: '0.00', offsetMode: null };
  if (input.action === 'REFUND') return { status: 'REFUNDED' as EarnestStatus, eventType: 'DEPOSIT_REFUNDED' as const, refundAmount: amountStr, offsetMode: null };
  if (!input.offsetMode) throw new RoomLifecycleError('DEPOSIT_OFFSET_MODE_REQUIRED', '签约抵扣必须选择抵扣方向');
  return { status: 'OFFSET' as EarnestStatus, eventType: 'DEPOSIT_OFFSET' as const, refundAmount: '0.00', offsetMode: input.offsetMode };
}

export function calculateEarnestOffset(input: {
  monthlyRent: DecimalInput; firstPeriodMonths?: number; depositAmount?: DecimalInput; earnestAmount?: DecimalInput; offsetMode?: EarnestTarget;
}) {
  if (!input.offsetMode) throw new RoomLifecycleError('DEPOSIT_OFFSET_MODE_REQUIRED', '签约抵扣必须选择抵扣方向');
  const rentGross = mulMoney(assertNonNegativeMoney(input.monthlyRent, 'monthlyRent'), input.firstPeriodMonths ?? 3);
  const deposit = toMoneyStr(assertNonNegativeMoney(input.depositAmount ?? DEFAULT_DEPOSIT_AMOUNT, 'depositAmount'));
  const earnest = toMoneyStr(assertNonNegativeMoney(input.earnestAmount ?? DEFAULT_EARNEST_AMOUNT, 'earnestAmount'));
  const rentOffset = input.offsetMode === 'RENT' ? toMoneyStr(Decimal.min(toDecimal(rentGross), toDecimal(earnest))) : '0.00';
  const depositOffset = input.offsetMode === 'DEPOSIT' ? toMoneyStr(Decimal.min(toDecimal(deposit), toDecimal(earnest))) : '0.00';
  const firstPeriodRentNet = subMoney(rentGross, rentOffset);
  const depositNet = subMoney(deposit, depositOffset);
  return {
    offsetMode: input.offsetMode, firstPeriodRentGross: rentGross, rentOffset, firstPeriodRentNet,
    depositAmount: deposit, depositOffset, depositNet, firstDayTotal: addMoney(firstPeriodRentNet, depositNet),
  };
}

export function evaluateContractRenewal(
  input: {
    contractEndDate: string; currentMonthlyRent: DecimalInput; currentDepositAmount?: DecimalInput;
    depositRefunded: boolean; newMonthlyRent?: DecimalInput; termMonths?: number;
  },
  clock: ClockPort,
) {
  const daysLeft = diffDaysIso(clock.todayIso(), input.contractEndDate);
  if (daysLeft < 0) throw new RoomLifecycleError('CONTRACT_EXPIRED', '合同已过到期日');
  if (daysLeft > RENEWAL_WINDOW_DAYS) throw new RoomLifecycleError('RENEWAL_TOO_EARLY', '未到到期前 30 天续租窗口');
  if (input.depositRefunded) throw new RoomLifecycleError('DEPOSIT_ALREADY_REFUNDED', '原合同押金已退还，无法转入');
  if (input.newMonthlyRent !== undefined && compareMoney(input.newMonthlyRent, input.currentMonthlyRent) !== 0) {
    throw new RoomLifecycleError('RENEWAL_RENT_CHANGE_NOT_ALLOWED', '续租默认沿用原合同月租，禁止改价');
  }
  const newStartDate = addDaysIso(input.contractEndDate, 1);
  const parsedStart = parseIsoDateStrict(newStartDate);
  if (!parsedStart) throw new Error(`Invalid newStartDate: ${newStartDate}`);
  const termEnd = formatUtcDate(addMonthsClampedUtc(parsedStart.date, input.termMonths ?? 12));
  return {
    skipQualificationReview: true as const,
    monthlyRent: toMoneyStr(assertNonNegativeMoney(input.currentMonthlyRent, 'currentMonthlyRent')),
    transferredDepositAmount: toMoneyStr(assertNonNegativeMoney(input.currentDepositAmount ?? DEFAULT_DEPOSIT_AMOUNT, 'currentDepositAmount')),
    newDepositCharge: '0.00',
    newStartDate,
    newEndDate: addDaysIso(termEnd, -1),
    renewReminderDate: addDaysIso(input.contractEndDate, -RENEWAL_WINDOW_DAYS),
    roomStatusEvent: 'RENEW' as RoomStatusEvent,
    nextRoomStatus: 'OCCUPIED' as RoomStatus,
  };
}

export function validateRoomExchange(input: {
  sourceRoomId: string; targetRoomId: string; sourceRoomStatus: RoomStatus; targetRoomStatus: RoomStatus;
  sameProject: boolean; reasonCategory: string; houseIssueReason?: string; serviceFee?: DecimalInput; exchangeServiceFeeEnabled?: boolean;
}) {
  if (input.sourceRoomId === input.targetRoomId) throw new RoomLifecycleError('EXCHANGE_NOT_ALLOWED', '源房间与目标房间不能相同');
  if (input.reasonCategory !== 'HOUSE_ISSUE') throw new RoomLifecycleError('EXCHANGE_NOT_ALLOWED', '非房屋问题禁止发起换房');
  const reason = (input.houseIssueReason ?? '').trim();
  if (!reason) throw new RoomLifecycleError('EXCHANGE_REASON_REQUIRED', '换房必须填写房屋问题原因');
  if (input.sourceRoomStatus !== 'OCCUPIED' || input.targetRoomStatus !== 'AVAILABLE' || !input.sameProject) {
    throw new RoomLifecycleError('EXCHANGE_NOT_ALLOWED', '源房须在租、目标房须同项目且可租');
  }
  const fee = toMoneyStr(assertNonNegativeMoney(input.serviceFee ?? '0.00', 'serviceFee'));
  if (!(input.exchangeServiceFeeEnabled ?? false) && !isZeroMoney(fee)) {
    throw new RoomLifecycleError('EXCHANGE_FEE_MUST_BE_ZERO', '换房服务费恒为 0.00');
  }
  return {
    chainStatus: 'INITIATED' as const, reasonCategory: 'HOUSE_ISSUE' as const, houseIssueReason: reason,
    serviceFee: fee, sourceRoomEvent: 'START_EXCHANGE' as RoomStatusEvent, sourceNextStatus: 'CHECKING_OUT' as RoomStatus, targetStatus: 'AVAILABLE' as RoomStatus,
  };
}

export function evaluateEarlyTermination(
  input: { contractEndDate: string; applyDate?: string; reasonType: 'CONTRACT_EXPIRY' | 'TENANT_REASON' | 'HOUSE_ISSUE'; houseIssueReason?: string },
  clock: ClockPort,
) {
  const applyDate = input.applyDate ?? clock.todayIso();
  const noticeDays = diffDaysIso(applyDate, input.contractEndDate);
  if (noticeDays <= 0) throw new RoomLifecycleError('CONTRACT_EXPIRED', '合同已到期或已过到期日');
  const earlyTermination = noticeDays < EARLY_TERMINATION_NOTICE_DAYS;
  const settlementBranch = input.reasonType === 'HOUSE_ISSUE'
    ? ('EARLY_HOUSE_ISSUE' as const)
    : earlyTermination ? ('EARLY_TENANT_REASON' as const) : ('CONTRACT_EXPIRY' as const);
  const amountPendingConfirm = input.reasonType === 'HOUSE_ISSUE';
  return {
    applyDate, noticeDays, earlyTermination,
    warningMessage: earlyTermination ? `距合同到期 ${noticeDays} 天，不足提前 ${EARLY_TERMINATION_NOTICE_DAYS} 天` : null,
    settlementBranch, amountPendingConfirm,
    pendingConfirmLabel: amountPendingConfirm ? Q08_PENDING_CONFIRM_LABEL : null,
    roomStatusEvent: 'EARLY_TERMINATE' as RoomStatusEvent, nextRoomStatus: 'CHECKING_OUT' as RoomStatus,
  };
}
