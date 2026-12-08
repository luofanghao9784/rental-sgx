import { describe, expect, it } from 'vitest';
import { DOOR_LOCK_RULE_ERROR_CODES, resolveDoorLockTransition, type DoorLockAction, type DoorLockStatus } from '../src/door-lock-rules';

// RQ-002 §4.4 / §5.2 门锁状态机：NOT_PROVISIONED →（GRANT）→ ACTIVE →（REVOKE）→ REVOKED →（GRANT）→ ACTIVE。
describe('resolveDoorLockTransition（RQ-002 §4.4 智能门锁开通/收回）', () => {
  it('开通：NOT_PROVISIONED 与 REVOKED 均可推进到 ACTIVE', () => {
    for (const currentStatus of ['NOT_PROVISIONED', 'REVOKED'] as DoorLockStatus[]) {
      expect(resolveDoorLockTransition({ currentStatus, action: 'GRANT' })).toEqual({ ok: true, nextStatus: 'ACTIVE', errorCode: null });
    }
  });

  it('ACTIVE 下重复开通（新幂等键）返回 LOCK_ALREADY_ACTIVE 且状态不变', () => {
    expect(resolveDoorLockTransition({ currentStatus: 'ACTIVE', action: 'GRANT' })).toEqual({
      ok: false,
      nextStatus: 'ACTIVE',
      errorCode: DOOR_LOCK_RULE_ERROR_CODES.ALREADY_ACTIVE,
    });
  });

  it('收回：ACTIVE 可推进到 REVOKED', () => {
    expect(resolveDoorLockTransition({ currentStatus: 'ACTIVE', action: 'REVOKE' })).toEqual({ ok: true, nextStatus: 'REVOKED', errorCode: null });
  });

  it('NOT_PROVISIONED 与 REVOKED 下重复收回返回 LOCK_ALREADY_REVOKED 且状态不变', () => {
    for (const currentStatus of ['NOT_PROVISIONED', 'REVOKED'] as DoorLockStatus[]) {
      expect(resolveDoorLockTransition({ currentStatus, action: 'REVOKE' })).toEqual({
        ok: false,
        nextStatus: currentStatus,
        errorCode: DOOR_LOCK_RULE_ERROR_CODES.ALREADY_REVOKED,
      });
    }
  });

  it('穷举 3 状态 × 2 动作共 6 种组合，成功分支仅 4 条且失败均保持原状态', () => {
    const statuses: DoorLockStatus[] = ['NOT_PROVISIONED', 'ACTIVE', 'REVOKED'];
    const actions: DoorLockAction[] = ['GRANT', 'REVOKE'];
    const expected = new Map<string, boolean>([
      ['NOT_PROVISIONED:GRANT', true],
      ['NOT_PROVISIONED:REVOKE', false],
      ['ACTIVE:GRANT', false],
      ['ACTIVE:REVOKE', true],
      ['REVOKED:GRANT', true],
      ['REVOKED:REVOKE', false],
    ]);
    for (const currentStatus of statuses) {
      for (const action of actions) {
        const result = resolveDoorLockTransition({ currentStatus, action });
        expect(result.ok).toBe(expected.get(`${currentStatus}:${action}`));
        if (!result.ok) expect(result.nextStatus).toBe(currentStatus);
      }
    }
  });
});
