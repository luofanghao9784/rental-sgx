/**
 * RQ-002 §4.4 / §5.2 宽带缴费方式与开通/停用/注销状态机。
 * 状态机：NOT_OPENED ->(OPEN, 选缴费方式)-> ACTIVE ⇄(SUSPEND / OPEN)⇄ SUSPENDED；
 * ACTIVE / SUSPENDED ->(CANCEL)-> CANCELLED；CANCELLED 可重新选缴费方式 OPEN -> ACTIVE。
 * 纯函数，无副作用；调用方据结果落 RoomBroadbandEvent 与 P-03 审计。
 */
export type BroadbandStatus = 'NOT_OPENED' | 'ACTIVE' | 'SUSPENDED' | 'CANCELLED';
export type BroadbandAction = 'OPEN' | 'SUSPEND' | 'CANCEL';
export type BroadbandPaymentMethod = 'UNIFIED' | 'TENANT_SELF';

export const BROADBAND_RULE_ERROR_CODES = {
  PAYMENT_METHOD_REQUIRED: 'BROADBAND_PAYMENT_METHOD_REQUIRED',
  ALREADY_ACTIVE: 'BROADBAND_ALREADY_ACTIVE',
  STATUS_TRANSITION_INVALID: 'BROADBAND_STATUS_TRANSITION_INVALID',
} as const;

export type BroadbandRuleErrorCode = (typeof BROADBAND_RULE_ERROR_CODES)[keyof typeof BROADBAND_RULE_ERROR_CODES];

export interface BroadbandTransitionInput {
  currentStatus: BroadbandStatus;
  action: BroadbandAction;
  paymentMethod?: BroadbandPaymentMethod | null;
}

export interface BroadbandTransitionResult {
  ok: boolean;
  nextStatus: BroadbandStatus;
  paymentMethod: BroadbandPaymentMethod | null;
  errorCode: BroadbandRuleErrorCode | null;
}

const invalid = (input: BroadbandTransitionInput, errorCode: BroadbandRuleErrorCode): BroadbandTransitionResult => ({
  ok: false,
  nextStatus: input.currentStatus,
  paymentMethod: input.paymentMethod ?? null,
  errorCode,
});

const transitioned = (nextStatus: BroadbandStatus, paymentMethod: BroadbandPaymentMethod | null): BroadbandTransitionResult => ({
  ok: true,
  nextStatus,
  paymentMethod,
  errorCode: null,
});

export function resolveBroadbandTransition(input: BroadbandTransitionInput): BroadbandTransitionResult {
  const { currentStatus, action } = input;
  const paymentMethod = input.paymentMethod ?? null;
  if (action === 'OPEN') {
    // 已开通重复开通优先返回「已开通」；开通前缴费方式二选一必填。
    if (currentStatus === 'ACTIVE') return invalid(input, BROADBAND_RULE_ERROR_CODES.ALREADY_ACTIVE);
    if (paymentMethod === null) return invalid(input, BROADBAND_RULE_ERROR_CODES.PAYMENT_METHOD_REQUIRED);
    return transitioned('ACTIVE', paymentMethod);
  }
  if (action === 'SUSPEND') {
    if (currentStatus !== 'ACTIVE') return invalid(input, BROADBAND_RULE_ERROR_CODES.STATUS_TRANSITION_INVALID);
    return transitioned('SUSPENDED', paymentMethod);
  }
  if (currentStatus !== 'ACTIVE' && currentStatus !== 'SUSPENDED') {
    return invalid(input, BROADBAND_RULE_ERROR_CODES.STATUS_TRANSITION_INVALID);
  }
  return transitioned('CANCELLED', paymentMethod);
}
