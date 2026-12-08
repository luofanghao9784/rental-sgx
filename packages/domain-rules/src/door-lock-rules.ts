/** RQ-002 §4.4 / §5.2 智能门锁状态机：NOT_PROVISIONED →（GRANT）→ ACTIVE →（REVOKE）→ REVOKED →（GRANT）→ ACTIVE。 */
export type DoorLockStatus = 'NOT_PROVISIONED' | 'ACTIVE' | 'REVOKED';

export type DoorLockAction = 'GRANT' | 'REVOKE';

export const DOOR_LOCK_RULE_ERROR_CODES = {
  /** ACTIVE 下以新幂等键重复开通（对齐 room-actions.ts L136）。 */
  ALREADY_ACTIVE: 'LOCK_ALREADY_ACTIVE',
  /** REVOKED 或 NOT_PROVISIONED 下重复收回。 */
  ALREADY_REVOKED: 'LOCK_ALREADY_REVOKED',
} as const;

export type DoorLockRuleErrorCode = (typeof DOOR_LOCK_RULE_ERROR_CODES)[keyof typeof DOOR_LOCK_RULE_ERROR_CODES];

export interface DoorLockTransitionInput {
  currentStatus: DoorLockStatus;
  action: DoorLockAction;
}

export interface DoorLockTransitionResult {
  ok: boolean;
  nextStatus: DoorLockStatus;
  errorCode: DoorLockRuleErrorCode | null;
}

/** 纯函数判定；失败分支保持原状态并返回 409 错误码（网关调用在 API 层，超时/失败另行映射 504/502）。 */
export function resolveDoorLockTransition(input: DoorLockTransitionInput): DoorLockTransitionResult {
  if (input.action === 'GRANT') {
    if (input.currentStatus === 'ACTIVE') {
      return { ok: false, nextStatus: input.currentStatus, errorCode: DOOR_LOCK_RULE_ERROR_CODES.ALREADY_ACTIVE };
    }
    return { ok: true, nextStatus: 'ACTIVE', errorCode: null };
  }
  if (input.currentStatus === 'NOT_PROVISIONED' || input.currentStatus === 'REVOKED') {
    return { ok: false, nextStatus: input.currentStatus, errorCode: DOOR_LOCK_RULE_ERROR_CODES.ALREADY_REVOKED };
  }
  return { ok: true, nextStatus: 'REVOKED', errorCode: null };
}
