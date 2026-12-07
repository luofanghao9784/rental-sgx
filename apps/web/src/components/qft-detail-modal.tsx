'use client';

import React, { useEffect } from 'react';
import { X } from 'lucide-react';

export interface QftDetailTabItem {
  key: string;
  label: string;
  count?: number;
}

export interface QftDetailBadgeItem {
  label: string;
  className?: string;
}

interface QftDetailModalProps {
  open: boolean;
  title: string;
  subtitle?: React.ReactNode;
  badges?: React.ReactNode | QftDetailBadgeItem[];
  headerExtra?: React.ReactNode;
  headerActions?: React.ReactNode;
  tabs?: QftDetailTabItem[];
  secondaryTabs?: QftDetailTabItem[];
  activeTab?: string;
  onTabChange?: (key: string) => void;
  rightRail?: React.ReactNode;
  maxWidthClass?: string;
  tabVariant?: 'underline' | 'pill';
  dataRoomId?: string;
  onClose: () => void;
  children: React.ReactNode;
}

/**
 * Unified centered QFT 1:1 Detail Modal container used across Room, Landlord,
 * Contract, Finance, WorkOrder, CRM, Approval, Verify, and Hotel modules.
 */
function QftDetailTabStrip({
  items,
  activeTab,
  onTabChange,
  variant,
}: {
  items: QftDetailTabItem[];
  activeTab?: string;
  onTabChange?: (key: string) => void;
  variant: 'underline' | 'pill';
}) {
  if (variant === 'pill') {
    return (
      <div className="mw-no-scrollbar flex shrink-0 flex-wrap gap-1.5 overflow-x-auto border-b border-[#e5eaf2] bg-[#fafbfd] px-4 py-2">
        {items.map((t) => {
          const active = activeTab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => onTabChange?.(t.key)}
              className={`shrink-0 rounded-[8px] border px-2.5 py-1 text-[12px] transition ${
                active
                  ? 'border-[#c8d9ff] bg-[#e8f0ff] font-semibold text-[#245ce5]'
                  : 'border-transparent bg-white text-[#526077] hover:border-[#dce4ec] hover:text-[#191b2e]'
              }`}
            >
              {t.label}
              {typeof t.count === 'number' ? (
                <span className="ml-1 tabular-nums text-[#647189]">({t.count})</span>
              ) : null}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div className="mw-no-scrollbar flex shrink-0 items-center gap-5 overflow-x-auto border-b border-[#e5eaf2] bg-[#fafbfd] px-4">
      {items.map((t) => {
        const active = activeTab === t.key;
        return (
          <button
            key={t.key}
            type="button"
            onClick={() => onTabChange?.(t.key)}
            className={`relative shrink-0 whitespace-nowrap py-2.5 text-[12.5px] transition ${
              active
                ? 'font-semibold text-[#245ce5] after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-[#245ce5]'
                : 'text-[#526077] hover:text-[#191b2e]'
            }`}
          >
            {t.label}
            {typeof t.count === 'number' && (
              <span
                className={`ml-1 rounded-full px-1.5 py-0 text-[10.5px] font-semibold tabular-nums ${
                  active ? 'bg-[#e4eeff] text-[#185bb1]' : 'bg-[#eef2f6] text-[#647189]'
                }`}
              >
                {t.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function QftDetailModal({
  open,
  title,
  subtitle,
  badges,
  headerExtra,
  headerActions,
  tabs,
  secondaryTabs,
  activeTab,
  onTabChange,
  rightRail,
  maxWidthClass = 'max-w-[1160px]',
  tabVariant = 'underline',
  dataRoomId,
  onClose,
  children,
}: QftDetailModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const renderedBadges = Array.isArray(badges)
    ? badges.map((b, idx) => (
        <span
          key={`${b.label}-${idx}`}
          className={
            b.className ||
            'rounded-full border border-[#dce4ec] bg-[#f8fafc] px-2.5 py-0.5 text-[11px] font-medium text-[#475569]'
          }
        >
          {b.label}
        </span>
      ))
    : badges;

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-[#191b2e]/45 p-2 sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-room-id={dataRoomId}
        onClick={(e) => e.stopPropagation()}
        className={`flex max-h-[88vh] w-[96vw] ${maxWidthClass} flex-col overflow-hidden rounded-[16px] border border-[#dce4ec] bg-white shadow-2xl`}
      >
        {/* Top Header */}
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#edf1f7] bg-white px-4 py-2.5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-[15.5px] font-bold text-[#191b2e]">{title}</h2>
              {renderedBadges}
            </div>
            {subtitle && <div className="mt-0.5 text-[12px] text-[#647189]">{subtitle}</div>}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {headerExtra}
            {headerActions}
            <button
              type="button"
              aria-label="关闭详情弹窗"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[#647189] transition hover:bg-[#f2f5fb] hover:text-[#191b2e]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </header>

        {tabs && tabs.length > 0 && (
          <QftDetailTabStrip items={tabs} activeTab={activeTab} onTabChange={onTabChange} variant={tabVariant} />
        )}
        {secondaryTabs && secondaryTabs.length > 0 && (
          <QftDetailTabStrip
            items={secondaryTabs}
            activeTab={activeTab}
            onTabChange={onTabChange}
            variant={tabVariant}
          />
        )}

        {/* Main Scrollable Content + Optional Sticky Right Rail */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="min-w-0 flex-1 overflow-y-auto p-5">{children}</div>
          {rightRail && (
            <aside className="hidden w-[248px] shrink-0 overflow-y-auto border-l border-[#edf1f7] bg-[#fafbfd] p-4 md:block">
              {rightRail}
            </aside>
          )}
        </div>
      </div>
    </div>
  );
}
