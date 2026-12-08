'use client';

import React from 'react';
import { compareMoney } from '@sgx/domain-rules/money';
import { computeAuditMoneyDelta, formatAuditShanghaiTime, formatMaskedOperator } from '@/lib/rbac-and-notifications';

export interface AuditTimelineEntry {
  id: string;
  occurredAt: string;
  actorName: string;
  actionCode: string;
  actionLabel?: string;
  resourceType: string;
  resourceId: string;
  outcome: 'SUCCESS' | 'FAILURE';
  beforeSummary?: string | null;
  afterSummary?: string | null;
  amountBefore?: string | null;
  amountAfter?: string | null;
  deltaAmount?: string | null;
  reason?: string | null;
}

export function AuditTimeline({ entries, emptyText = '暂无审计记录' }: { entries: readonly AuditTimelineEntry[]; emptyText?: string }) {
  if (entries.length === 0) return <p className="py-6 text-center text-[12px] text-mw-ink3">{emptyText}</p>;

  return (
    <ol className="space-y-3" data-testid="audit-timeline">
      {entries.map((entry) => {
        const delta = entry.deltaAmount ?? (entry.amountBefore != null && entry.amountAfter != null ? computeAuditMoneyDelta(entry.amountBefore, entry.amountAfter) : null);
        const deltaPrefix = delta && compareMoney(delta, '0.00') > 0 ? '+' : '';
        return (
          <li key={entry.id} data-testid={`audit-entry-${entry.id}`} className="relative rounded-mw-md border border-mw-border bg-white p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-[12.5px] font-semibold text-mw-ink">{entry.actionLabel ?? entry.actionCode}</span>
                <span className="rounded bg-mw-surfaceMuted px-1.5 py-0.5 text-[10.5px] text-mw-ink2">{entry.outcome === 'SUCCESS' ? '成功' : '失败'}</span>
              </div>
              <time className="text-[11px] tabular-nums text-mw-ink3">{formatAuditShanghaiTime(entry.occurredAt)}</time>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-mw-ink2">
              <span>操作人：{formatMaskedOperator(entry.actorName)}</span>
              <span>对象：{entry.resourceType} / {entry.resourceId}</span>
              {delta !== null && <span className="font-medium tabular-nums text-mw-ink">金额差：{deltaPrefix}{delta} 元</span>}
            </div>
            {(entry.beforeSummary || entry.afterSummary) && (
              <div className="mt-2 grid gap-1.5 rounded bg-mw-surfaceSubtle p-2 text-[11px] text-mw-ink2 sm:grid-cols-2">
                <div>改前：{entry.beforeSummary ?? '—'}</div>
                <div>改后：{entry.afterSummary ?? '—'}</div>
              </div>
            )}
            {entry.reason && <p className="mt-1.5 text-[11px] text-mw-ink3">备注：{entry.reason}</p>}
          </li>
        );
      })}
    </ol>
  );
}
