'use client';

import React, { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';

interface QftFilterDrawerProps<T> {
  open: boolean;
  title?: string;
  value: T;
  emptyValue: T;
  frozen: boolean;
  onApply: (value: T, frozen: boolean, cleared: boolean) => void;
  onClose: () => void;
  children: (value: T, onChange: (value: T) => void) => ReactNode;
}

export function QftFilterDrawer<T>(props: QftFilterDrawerProps<T>) {
  if (!props.open) return null;
  return <QftFilterDrawerSession {...props} />;
}

function QftFilterDrawerSession<T>({
  title = '筛选', value, emptyValue, frozen, onApply, onClose, children,
}: QftFilterDrawerProps<T>) {
  const [draft, setDraft] = useState(value);
  const [freezeDraft, setFreezeDraft] = useState(frozen);
  const [cleared, setCleared] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="fixed inset-y-0 left-auto right-0 m-0 h-dvh max-h-none w-full max-w-xl overflow-hidden bg-white text-[var(--mw-ink)] shadow-2xl backdrop:bg-[rgba(15,23,42,0.45)]"
    >
      <form
        className="flex h-full flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          onApply(draft, freezeDraft, cleared);
          onClose();
        }}
      >
        <header className="flex flex-wrap items-center gap-2 border-b border-[var(--mw-border)] px-5 py-3.5">
          <h2 id={titleId} className="mr-auto text-[15.5px] font-semibold">{title}</h2>
          <label className="inline-flex items-center gap-1.5 text-[12.5px]">
            <input type="checkbox" checked={freezeDraft} onChange={(event) => setFreezeDraft(event.target.checked)} />
            全选条件冻结到列表
          </label>
          <button
            type="button"
            onClick={() => {
              setDraft(emptyValue);
              setFreezeDraft(false);
              setCleared(true);
            }}
            className="mw-btn-secondary px-2.5 py-1 text-[12.5px]"
          >
            清空
          </button>
          <button type="button" aria-label="关闭筛选抽屉" onClick={onClose} className="rounded-lg p-1 hover:bg-[var(--mw-canvas)]">
            <X className="h-4 w-4" />
          </button>
        </header>
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-[12.5px]">{children(draft, setDraft)}</div>
        <footer className="flex justify-end gap-2 border-t border-[var(--mw-border)] bg-[var(--mw-canvas)] px-5 py-3">
          <button type="button" onClick={onClose} className="mw-btn-secondary px-4 py-1.5 text-[12.5px]">取消</button>
          <button type="submit" className="mw-btn-primary inline-flex items-center gap-1 px-4 py-1.5 text-[12.5px]">
            <Search className="h-3.5 w-3.5" />
            搜索
          </button>
        </footer>
      </form>
    </dialog>
  );
}
