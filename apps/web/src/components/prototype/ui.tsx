'use client';

import React from 'react';
import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
import { formatMoney, formatYuan } from '@/prototype/format';
import { usePrototypeState } from '@/prototype/store';

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

const TONE_CLASS: Record<Tone, string> = {
  neutral: 'border-mw-border bg-mw-surfaceMuted text-mw-ink2',
  info: 'border-mw-infoBorder bg-mw-infoBg text-mw-selectedText',
  success: 'border-mw-successBorder bg-mw-successBg text-mw-successInk',
  warning: 'border-mw-warningBorder bg-mw-warningBg text-mw-warningInk',
  danger: 'border-mw-dangerBorder bg-mw-dangerBg text-mw-dangerInk',
};

export function StatusPill({
  tone = 'neutral',
  children,
  testId,
}: {
  tone?: Tone;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <span
      data-testid={testId}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[4px] border px-2 py-0.5 text-[11.5px] font-medium leading-[18px] ${TONE_CLASS[tone]}`}
    >
      {children}
    </span>
  );
}

/** 拍板项未定的统一徽标：⚠️ 待采集 / ⚠️ 待确认。 */
export function PendingBadge({ label = '待采集', plain = false }: { label?: string; plain?: boolean }) {
  if (plain) {
    return (
      <span
        data-testid="pending-badge"
        className="inline-flex items-center gap-1 whitespace-nowrap text-[11.5px] font-medium text-mw-warningInk"
      >
        <AlertTriangle className="h-3 w-3" />
        {label}
      </span>
    );
  }
  return (
    <StatusPill tone="warning" testId="pending-badge">
      <AlertTriangle className="h-3 w-3" />
      {label}
    </StatusPill>
  );
}

/** 金额单元格：统一走格式化工具，等宽数字右对齐。 */
export function Money({
  value,
  symbol = true,
  className = '',
  testId,
}: {
  value: string;
  symbol?: boolean;
  className?: string;
  testId?: string;
}) {
  const text = symbol ? formatYuan(value) : formatMoney(value);
  return (
    <span data-testid={testId} className={`tabular-nums font-medium text-mw-ink ${className}`}>
      {text}
    </span>
  );
}

export function PageHeader({
  title,
  subtitle,
  badges,
  actions,
}: {
  title: string;
  subtitle?: React.ReactNode;
  badges?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <div className="mw-page-header mb-5 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="flex items-center gap-2.5 text-[20px] font-semibold leading-7 tracking-tight text-mw-ink">
            <span className="mw-page-title-accent" aria-hidden="true" />
            {title}
          </h1>
          {badges}
        </div>
        {subtitle ? (
          <p className="mt-1.5 max-w-[880px] text-[12.5px] leading-5 text-mw-ink2">{subtitle}</p>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function SectionCard({
  title,
  extra,
  children,
  className = '',
  testId,
}: {
  title?: React.ReactNode;
  extra?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <section data-testid={testId} className={`mw-card p-4 sm:p-5 ${className}`}>
      {title || extra ? (
        <header className="mb-4 flex flex-wrap items-center justify-between gap-2">
          {title ? (
            <h2 className="text-[14px] font-semibold leading-5 tracking-tight text-mw-ink">{title}</h2>
          ) : (
            <span />
          )}
          {extra}
        </header>
      ) : null}
      {children}
    </section>
  );
}

export function Field({
  label,
  children,
  pending = false,
  pendingLabel = '待采集',
}: {
  label: string;
  children: React.ReactNode;
  pending?: boolean;
  pendingLabel?: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[11.5px] leading-4 text-mw-ink3">{label}</span>
      <span className="flex flex-wrap items-center gap-1.5 text-[13px] leading-5 text-mw-ink">
        {children}
        {pending ? <PendingBadge label={pendingLabel} /> : null}
      </span>
    </div>
  );
}

export function StatCard({
  label,
  value,
  hint,
  pending = false,
  testId,
  icon,
  className = '',
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  pending?: boolean;
  testId?: string;
  icon?: React.ReactNode;
  className?: string;
}) {
  return (
    <div data-testid={testId} className={`mw-card relative flex flex-col gap-1.5 p-4 ${className}`}>
      {icon ? (
        <span className="mw-icon-tile absolute right-3.5 top-3.5" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span className="flex items-center gap-1.5 pr-8 text-[12px] leading-4 text-mw-ink3">
        {label}
        {pending ? <PendingBadge /> : null}
      </span>
      <span className="tabular-nums text-[22px] font-semibold leading-7 tracking-tight text-mw-ink">
        {value}
      </span>
      {hint ? <span className="text-[11.5px] leading-4 text-mw-ink3">{hint}</span> : null}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-mw-lg border border-dashed border-mw-border bg-mw-surfaceSubtle px-6 py-10 text-center">
      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-mw-surfaceMuted text-mw-ink3">
        <Info className="h-4 w-4" />
      </span>
      <p className="text-[13.5px] font-medium text-mw-ink">{title}</p>
      {description ? <p className="max-w-md text-[12px] leading-5 text-mw-ink2">{description}</p> : null}
      {action}
    </div>
  );
}

/** 顶部操作提示条，读取原型 store 的 notice。 */
export function NoticeBar() {
  const { notice } = usePrototypeState();
  if (!notice) return null;
  const Icon = notice.tone === 'error' ? XCircle : notice.tone === 'success' ? CheckCircle2 : Info;
  const tone: Tone = notice.tone === 'error' ? 'danger' : notice.tone === 'success' ? 'success' : 'info';
  return (
    <div
      data-testid="prototype-notice"
      className={`mb-4 flex items-center gap-2.5 rounded-mw-md border px-3.5 py-2.5 text-[12.5px] leading-5 ${TONE_CLASS[tone]}`}
    >
      <Icon className="h-4 w-4 shrink-0" />
      <span>{notice.text}</span>
    </div>
  );
}

export interface TabItem {
  key: string;
  label: string;
  count?: number;
}

/** 页内二级页签。 */
export function TabsNav({
  items,
  activeKey,
  onChange,
}: {
  items: TabItem[];
  activeKey: string;
  onChange: (key: string) => void;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-1 border-b border-mw-border" role="tablist">
      {items.map((item) => {
        const active = item.key === activeKey;
        return (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.key)}
            className={`-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-[12.5px] transition-colors ${
              active
                ? 'border-mw-cobalt font-semibold text-mw-selectedText'
                : 'border-transparent text-mw-ink2 hover:text-mw-ink'
            }`}
          >
            {item.label}
            {typeof item.count === 'number' ? (
              <span
                className={`rounded-full px-1.5 text-[10.5px] font-semibold tabular-nums ${
                  active ? 'bg-mw-selectedBg text-mw-selectedText' : 'bg-mw-surfaceMuted text-mw-ink3'
                }`}
              >
                {item.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/** 房态色块 + 文字 + 图例三冗余里的图例部分。 */
export function Legend({ items }: { items: Array<{ color: string; label: string }> }) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-[11.5px] text-mw-ink2">
      {items.map((item) => (
        <span key={item.label} className="flex items-center gap-1.5">
          <span className={`mw-legend-dot ${item.color}`} />
          {item.label}
        </span>
      ))}
    </div>
  );
}
