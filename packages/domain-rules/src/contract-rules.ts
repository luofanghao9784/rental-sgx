/**
 * RQ-006 合同与备案纯领域规则（支撑 #67 / #68 / #70）：
 * 1) 合同数值参数化校验与签约快照（零硬编码默认值，Decimal(14,2)/(14,4) ROUND_HALF_UP）；
 * 2) 住建备案五态状态机转移守卫与未录入超时提醒判定（注入 ClockPort，Asia/Shanghai）；
 * 3) 合同主生命周期变更/解除/续租状态流转守卫（重复解除幂等）。
 */
import { diffDaysIso, type ClockPort } from './clock';
import { parseIsoDateStrict } from './leasing-rules';
import { toDecimal, toMoneyStr, toRateStr, type DecimalInput } from './money';

export type ContractRuleErrorCode =
  | 'CONTRACT_PARAM_REQUIRED' | 'PAYMENT_METHOD_REQUIRED' | 'PAYMENT_METHOD_UNSUPPORTED'
  | 'FILING_NO_REQUIRED' | 'FILING_TRANSITION_INVALID' | 'CONTRACT_STATUS_TRANSITION_INVALID' | 'CONTRACT_TERMINATED';

export class ContractRuleError extends Error {
  readonly code: ContractRuleErrorCode;
  readonly statusCode: 400 | 409;
  constructor(code: ContractRuleErrorCode, statusCode: 400 | 409, message: string) {
    super(message);
    this.name = 'ContractRuleError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export type PaymentMethod = 'QUARTERLY' | 'MONTHLY' | 'SEMI_ANNUAL' | 'ANNUAL';

export interface ContractParameterConfigInput {
  leaseTermMonths?: number | null;
  paymentMethod?: string | null;
  payAheadDays?: number | null;
  depositAmount?: DecimalInput | null;
  overdueDailyRate?: DecimalInput | null;
  terminationOverdueDays?: number | null;
  depositRefundDays?: number | null;
  roundPartialMonthUp?: boolean | null;
  earnestAmount?: DecimalInput | null;
  parameterConfigVersion?: number | null;
}

export interface ContractParameterSnapshot {
  readonly leaseTermMonths: number;
  readonly paymentMethod: 'QUARTERLY';
  readonly cycleMonths: number;
  readonly payAheadDays: number;
  readonly depositAmount: string;
  readonly overdueDailyRate: string;
  readonly terminationOverdueDays: number;
  readonly depositRefundDays: number;
  readonly roundPartialMonthUp: boolean;
  readonly earnestAmount?: string;
  readonly parameterConfigVersion?: number;
}

const QUARTERLY_CYCLE_MONTHS = 3;

function requireInt(value: number | null | undefined, field: string, min: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) {
    throw new ContractRuleError('CONTRACT_PARAM_REQUIRED', 400, `${field} 必须为 >= ${min} 的整数`);
  }
  return value;
}

function requireNonNegDecimal(value: DecimalInput | null | undefined, field: string, fmt: (v: DecimalInput) => string): string {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) {
    throw new ContractRuleError('CONTRACT_PARAM_REQUIRED', 400, `${field} 不能为空`);
  }
  try {
    const d = toDecimal(value);
    if (!d.isFinite() || d.isNegative()) throw new ContractRuleError('CONTRACT_PARAM_REQUIRED', 400, `${field} 必须为非负数值`);
    return fmt(d);
  } catch (err) {
    if (err instanceof ContractRuleError) throw err;
    throw new ContractRuleError('CONTRACT_PARAM_REQUIRED', 400, `${field} 不是合法数值`);
  }
}

/** 付款方式与收款渠道严格分离；M1 仅启用季付（待确认项 TBD-RQ006-01）。 */
export function resolvePaymentCycleMonths(paymentMethod: string | null | undefined): number {
  const normalized = typeof paymentMethod === 'string' ? paymentMethod.trim() : '';
  if (!normalized) throw new ContractRuleError('PAYMENT_METHOD_REQUIRED', 400, '付款方式不能为空');
  if (normalized !== 'QUARTERLY') {
    throw new ContractRuleError('PAYMENT_METHOD_UNSUPPORTED', 400, `暂不支持非季付（待确认）: ${normalized}`);
  }
  return QUARTERLY_CYCLE_MONTHS;
}

export function buildContractParameterSnapshot(config: ContractParameterConfigInput): ContractParameterSnapshot {
  const leaseTermMonths = requireInt(config.leaseTermMonths, 'leaseTermMonths', 1);
  const cycleMonths = resolvePaymentCycleMonths(config.paymentMethod);
  const payAheadDays = requireInt(config.payAheadDays, 'payAheadDays', 0);
  const depositAmount = requireNonNegDecimal(config.depositAmount, 'depositAmount', toMoneyStr);
  const overdueDailyRate = requireNonNegDecimal(config.overdueDailyRate, 'overdueDailyRate', toRateStr);
  const terminationOverdueDays = requireInt(config.terminationOverdueDays, 'terminationOverdueDays', 1);
  const depositRefundDays = requireInt(config.depositRefundDays, 'depositRefundDays', 1);
  if (typeof config.roundPartialMonthUp !== 'boolean') {
    throw new ContractRuleError('CONTRACT_PARAM_REQUIRED', 400, 'roundPartialMonthUp 必须为布尔值');
  }
  return Object.freeze({
    leaseTermMonths,
    paymentMethod: 'QUARTERLY',
    cycleMonths,
    payAheadDays,
    depositAmount,
    overdueDailyRate,
    terminationOverdueDays,
    depositRefundDays,
    roundPartialMonthUp: config.roundPartialMonthUp,
    ...(config.earnestAmount != null ? { earnestAmount: requireNonNegDecimal(config.earnestAmount, 'earnestAmount', toMoneyStr) } : {}),
    ...(config.parameterConfigVersion != null ? { parameterConfigVersion: requireInt(config.parameterConfigVersion, 'parameterConfigVersion', 1) } : {}),
  });
}

export type HousingFilingStatus = 'PENDING_ENTRY' | 'ENTERED' | 'UNDER_FINAL_REVIEW' | 'FILED' | 'FINAL_REVIEW_REJECTED';

const HOUSING_FILING_TRANSITIONS: Record<HousingFilingStatus, readonly HousingFilingStatus[]> = {
  PENDING_ENTRY: ['ENTERED'],
  ENTERED: ['UNDER_FINAL_REVIEW'],
  UNDER_FINAL_REVIEW: ['FILED', 'FINAL_REVIEW_REJECTED'],
  FINAL_REVIEW_REJECTED: ['ENTERED'],
  FILED: [],
};

export function canTransitionHousingFiling(from: HousingFilingStatus, to: HousingFilingStatus): boolean {
  return HOUSING_FILING_TRANSITIONS[from].includes(to);
}

export function transitionHousingFilingStatus(input: {
  currentStatus: HousingFilingStatus;
  toStatus: HousingFilingStatus;
  filingNo?: string | null;
}): { fromStatus: HousingFilingStatus; toStatus: HousingFilingStatus; filingNoSnapshot?: string } {
  if (!canTransitionHousingFiling(input.currentStatus, input.toStatus)) {
    throw new ContractRuleError('FILING_TRANSITION_INVALID', 409, `住建备案非法流转: ${input.currentStatus} -> ${input.toStatus}`);
  }
  if (input.toStatus === 'ENTERED') {
    const filingNo = typeof input.filingNo === 'string' ? input.filingNo.trim() : '';
    if (!filingNo) throw new ContractRuleError('FILING_NO_REQUIRED', 400, '推进至已录入必须提供非空备案号');
    return { fromStatus: input.currentStatus, toStatus: input.toStatus, filingNoSnapshot: filingNo };
  }
  return { fromStatus: input.currentStatus, toStatus: input.toStatus };
}

export type ContractLifecycleStatus = 'ACTIVE' | 'RENEWED' | 'TERMINATED' | 'RESCINDED';
export type ContractLifecycleAction = 'AMEND' | 'RENEW' | 'TERMINATE' | 'RESCIND';

export function evaluateHousingFilingReminder(input: {
  contractStatus: ContractLifecycleStatus;
  housingFilingStatus: HousingFilingStatus;
  signDate: string;
  thresholdDays: number;
  lastRemindedDate?: string | null;
  clock: ClockPort;
}): {
  shouldRemind: boolean;
  reason: 'OVERDUE_UNENTERED' | 'NOT_ELIGIBLE' | 'WITHIN_THRESHOLD' | 'ALREADY_REMINDED_TODAY';
  windowDate: string;
  elapsedDays: number;
} {
  if (!parseIsoDateStrict(input.signDate)) {
    throw new ContractRuleError('CONTRACT_PARAM_REQUIRED', 400, `非法签约日: ${input.signDate}`);
  }
  requireInt(input.thresholdDays, 'thresholdDays', 0);
  const windowDate = input.clock.todayIso();
  const elapsedDays = diffDaysIso(input.signDate, windowDate);

  if (input.contractStatus !== 'ACTIVE' || input.housingFilingStatus !== 'PENDING_ENTRY') {
    return { shouldRemind: false, reason: 'NOT_ELIGIBLE', windowDate, elapsedDays };
  }
  if (elapsedDays < input.thresholdDays) {
    return { shouldRemind: false, reason: 'WITHIN_THRESHOLD', windowDate, elapsedDays };
  }
  if (input.lastRemindedDate === windowDate) {
    return { shouldRemind: false, reason: 'ALREADY_REMINDED_TODAY', windowDate, elapsedDays };
  }
  return { shouldRemind: true, reason: 'OVERDUE_UNENTERED', windowDate, elapsedDays };
}

const LIFECYCLE_NEXT_STATUS: Record<ContractLifecycleAction, ContractLifecycleStatus> = {
  AMEND: 'ACTIVE',
  RENEW: 'RENEWED',
  TERMINATE: 'TERMINATED',
  RESCIND: 'RESCINDED',
};

export function transitionContractLifecycle(input: {
  currentStatus: ContractLifecycleStatus;
  action: ContractLifecycleAction;
}): { fromStatus: ContractLifecycleStatus; toStatus: ContractLifecycleStatus; action: ContractLifecycleAction; idempotent: boolean } {
  if (input.action === 'RESCIND' && input.currentStatus === 'RESCINDED') {
    return { fromStatus: 'RESCINDED', toStatus: 'RESCINDED', action: 'RESCIND', idempotent: true };
  }
  if (input.action === 'RENEW' && (input.currentStatus === 'TERMINATED' || input.currentStatus === 'RESCINDED')) {
    throw new ContractRuleError('CONTRACT_TERMINATED', 409, `合同已终止/解除(${input.currentStatus})，不可续租`);
  }
  if (input.currentStatus !== 'ACTIVE') {
    throw new ContractRuleError('CONTRACT_STATUS_TRANSITION_INVALID', 409, `合同生命周期非法流转: ${input.currentStatus} (${input.action})`);
  }
  return { fromStatus: 'ACTIVE', toStatus: LIFECYCLE_NEXT_STATUS[input.action], action: input.action, idempotent: false };
}
