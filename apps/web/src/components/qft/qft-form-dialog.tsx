'use client';

import React, { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { getFormCloseAction } from './qft-list-interactions';

interface QftFormDialogProps {
  open: boolean;
  title: string;
  /** 标题旁元信息（如房源编号、房间号） */
  headerMeta?: ReactNode;
  dirty: boolean;
  busy?: boolean;
  steps?: ReactNode;
  children: ReactNode;
  actions?: (requestClose: () => void) => ReactNode;
  onClose: () => void;
  /** 关闭确认文案（默认：放弃未保存的更改） */
  closeConfirmTitle?: string;
  closeConfirmMessage?: string;
  closeConfirmContinueLabel?: string;
  closeConfirmDiscardLabel?: string;
  closeConfirmVariant?: 'warning';
  /** 叠在 dialog 内部的二级弹窗（产权信息、同住人、确认框等） */
  overlays?: ReactNode;
}

export function QftFormDialog(props: QftFormDialogProps) {
  if (!props.open) return null;
  return <QftFormDialogSession {...props} />;
}

function QftFormDialogSession({
  title,
  headerMeta,
  dirty,
  busy = false,
  steps,
  children,
  actions,
  onClose,
  closeConfirmTitle = '放弃未保存的更改？',
  closeConfirmMessage = '关闭后，本次填写的内容将丢失。',
  closeConfirmContinueLabel = '继续编辑',
  closeConfirmDiscardLabel = '放弃更改',
  closeConfirmVariant,
  overlays,
}: QftFormDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const continueRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const confirmTitleId = useId();
  const confirmMessageId = useId();
  const lastFocusRef = useRef<HTMLElement | null>(null);
  const [confirming, setConfirming] = useState(false);
  const warningConfirm = closeConfirmVariant === 'warning';

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  useEffect(() => {
    if (confirming) {
      continueRef.current?.focus();
    } else {
      lastFocusRef.current?.focus();
      lastFocusRef.current = null;
    }
  }, [confirming]);

  const requestClose = () => {
    const action = getFormCloseAction(dirty, busy);
    if (action === 'close') onClose();
    if (action === 'confirm') {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && dialogRef.current?.contains(focused)) {
        lastFocusRef.current = focused;
      }
      setConfirming(true);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={confirming ? confirmTitleId : titleId}
      aria-describedby={confirming && warningConfirm ? confirmMessageId : undefined}
      onCancel={(event) => {
        event.preventDefault();
        if (confirming) setConfirming(false);
        else requestClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !confirming) requestClose();
      }}
      className="m-auto max-h-[92dvh] w-[calc(100%_-_2rem)] max-w-6xl overflow-hidden rounded-[12px] border border-[var(--mw-border)] bg-white text-[var(--mw-ink)] shadow-2xl backdrop:bg-[rgba(15,23,42,0.45)]"
    >
      <div className={`relative flex max-h-[calc(92dvh-2px)] flex-col ${confirming ? 'min-h-48' : ''}`}>
        <div inert={confirming} className="flex min-h-0 flex-col">
          <header className="flex items-center justify-between gap-3 border-b border-[var(--mw-border)] px-5 py-3">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <h2 id={titleId} className="text-base font-semibold">{title}</h2>
              {headerMeta}
            </div>
            <button type="button" disabled={busy} aria-label="关闭表单" onClick={requestClose} className="rounded-lg p-1 hover:bg-[var(--mw-canvas)] disabled:opacity-40">
              <X className="h-4 w-4" />
            </button>
          </header>
          {steps && <div className="shrink-0 border-b border-[var(--mw-border)] px-5 py-3">{steps}</div>}
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">{children}</div>
          {actions && <footer className="flex shrink-0 justify-end gap-2 border-t border-[var(--mw-border)] px-5 py-3">{actions(requestClose)}</footer>}
        </div>
        {warningConfirm ? <div inert={confirming}>{overlays}</div> : overlays}
        {confirming && (
          <div className={`mw-modal-backdrop absolute inset-0 grid place-items-center p-4${warningConfirm ? ' z-50' : ''}`}>
            <div className={`mw-card w-full max-w-md space-y-3 bg-white p-5${warningConfirm ? ' relative' : ''}`}>
              <h3 id={confirmTitleId} className={`font-semibold${warningConfirm ? ' pr-8' : ''}`}>{closeConfirmTitle}</h3>
              {warningConfirm && (
                <button
                  type="button"
                  aria-label="关闭确认提示"
                  onClick={() => setConfirming(false)}
                  className="absolute right-4 top-4 !m-0 rounded-lg p-1 hover:bg-[var(--mw-canvas)]"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
              <p
                id={warningConfirm ? confirmMessageId : undefined}
                className={`text-sm text-[var(--mw-ink-2)]${warningConfirm ? ' flex items-center gap-2' : ''}`}
              >
                {warningConfirm && <AlertTriangle aria-hidden="true" className="h-5 w-5 shrink-0 text-amber-500" />}
                {closeConfirmMessage}
              </p>
              <div className="flex justify-end gap-2 text-sm">
                <button ref={continueRef} type="button" onClick={() => setConfirming(false)} className="mw-btn-secondary px-3 py-1.5">{closeConfirmContinueLabel}</button>
                <button type="button" disabled={busy} onClick={onClose} className="mw-btn-primary px-3 py-1.5 disabled:opacity-40">{closeConfirmDiscardLabel}</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}

export function QftFormSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-[var(--mw-border)] p-4">
      <h3 className="mb-3 text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}
