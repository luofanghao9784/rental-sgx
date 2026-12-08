import { describe, expect, it } from 'vitest';
import {
  BROADBAND_RULE_ERROR_CODES,
  resolveBroadbandTransition,
  type BroadbandAction,
  type BroadbandStatus,
} from '../src/broadband-rules';

const decide = (currentStatus: BroadbandStatus, action: BroadbandAction, paymentMethod?: 'UNIFIED' | 'TENANT_SELF' | null) =>
  resolveBroadbandTransition({ currentStatus, action, paymentMethod });

describe('宽带状态机（RQ-002 §4.4 / §5.2）', () => {
  it('NOT_OPENED 选择缴费方式后 OPEN → ACTIVE 并记录缴费方式', () => {
    expect(decide('NOT_OPENED', 'OPEN', 'UNIFIED')).toEqual({ ok: true, nextStatus: 'ACTIVE', paymentMethod: 'UNIFIED', errorCode: null });
    expect(decide('NOT_OPENED', 'OPEN', 'TENANT_SELF')).toEqual({ ok: true, nextStatus: 'ACTIVE', paymentMethod: 'TENANT_SELF', errorCode: null });
  });

  it('OPEN 缺缴费方式 → 400 BROADBAND_PAYMENT_METHOD_REQUIRED 且不改变状态', () => {
    for (const currentStatus of ['NOT_OPENED', 'SUSPENDED', 'CANCELLED'] as const) {
      expect(decide(currentStatus, 'OPEN')).toEqual({
        ok: false,
        nextStatus: currentStatus,
        paymentMethod: null,
        errorCode: BROADBAND_RULE_ERROR_CODES.PAYMENT_METHOD_REQUIRED,
      });
    }
  });

  it('ACTIVE 重复 OPEN → 409 BROADBAND_ALREADY_ACTIVE（优先于缴费方式校验）', () => {
    expect(decide('ACTIVE', 'OPEN').errorCode).toBe(BROADBAND_RULE_ERROR_CODES.ALREADY_ACTIVE);
    expect(decide('ACTIVE', 'OPEN', 'UNIFIED')).toEqual({
      ok: false,
      nextStatus: 'ACTIVE',
      paymentMethod: 'UNIFIED',
      errorCode: BROADBAND_RULE_ERROR_CODES.ALREADY_ACTIVE,
    });
  });

  it('ACTIVE → SUSPEND → SUSPENDED；SUSPENDED → OPEN 恢复 ACTIVE 并可更新缴费方式', () => {
    expect(decide('ACTIVE', 'SUSPEND', 'UNIFIED')).toEqual({ ok: true, nextStatus: 'SUSPENDED', paymentMethod: 'UNIFIED', errorCode: null });
    expect(decide('SUSPENDED', 'OPEN', 'TENANT_SELF')).toEqual({ ok: true, nextStatus: 'ACTIVE', paymentMethod: 'TENANT_SELF', errorCode: null });
  });

  it('ACTIVE/SUSPENDED → CANCEL → CANCELLED；CANCELLED 可重新 OPEN', () => {
    expect(decide('ACTIVE', 'CANCEL', 'UNIFIED')).toEqual({ ok: true, nextStatus: 'CANCELLED', paymentMethod: 'UNIFIED', errorCode: null });
    expect(decide('SUSPENDED', 'CANCEL', 'TENANT_SELF')).toEqual({ ok: true, nextStatus: 'CANCELLED', paymentMethod: 'TENANT_SELF', errorCode: null });
    expect(decide('CANCELLED', 'OPEN', 'UNIFIED')).toEqual({ ok: true, nextStatus: 'ACTIVE', paymentMethod: 'UNIFIED', errorCode: null });
  });

  it('其余非法边统一 BROADBAND_STATUS_TRANSITION_INVALID 且状态不变', () => {
    const invalidEdges: ReadonlyArray<readonly [BroadbandStatus, BroadbandAction]> = [
      ['NOT_OPENED', 'SUSPEND'],
      ['NOT_OPENED', 'CANCEL'],
      ['SUSPENDED', 'SUSPEND'],
      ['CANCELLED', 'SUSPEND'],
      ['CANCELLED', 'CANCEL'],
    ];
    for (const [currentStatus, action] of invalidEdges) {
      expect(decide(currentStatus, action)).toEqual({
        ok: false,
        nextStatus: currentStatus,
        paymentMethod: null,
        errorCode: BROADBAND_RULE_ERROR_CODES.STATUS_TRANSITION_INVALID,
      });
    }
  });
});
