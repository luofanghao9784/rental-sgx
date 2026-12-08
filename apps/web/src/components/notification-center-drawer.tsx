'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bell, CheckCircle2, X } from 'lucide-react';
import { apiRequest, ApiClientError } from '@/lib/api';
import {
  acknowledgeNotificationAlert, canPerformOperation, formatAuditShanghaiTime,
  getNotificationStatusMeta, getNotificationTypeLabel, type NotificationType,
} from '@/lib/rbac-and-notifications';
import { isPrototypeMode, useAuth } from './auth-provider';

export interface NotificationCenterItem {
  id: string; type: NotificationType | string; status: string; targetLabel: string;
  occurredAt: string; channel: string; retryCount: number; version: number; reasonCode?: string | null;
}

const PROTOTYPE_NOTIFICATIONS: NotificationCenterItem[] = [
  { id: '测试-勿用-告警-001', type: 'RENT_OVERDUE_DAILY', status: 'OPEN', targetLabel: '测试-勿用-1号楼 201 室 · 逾期第 11 天', occurredAt: '2026-12-08T01:30:00Z', channel: 'IN_APP_TODO', retryCount: 3, version: 1, reasonCode: 'CHANNEL_TIMEOUT' },
  { id: '测试-勿用-通知-002', type: 'METER_LOW_BALANCE', status: 'CANCELLED', targetLabel: '测试-勿用-1号楼 305 室 · 充值后已停止', occurredAt: '2026-12-08T00:15:00Z', channel: 'SMS', retryCount: 1, version: 2 },
  { id: '测试-勿用-通知-003', type: 'DEPOSIT_REFUND_DUE', status: 'DELIVERED', targetLabel: '测试-勿用-2号楼 102 室 · 验房后 7 天内', occurredAt: '2026-12-07T16:00:00Z', channel: 'IN_APP_TODO', retryCount: 0, version: 1 },
];

const FILTERS = [
  { key: 'ALL', label: '全部' }, { key: 'OPEN', label: '待处理告警' },
  { key: 'ACKNOWLEDGED', label: '已确认' }, { key: 'CANCELLED', label: '已自动停止' },
] as const;

export function NotificationCenterDrawer() {
  const { profile } = useAuth();
  const prototype = isPrototypeMode();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<string>('ALL');
  const [items, setItems] = useState<NotificationCenterItem[]>(prototype ? PROTOTYPE_NOTIFICATIONS : []);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const canAck = canPerformOperation(profile?.permissions, 'notification:ack_alert');
  const openCount = useMemo(() => items.filter((item) => item.status === 'OPEN').length, [items]);
  const filtered = useMemo(() => (filter === 'ALL' ? items : items.filter((item) => item.status === filter)), [items, filter]);

  useEffect(() => {
    if (!open || prototype || !profile) return;
    let active = true;
    apiRequest<{ items?: NotificationCenterItem[] }>('/api/v1/notifications/alerts')
      .then((res) => { if (active && Array.isArray(res.data?.items)) setItems(res.data.items); })
      .catch((err) => { if (active) setErrorMsg(err instanceof ApiClientError ? err.message : '加载通知失败'); });
    return () => { active = false; };
  }, [open, prototype, profile]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open]);

  async function handleAck(item: NotificationCenterItem) {
    if (!canAck || busyId) return;
    setErrorMsg(null);
    setBusyId(item.id);
    try {
      const next = prototype
        ? { status: 'ACKNOWLEDGED', version: item.version + 1 }
        : await acknowledgeNotificationAlert(item.id, { expectedVersion: item.version });
      setItems((prev) => prev.map((r) => (r.id === item.id ? { ...r, status: next.status, version: next.version } : r)));
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : '告警确认失败，请刷新后重试');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label="打开通知中心" data-testid="notification-bell-button" className="mw-btn mw-btn-ghost relative h-8 w-8 px-0">
        <Bell className="h-4 w-4 text-mw-ink2" />
        {openCount > 0 && (
          <span data-testid="notification-bell-badge" className="absolute right-0.5 top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-600 px-1 text-[11px] font-semibold leading-none text-white tabular-nums">{openCount}</span>
        )}
      </button>

      {open && typeof document !== 'undefined'
        ? createPortal(
          <div className="fixed inset-0 z-[60] flex justify-end">
            <button
              type="button"
              aria-label="关闭通知中心"
              data-testid="notification-drawer-backdrop"
              onClick={() => setOpen(false)}
              className="mw-modal-backdrop absolute inset-0"
            />
            <div className="relative z-10 flex h-full w-[380px] max-w-[92vw] flex-col border-l border-mw-border bg-white shadow-xl">
              <aside role="dialog" aria-modal="true" aria-label="通知中心" data-testid="notification-center-drawer" className="flex h-full w-full flex-col">
            <header className="flex h-14 shrink-0 items-center justify-between border-b border-mw-border px-4">
              <div className="flex items-center gap-2">
                <h2 className="text-[14.5px] font-semibold text-mw-ink">通知与告警中心</h2>
                <span className="rounded-full bg-mw-surfaceMuted px-2 py-0.5 text-[12px] tabular-nums text-mw-ink2">{filtered.length}</span>
              </div>
              <button type="button" aria-label="关闭通知中心" onClick={() => setOpen(false)} className="mw-btn mw-btn-ghost h-8 w-8 px-0"><X className="h-4 w-4" /></button>
            </header>

            <div className="flex shrink-0 gap-1.5 border-b border-mw-line bg-mw-surfaceSubtle px-4 py-2">
              {FILTERS.map((opt) => (
                <button key={opt.key} type="button" onClick={() => setFilter(opt.key)} className={`rounded-[6px] px-2.5 py-1 text-[12px] transition ${filter === opt.key ? 'bg-mw-selectedBg font-semibold text-mw-cobalt' : 'text-mw-ink2 hover:bg-mw-surfaceMuted'}`}>{opt.label}</button>
              ))}
            </div>

            <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-4">
              {errorMsg && <p className="rounded border border-red-200 bg-red-50 px-3 py-2 text-[12.5px] text-red-700">{errorMsg}</p>}
              {filtered.length === 0 ? (
                <p className="py-8 text-center text-[12.5px] text-mw-ink3">暂无符合条件的通知或告警</p>
              ) : filtered.map((item) => (
                <div key={item.id} data-testid={`notification-item-${item.id}`} className="rounded-mw-md border border-mw-border bg-white p-3">
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-[13px] font-medium text-mw-ink">{getNotificationTypeLabel(item.type)}</span>
                    <span className="shrink-0 rounded bg-mw-surfaceMuted px-1.5 py-0.5 text-[11.5px] text-mw-ink2">{getNotificationStatusMeta(item.status).label}</span>
                  </div>
                  <p className="mt-1 text-[12.5px] text-mw-ink2">{item.targetLabel}</p>
                  <div className="mt-2 flex items-center justify-between text-[12px] text-mw-ink3">
                    <span className="tabular-nums">{formatAuditShanghaiTime(item.occurredAt)}</span>
                    <span>重试 {item.retryCount} 次</span>
                  </div>
                  {item.status === 'OPEN' && canAck && (
                    <div className="mt-2 flex justify-end">
                      <button type="button" disabled={busyId === item.id} onClick={() => handleAck(item)} className="mw-btn mw-btn-outline h-7 px-2.5 text-[12px]">
                        <CheckCircle2 className="h-3.5 w-3.5 text-mw-cobalt" />
                        {busyId === item.id ? '确认中…' : '确认告警'}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
              </aside>
            </div>
          </div>,
          document.body,
        )
        : null}
    </>
  );
}
