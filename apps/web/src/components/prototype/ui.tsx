'use client';

import React from 'react';
import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
import { formatMoney, formatYuan } from '@/prototype/format';
import { usePrototypeState } from '@/prototype/store';

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

const TONE_CLASS: Record<Tone, string> = {
  neutral: 'border-[#dce4ec] bg-[#f2f5fb] text-[#4f5368]',
  info: 'border-[#c9dcff] bg-[#e4eeff] text-[#185bb1]',
  success: 'border-[#bfe6cf] bg-[#eaf8f0] text-[#1b7a45]',
  warning: 'border-[#f6dfae] bg-[#fff6e2] text-[#8a5a00]',
  danger: 'border-[#f5c6c6] bg-[#fdeeee] text-[#a92a2a]',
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
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11.5px] leading-[18px] ${TONE_CLASS[tone]}`}
    >
      {children}
    </span>
  );
}

/** 拍板项未定的统一徽标：⚠️ 待采集 / ⚠️ 待确认。 */
export function PendingBadge({ label = '待采集' }: { label?: string }) {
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
    <span data-testid={testId} className={`tabular-nums font-medium text-[#191b2e] ${className}`}>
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
    <div className="mw-page-header mb-4 flex flex-wrap items-start justify-between gap-3">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-[19px] font-semibold tracking-tight text-[#191b2e]">{title}</h1>
          {badges}
        </div>
        {subtitle ? <p className="mt-1 text-[12.5px] text-[#4f5368]">{subtitle}</p> : null}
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
    <section data-testid={testId} className={`mw-card p-4 ${className}`}>
      {title || extra ? (
        <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {title ? (
            <h2 className="text-[14px] font-semibold text-[#191b2e]">{title}</h2>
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
      <span className="text-[11.5px] text-[#8b8fa3]">{label}</span>
      <span className="flex flex-wrap items-center gap-1.5 text-[13px] text-[#191b2e]">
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
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  pending?: boolean;
  testId?: string;
}) {
  return (
    <div data-testid={testId} className="mw-card flex flex-col gap-1 p-3.5">
      <span className="flex items-center gap-1.5 text-[11.5px] text-[#8b8fa3]">
        {label}
        {pending ? <PendingBadge /> : null}
      </span>
      <span className="tabular-nums text-[20px] font-semibold text-[#191b2e]">{value}</span>
      {hint ? <span className="text-[11.5px] text-[#4f5368]">{hint}</span> : null}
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
    <div className="flex flex-col items-center gap-2 rounded-[12px] border border-dashed border-[#dce4ec] bg-[#f2f5fb]/60 px-4 py-8 text-center">
      <p className="text-[13.5px] font-medium text-[#191b2e]">{title}</p>
      {description ? <p className="max-w-md text-[12px] text-[#4f5368]">{description}</p> : null}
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
      className={`mb-3 flex items-center gap-2 rounded-[10px] border px-3 py-2 text-[12.5px] ${TONE_CLASS[tone]}`}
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
    <div className="mb-3 flex flex-wrap items-center gap-1 border-b border-[#dce4ec]" role="tablist">
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          role="tab"
          aria-selected={item.key === activeKey}
          onClick={() => onChange(item.key)}
          className={`-mb-px border-b-2 px-3 py-2 text-[12.5px] transition-colors ${
            item.key === activeKey
              ? 'border-[#245ce5] font-semibold text-[#185bb1]'
              : 'border-transparent text-[#4f5368] hover:text-[#191b2e]'
          }`}
        >
          {item.label}
          {typeof item.count === 'number' ? (
            <span className="ml-1 tabular-nums text-[11.5px] text-[#8b8fa3]">{item.count}</span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

/** 房态色块 + 文字 + 图例三冗余里的图例部分。 */
export function Legend({ items }: { items: Array<{ color: string; label: string }> }) {
  return (
    <div className="flex flex-wrap items-center gap-3 text-[11.5px] text-[#4f5368]">
      {items.map((item) => (
        <span key={item.label} className="flex items-center gap-1.5">
          <span className={`h-2.5 w-2.5 rounded-[3px] ${item.color}`} />
          {item.label}
        </span>
      ))}
    </div>
  );
}
