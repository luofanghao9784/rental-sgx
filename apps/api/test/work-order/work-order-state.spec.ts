import { describe, expect, it } from 'vitest';
import { DomainHttpException } from '../../src/common/http-envelope';
import {
  assertJudgementAllowed,
  assertJudgementConsistent,
  assertWorkOrderCompletable,
  assertWorkOrderTransition,
  formatWorkOrderNo,
  normalizeRepairFeeAmount,
} from '../../src/work-order/work-order.state';

function expectDomainError(run: () => void, status: number, code: string): void {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    expect((error as DomainHttpException).getStatus()).toBe(status);
    expect((error as DomainHttpException).errorCode).toBe(code);
    return;
  }
  throw new Error('预期的领域拒绝未抛出');
}

describe('报修工单状态机（RQ-010 §5.2，纯逻辑单测）', () => {
  it('accept 仅允许 PENDING_ACCEPTANCE→IN_PROGRESS，其余状态 409 CONFLICT', () => {
    expect(() => assertWorkOrderTransition('PENDING_ACCEPTANCE', 'ACCEPT')).not.toThrow();
    expectDomainError(() => assertWorkOrderTransition('IN_PROGRESS', 'ACCEPT'), 409, 'CONFLICT');
    expectDomainError(() => assertWorkOrderTransition('COMPLETED', 'ACCEPT'), 409, 'CONFLICT');
  });

  it('judge 仅允许 IN_PROGRESS，PENDING/COMPLETED 均 409 CONFLICT', () => {
    expect(() => assertJudgementAllowed('IN_PROGRESS')).not.toThrow();
    expectDomainError(() => assertJudgementAllowed('PENDING_ACCEPTANCE'), 409, 'CONFLICT');
    expectDomainError(() => assertJudgementAllowed('COMPLETED'), 409, 'CONFLICT');
  });

  it('complete 仅允许 IN_PROGRESS，且责任方未判定时 400 RESPONSIBILITY_REQUIRED', () => {
    expect(() => assertWorkOrderTransition('IN_PROGRESS', 'COMPLETE')).not.toThrow();
    expectDomainError(() => assertWorkOrderTransition('PENDING_ACCEPTANCE', 'COMPLETE'), 409, 'CONFLICT');
    expectDomainError(() => assertWorkOrderTransition('COMPLETED', 'COMPLETE'), 409, 'CONFLICT');
    expectDomainError(() => assertWorkOrderCompletable('IN_PROGRESS', null), 400, 'RESPONSIBILITY_REQUIRED');
    expect(() => assertWorkOrderCompletable('IN_PROGRESS', 'TENANT_LIABILITY')).not.toThrow();
    expect(() => assertWorkOrderCompletable('IN_PROGRESS', 'LANDLORD_LIABILITY')).not.toThrow();
  });

  it('维修费金额按 Decimal(14,2) ROUND_HALF_UP 收敛，负数/非法返回 400 INVALID_AMOUNT', () => {
    expect(normalizeRepairFeeAmount(null)).toBeNull();
    expect(normalizeRepairFeeAmount(undefined)).toBeNull();
    expect(normalizeRepairFeeAmount('0')).toBe('0.00');
    expect(normalizeRepairFeeAmount('100.005')).toBe('100.01');
    expect(normalizeRepairFeeAmount('88.50')).toBe('88.50');
    expectDomainError(() => normalizeRepairFeeAmount('-1.00'), 400, 'INVALID_AMOUNT');
    expectDomainError(() => normalizeRepairFeeAmount('abc'), 400, 'INVALID_AMOUNT');
    expectDomainError(() => normalizeRepairFeeAmount(''), 400, 'INVALID_AMOUNT');
  });

  it('工单编号按 Asia/Shanghai 自然日生成且带 8 位大写十六进制随机段', () => {
    expect(formatWorkOrderNo(new Date('2026-12-08T03:00:00.000Z'), 'a1b2c3d4')).toBe('WO-20261208-A1B2C3D4');
    expect(formatWorkOrderNo(new Date('2026-12-08T17:30:00.000Z'), '00112233')).toBe('WO-20261209-00112233');
    expect(/^WO-\d{8}-[0-9A-F]{8}$/.test(formatWorkOrderNo(new Date('2026-12-08T03:00:00.000Z'), 'deadbeef'))).toBe(true);
  });

  it('已判定工单的重复判定：三元组一致视为幂等回放，任一项不一致 409 CONFLICT', () => {
    const existing = { responsibilityType: 'TENANT_LIABILITY' as const, responsibilityReason: '测试-勿用-租客使用不当', repairFeeAmount: '100.00' };
    expect(() => assertJudgementConsistent(existing, { ...existing })).not.toThrow();
    expectDomainError(() => assertJudgementConsistent(existing, { ...existing, responsibilityReason: '测试-勿用-另一原因' }), 409, 'CONFLICT');
    expectDomainError(() => assertJudgementConsistent(existing, { ...existing, repairFeeAmount: null }), 409, 'CONFLICT');
    expectDomainError(() => assertJudgementConsistent(existing, { ...existing, responsibilityType: 'LANDLORD_LIABILITY' }), 409, 'CONFLICT');
  });
});
