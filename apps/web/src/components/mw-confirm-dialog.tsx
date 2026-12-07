'use client';

import React, { useEffect } from 'react';
import { AlertTriangle } from 'lucide-react';

interface MwConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmText?: string;
  cancelText?: string;
  tone?: 'danger' | 'primary';
  loading?: boolean;
  error?: string | null;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
  /** stacked：叠在 QftFormDialog 内部；默认 fixed 全屏 */
  position?: 'fixed' | 'stacked';
}

/**
 * Reusable MengineWork confirmation modal replacing browser native confirm() and accidental single-click deletes.
 */
export function MwConfirmDialog({
  open,
  title,
  description,
  confirmText = '确认执行',
  cancelText = '取消',
  tone = 'danger',
  loading = false,
  error = null,
  onConfirm,
  onCancel,
  position = 'fixed',
}: MwConfirmDialogProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !loading) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, loading, onCancel]);

  if (!open) return null;

  return (
    <div
      className={
        position === 'stacked'
          ? 'absolute inset-0 z-40 flex items-center justify-center bg-[#191b2e]/40 p-4'
          : 'fixed inset-0 z-[70] flex items-center justify-center bg-[#191b2e]/40 p-4'
      }
      onClick={() => {
        if (!loading) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md space-y-4 rounded-[20px] bg-white p-6 shadow-2xl"
      >
        <div className="flex items-start gap-3">
          <div
            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${
              tone === 'danger' ? 'bg-[#fff1f0] text-[#a43e42]' : 'bg-[#e4eeff] text-[#245ce5]'
            }`}
          >
            <AlertTriangle className="h-4 w-4" />
          </div>
          <div className="space-y-1">
            <h3 className="text-[16px] font-semibold text-[#191b2e]">{title}</h3>
            <p className="text-[13px] leading-relaxed text-[#526077]">{description}</p>
          </div>
        </div>

        {error && (
          <div className="rounded-[10px] border border-[#f3c9cb] bg-[#fff6f5] px-3 py-2 text-[12px] text-[#a43e42]">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            className="mw-btn-secondary px-3.5 py-2 text-[13px] disabled:opacity-50"
          >
            {cancelText}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void onConfirm()}
            className={`px-4 py-2 text-[13px] font-medium disabled:opacity-50 ${
              tone === 'danger'
                ? 'rounded-[10px] bg-[#a43e42] text-white hover:bg-[#8d3337]'
                : 'mw-btn-primary'
            }`}
          >
            {loading ? '处理中...' : confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}
