import { randomUUID } from 'node:crypto';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { isMaskedPlaceholder } from '@sgx/domain-rules/masked-placeholder';
import { describe, expect, it } from 'vitest';
import { assertNoSensitivePayload, computeDedupKey, evaluateSnapshot, type NotificationScanSnapshot } from '../../src/notification/notification.rules';

const projectId = randomUUID();
const roomId = randomUUID();

const baseSnapshot = (): NotificationScanSnapshot => ({
  rentBills: [
    { id: 'b-pre', projectId, roomId, dueDate: '2026-12-11', unpaidAmount: '3600.00', status: 'UNPAID', contractTerminated: false, tenantId: 't-1', tenantName: '测试-勿用-张三', leasingStaffId: 'l-1', leasingStaffName: '测试-勿用-李四' },
    { id: 'b-od', projectId, roomId, dueDate: '2026-11-28', unpaidAmount: '3600.00', status: 'UNPAID', contractTerminated: false, tenantId: 't-2', tenantName: '测试-勿用-王五', leasingStaffId: 'l-1', leasingStaffName: '测试-勿用-李四' },
  ],
  meters: [
    { meterId: 'm-1999', projectId, roomId, balanceYuan: '19.99', tenantId: 't-1', tenantName: '测试-勿用-张三', checkoutClosed: false },
    { meterId: 'm-2000', projectId, roomId, balanceYuan: '20.00', tenantId: 't-2', tenantName: '测试-勿用-王五', checkoutClosed: false },
    { meterId: 'm-0', projectId, roomId, balanceYuan: '0.00', tenantId: 't-3', tenantName: '测试-勿用-赵六', checkoutClosed: false },
  ],
  contracts: [
    { id: 'c-1', projectId, roomId, signedDate: '2026-12-01', endDate: '2026-12-09', status: 'ACTIVE', renewed: false, checkoutInitiated: false, filingStatus: 'PENDING', leasingStaffId: 'l-1', leasingStaffName: '测试-勿用-李四' },
  ],
  checkouts: [
    { id: 'ch-1', projectId, roomId, contractEndDate: '2026-12-20', applyDate: '2026-12-08', inspectedDate: '2026-12-02', isRoomSwap: false, refundStatus: 'PENDING', status: 'OPEN', leasingStaffId: 'l-1', leasingStaffName: '测试-勿用-李四', financeStaffId: 'f-1', financeStaffName: '测试-勿用-财务' },
  ],
  deposits: [
    { id: 'd-1', projectId, roomId, deductedDate: '2026-12-05', currentAmount: '600.00', agreedAmount: '1000.00', contractTerminated: false, tenantId: 't-1', tenantName: '测试-勿用-张三' },
  ],
});

describe('P-04 通知规则纯函数（9 类触发、Decimal 边界、跨零点与脱敏守卫）', () => {
  it('覆盖全部 9 类提醒与 Decimal(14,2) 阈值', () => {
    const { candidates, activeTargetKeys } = evaluateSnapshot(baseSnapshot(), '2026-12-08');
    expect(candidates).toHaveLength(9);
    expect(new Set(candidates.map((c) => c.type)).size).toBe(9);
    expect(activeTargetKeys.size).toBe(9);
    expect(candidates.some((c) => c.targetId === 'm-2000')).toBe(false);
    const od = candidates.find((c) => c.type === 'RENT_OVERDUE_DAILY');
    expect(od?.summary.canTerminate).toBe('true');
    for (const c of candidates) expect(isMaskedPlaceholder(c.recipientNameMasked)).toBe(true);
  });

  it('跨零点 Asia/Shanghai 窗口与 dedupKey 确定性', () => {
    const c1 = createFixedClock('2026-12-07T15:59:59Z');
    const c2 = createFixedClock('2026-12-07T16:00:00Z');
    expect(c1.todayIso()).toBe('2026-12-07');
    expect(c2.todayIso()).toBe('2026-12-08');
    const k1 = computeDedupKey('RENT_PRE_DUE', 'RENT_BILL', 'b-1', c1.todayIso(), 'IN_APP_TODO');
    const k2 = computeDedupKey('RENT_PRE_DUE', 'RENT_BILL', 'b-1', c2.todayIso(), 'IN_APP_TODO');
    expect(k1).not.toBe(k2);
    expect(computeDedupKey('RENT_PRE_DUE', 'RENT_BILL', 'b-1', '2026-12-08', 'IN_APP_TODO')).toBe(k2);
  });

  it('assertNoSensitivePayload 拦截明文手机号、证件号与密钥', () => {
    expect(() => assertNoSensitivePayload({ phone: '13800138000' })).toThrow('通知摘要禁止包含明文手机号、证件号或密钥');
    expect(() => assertNoSensitivePayload({ idCard: '110101199001011234' })).toThrow('通知摘要禁止包含明文手机号、证件号或密钥');
    expect(() => assertNoSensitivePayload({ token: 'Bearer abc.def.ghi' })).toThrow('通知摘要禁止包含明文手机号、证件号或密钥');
  });
});
