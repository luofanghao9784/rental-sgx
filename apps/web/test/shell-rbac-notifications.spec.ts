import { describe, expect, it } from 'vitest';
import {
  acknowledgeNotificationAlert, canPerformOperation, computeAuditMoneyDelta, ensureIdempotencyKey,
  formatAuditShanghaiTime, formatMaskedOperator, getNotificationStatusMeta, getNotificationTypeLabel,
  getOperationDecisionStatus, NOTIFICATION_TYPE_LABELS,
} from '../src/lib/rbac-and-notifications';

describe('线 D：RBAC 权限判定与未拍板操作码兜底（P-01）', () => {
  it('已授权操作码放行，未授权或未拍板操作码保守拒绝', () => {
    const permissions = ['room:read', 'billing:collect'];
    expect(canPerformOperation(permissions, 'room:read')).toBe(true);
    expect(canPerformOperation(permissions, 'billing:collect')).toBe(true);
    expect(canPerformOperation(permissions, 'billing:waive')).toBe(false);
    expect(canPerformOperation(permissions, 'notification:ack_alert')).toBe(false);
    expect(canPerformOperation([], 'room:read')).toBe(false);
    expect(canPerformOperation(undefined, 'room:read')).toBe(false);
  });

  it('决策状态区分 ALLOW / PENDING / DENY', () => {
    const permissions = ['room:read'];
    expect(getOperationDecisionStatus(permissions, 'room:read')).toBe('ALLOW');
    expect(getOperationDecisionStatus(permissions, 'notification:ack_alert')).toBe('PENDING');
    expect(getOperationDecisionStatus(permissions, 'room:write')).toBe('DENY');
    expect(getOperationDecisionStatus(['*'], 'room:write')).toBe('ALLOW');
  });
});

describe('线 D：P-04 9 类提醒标签与状态恢复展示', () => {
  it('覆盖全部 9 类提醒中文标签', () => {
    expect(Object.keys(NOTIFICATION_TYPE_LABELS)).toHaveLength(9);
    expect(getNotificationTypeLabel('RENT_PRE_DUE')).toBe('交租日前提醒');
    expect(getNotificationTypeLabel('RENT_OVERDUE_DAILY')).toBe('逾期每日催缴');
    expect(getNotificationTypeLabel('METER_LOW_BALANCE')).toBe('电费低余额提醒');
    expect(getNotificationTypeLabel('METER_DEPLETED_POWER_OFF')).toBe('电费耗尽断电');
    expect(getNotificationTypeLabel('CONTRACT_EXPIRING_RENEWAL')).toBe('合同到期续租提醒');
    expect(getNotificationTypeLabel('CHECKOUT_ADVANCE_NOTICE')).toBe('退租提前量提醒');
    expect(getNotificationTypeLabel('DEPOSIT_REFUND_DUE')).toBe('押金 7 天退款提醒');
    expect(getNotificationTypeLabel('DEPOSIT_REPLENISH_DUE')).toBe('押金 5 日补足提醒');
    expect(getNotificationTypeLabel('HOUSING_FILING_UNREGISTERED')).toBe('住建备案未录入提醒');
  });

  it('状态恢复 CANCELLED 与告警状态标签准确', () => {
    expect(getNotificationStatusMeta('CANCELLED')).toMatchObject({ label: '已自动停止（状态恢复）', tone: 'muted' });
    expect(getNotificationStatusMeta('DEAD_LETTER')).toMatchObject({ label: '重试超限告警', tone: 'danger' });
    expect(getNotificationStatusMeta('ACKNOWLEDGED')).toMatchObject({ label: '已确认', tone: 'info' });
  });
});

describe('线 D：>=16 位幂等键与 CAS 告警确认', () => {
  it('校验短幂等键并自动生成合法长度幂等键', () => {
    expect(ensureIdempotencyKey().length >= 16).toBe(true);
    expect(ensureIdempotencyKey('idem-key-0123456789')).toBe('idem-key-0123456789');
    expect(() => ensureIdempotencyKey('short-key')).toThrow('幂等键长度不能少于 16 个字符');
  });

  it('告警确认请求携带 expectedVersion 与 >=16 位幂等键', async () => {
    const calls: Array<{ path: string; method: string; body: unknown; withIdempotency: boolean }> = [];
    const result = await acknowledgeNotificationAlert(
      '测试-勿用-告警-001',
      { expectedVersion: 2, note: '测试-勿用-已核实', idempotencyKey: 'idem-alert-ack-0001' },
      async (path, options) => {
        calls.push({ path, method: options.method ?? 'GET', body: options.body, withIdempotency: Boolean(options.withIdempotency) });
        return {
          success: true,
          data: { alertId: '测试-勿用-告警-001', status: 'ACKNOWLEDGED', version: 3 },
          meta: { requestId: 'req-1', timestamp: '2026-12-08T00:00:00Z', pagination: null },
        };
      },
    );
    expect(calls).toEqual([{
      path: '/api/v1/notifications/alerts/%E6%B5%8B%E8%AF%95-%E5%8B%BF%E7%94%A8-%E5%91%8A%E8%AD%A6-001/ack',
      method: 'PATCH', body: { expectedVersion: 2, note: '测试-勿用-已核实' }, withIdempotency: true,
    }]);
    expect(result).toEqual({ alertId: '测试-勿用-告警-001', status: 'ACKNOWLEDGED', version: 3 });
  });
});

describe('线 D：审计时间轴纯函数（Asia/Shanghai、脱敏与 Decimal 金额差）', () => {
  it('按 Asia/Shanghai 转换跨零点时间戳', () => {
    expect(formatAuditShanghaiTime('2026-12-07T15:59:59Z')).toBe('2026-12-07 23:59:59 (+08:00)');
    expect(formatAuditShanghaiTime('2026-12-07T16:00:00Z')).toBe('2026-12-08 00:00:00 (+08:00)');
  });

  it('操作人姓名统一脱敏且不重复改写已脱敏占位', () => {
    expect(formatMaskedOperator('张三')).toBe('张*');
    expect(formatMaskedOperator('李**')).toBe('李**');
    expect(formatMaskedOperator('SYSTEM_JOB')).toBe('SYSTEM_JOB');
  });

  it('Decimal(14,2) 金额差保留正负号与 ROUND_HALF_UP', () => {
    expect(computeAuditMoneyDelta('120.00', '0.00')).toBe('-120.00');
    expect(computeAuditMoneyDelta('0.00', '1200.005')).toBe('1200.01');
    expect(computeAuditMoneyDelta('500.00', '500.00')).toBe('0.00');
  });
});
