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
          ? 'mw-modal-backdrop absolute inset-0 z-40 flex items-center justify-center p-4'
          : 'mw-modal-backdrop fixed inset-0 z-[70] flex items-center justify-center p-4'
      }
      onClick={() => {
        if (!loading) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="mw-modal-surface w-full max-w-md space-y-4 p-6"
      >
        <div className="flex items-start gap-3">
          <div
            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] ${
              tone === 'danger' ? 'bg-mw-dangerBg text-mw-dangerInk' : 'bg-mw-selectedBg text-mw-cobalt'
            }`}
          >
            <AlertTriangle className="h-4 w-4" />
          </div>
          <div className="space-y-1">
            <h3 className="text-[17px] font-semibold text-mw-ink">{title}</h3>
            <p className="text-[13.5px] leading-6 text-mw-ink2">{description}</p>
          </div>
        </div>

        {error && (
          <div className="rounded-[6px] border border-mw-dangerBorder bg-mw-dangerBg px-3 py-2 text-[12.5px] text-mw-dangerInk">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            className="mw-btn mw-btn-secondary disabled:opacity-50"
          >
            {cancelText}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void onConfirm()}
            className={`mw-btn disabled:opacity-50 ${tone === 'danger' ? 'mw-btn-danger' : 'mw-btn-primary'}`}
          >
            {loading ? '处理中...' : confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}
