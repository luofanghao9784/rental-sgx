'use client';

import { formatShanghaiTimestamp } from '@sgx/domain-rules/clock';
import { isMaskedPlaceholder } from '@sgx/domain-rules/masked-placeholder';
import { maskName } from '@sgx/domain-rules/masking';
import { subMoney, type DecimalInput } from '@sgx/domain-rules/money';
import { apiRequest, generateIdempotencyKey, IDEMPOTENCY_KEY_MIN_LENGTH, type ApiSuccessEnvelope } from './api';

export type OperationDecisionStatus = 'ALLOW' | 'DENY' | 'PENDING';

/** P-01 / P-03 / P-04 未拍板操作码保守兜底，不硬编码未确认角色。 */
export const PENDING_OPERATION_CODES: ReadonlySet<string> = new Set([
  'pricing:write', 'tenant:final_review', 'paper_contract:manage', 'billing:waive',
  'entrust:report_export', 'document:view_original', 'staff:manage',
  'audit:read', 'audit:read_global', 'audit:export', 'audit:verify',
  'notification:trigger_manual', 'notification:read', 'notification:read_global', 'notification:ack_alert',
]);

export function canPerformOperation(
  permissions: readonly string[] | undefined | null,
  operationCode: string,
  options?: { allowWildcard?: boolean },
): boolean {
  if (!permissions || permissions.length === 0) return false;
  if (permissions.includes(operationCode)) return true;
  if (permissions.includes('*')) return options?.allowWildcard !== false;
  return false;
}

export function getOperationDecisionStatus(
  permissions: readonly string[] | undefined | null,
  operationCode: string,
): OperationDecisionStatus {
  if (canPerformOperation(permissions, operationCode)) return 'ALLOW';
  return PENDING_OPERATION_CODES.has(operationCode) ? 'PENDING' : 'DENY';
}

export type NotificationType =
  | 'RENT_PRE_DUE' | 'RENT_OVERDUE_DAILY' | 'METER_LOW_BALANCE' | 'METER_DEPLETED_POWER_OFF'
  | 'CONTRACT_EXPIRING_RENEWAL' | 'CHECKOUT_ADVANCE_NOTICE' | 'DEPOSIT_REFUND_DUE'
  | 'DEPOSIT_REPLENISH_DUE' | 'HOUSING_FILING_UNREGISTERED';

export const NOTIFICATION_TYPE_LABELS: Record<NotificationType, string> = {
  RENT_PRE_DUE: '交租日前提醒',
  RENT_OVERDUE_DAILY: '逾期每日催缴',
  METER_LOW_BALANCE: '电费低余额提醒',
  METER_DEPLETED_POWER_OFF: '电费耗尽断电',
  CONTRACT_EXPIRING_RENEWAL: '合同到期续租提醒',
  CHECKOUT_ADVANCE_NOTICE: '退租提前量提醒',
  DEPOSIT_REFUND_DUE: '押金 7 天退款提醒',
  DEPOSIT_REPLENISH_DUE: '押金 5 日补足提醒',
  HOUSING_FILING_UNREGISTERED: '住建备案未录入提醒',
};

export function getNotificationTypeLabel(type: string): string {
  return NOTIFICATION_TYPE_LABELS[type as NotificationType] ?? type;
}

export interface NotificationStatusMeta { label: string; tone: 'info' | 'success' | 'warning' | 'danger' | 'muted' }

const STATUS_META_MAP: Record<string, NotificationStatusMeta> = {
  OPEN: { label: '待处理告警', tone: 'danger' },
  ACKNOWLEDGED: { label: '已确认', tone: 'info' },
  RESOLVED: { label: '已恢复关闭', tone: 'success' },
  PENDING: { label: '待发送', tone: 'muted' },
  SENDING: { label: '发送中', tone: 'info' },
  DELIVERED: { label: '已送达', tone: 'success' },
  FAILED_RETRYING: { label: '失败待重试', tone: 'warning' },
  DEAD_LETTER: { label: '重试超限告警', tone: 'danger' },
  CANCELLED: { label: '已自动停止（状态恢复）', tone: 'muted' },
};

export function getNotificationStatusMeta(status: string): NotificationStatusMeta {
  return STATUS_META_MAP[status] ?? { label: status, tone: 'muted' };
}

export function ensureIdempotencyKey(key?: string): string {
  if (key === undefined) return generateIdempotencyKey();
  const trimmed = key.trim();
  if (trimmed.length < IDEMPOTENCY_KEY_MIN_LENGTH) {
    throw new Error(`幂等键长度不能少于 ${IDEMPOTENCY_KEY_MIN_LENGTH} 个字符`);
  }
  return trimmed;
}

export interface AlertAckResult { alertId: string; status: string; version: number }
export type AlertAckRequester = (
  path: string,
  options: { method?: 'PATCH'; body?: unknown; withIdempotency?: boolean },
) => Promise<ApiSuccessEnvelope<AlertAckResult>>;

export async function acknowledgeNotificationAlert(
  alertId: string,
  input: { expectedVersion: number; note?: string; idempotencyKey?: string },
  requester: AlertAckRequester = apiRequest,
): Promise<AlertAckResult> {
  ensureIdempotencyKey(input.idempotencyKey);
  const res = await requester(`/api/v1/notifications/alerts/${encodeURIComponent(alertId)}/ack`, {
    method: 'PATCH', body: { expectedVersion: input.expectedVersion, note: input.note }, withIdempotency: true,
  });
  return res.data;
}

export function formatAuditShanghaiTime(isoTimestamp: string): string {
  const ms = Date.parse(isoTimestamp);
  return Number.isFinite(ms) ? `${formatShanghaiTimestamp(new Date(ms)).slice(0, 19).replace('T', ' ')} (+08:00)` : isoTimestamp;
}

export function formatMaskedOperator(name: string | null | undefined): string {
  if (!name) return '—';
  return name === 'SYSTEM_JOB' || isMaskedPlaceholder(name) ? name : maskName(name);
}

export function computeAuditMoneyDelta(amountBefore: DecimalInput, amountAfter: DecimalInput): string {
  return subMoney(amountAfter, amountBefore);
}
