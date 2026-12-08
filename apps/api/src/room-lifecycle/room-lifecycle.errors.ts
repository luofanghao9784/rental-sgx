import { RoomLifecycleError, type RoomLifecycleErrorCode } from '@sgx/domain-rules/room-lifecycle';
import { DomainHttpException } from '../common/http-envelope';

/** RQ-004 §6.2：领域错误码到 HTTP 状态的唯一映射（409 冲突优先于 400 校验）。 */
export const ROOM_LIFECYCLE_ERROR_STATUS: Readonly<Record<RoomLifecycleErrorCode, 400 | 409>> = {
  ROOM_STATUS_TRANSITION_INVALID: 409,
  DEPOSIT_ALREADY_PAID: 409,
  DEPOSIT_OFFSET_MODE_REQUIRED: 400,
  DEPOSIT_ALREADY_OFFSET: 409,
  RENEWAL_TOO_EARLY: 409,
  CONTRACT_EXPIRED: 409,
  DEPOSIT_ALREADY_REFUNDED: 409,
  RENEWAL_RENT_CHANGE_NOT_ALLOWED: 400,
  EXCHANGE_REASON_REQUIRED: 400,
  EXCHANGE_FEE_MUST_BE_ZERO: 400,
  EXCHANGE_NOT_ALLOWED: 409,
};

/** 交接单专属校验错误（Spec §6.2，不在纯领域规则内，由 Service 直接抛出）。 */
export const HANDOVER_ERROR_STATUS = {
  HANDOVER_LIST_EMPTY: 400,
  METER_READING_REQUIRED: 400,
  HANDOVER_ALREADY_SIGNED: 409,
} as const;

export type HandoverErrorCode = keyof typeof HANDOVER_ERROR_STATUS;
export type RoomLifecycleApiErrorCode = RoomLifecycleErrorCode | HandoverErrorCode;

export function roomLifecycleHttpError(code: RoomLifecycleApiErrorCode, message: string): DomainHttpException {
  const status = code in HANDOVER_ERROR_STATUS
    ? HANDOVER_ERROR_STATUS[code as HandoverErrorCode]
    : ROOM_LIFECYCLE_ERROR_STATUS[code as RoomLifecycleErrorCode];
  return new DomainHttpException(status, code, message);
}

/**
 * Service catch 统一出口：领域错误转统一响应异常；已是 DomainHttpException 或未知异常原样抛出，
 * 保证审计/事务层看到的失败语义不变。
 */
export function throwRoomLifecycleException(error: unknown): never {
  if (error instanceof DomainHttpException) throw error;
  if (error instanceof RoomLifecycleError) {
    throw new DomainHttpException(ROOM_LIFECYCLE_ERROR_STATUS[error.code], error.code, error.message);
  }
  throw error;
}