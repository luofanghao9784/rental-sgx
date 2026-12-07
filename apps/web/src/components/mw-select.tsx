'use client';

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface MwSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface MwSelectProps {
  value?: string | number;
  onChange?: (e: { target: { value: string } }) => void;
  options?: MwSelectOption[];
  children?: React.ReactNode;
  size?: 'xs' | 'sm' | 'md';
  leadingIcon?: React.ReactNode;
  placeholder?: string;
  className?: string;
  menuClassName?: string;
  'aria-label'?: string;
  disabled?: boolean;
  required?: boolean;
}

function extractText(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return '';
}

function parseChildrenToOptions(children: React.ReactNode): MwSelectOption[] {
  const result: MwSelectOption[] = [];
  React.Children.forEach(children, (child) => {
    if (!child) return;
    if (Array.isArray(child)) {
      result.push(...parseChildrenToOptions(child));
      return;
    }
    if (!React.isValidElement<{ value?: string | number; disabled?: boolean; children?: React.ReactNode }>(child)) {
      return;
    }
    if (child.type === React.Fragment) {
      result.push(...parseChildrenToOptions(child.props.children));
      return;
    }
    if (child.type === 'option') {
      const label = extractText(child.props.children).trim();
      const val = child.props.value !== undefined ? String(child.props.value) : label;
      result.push({
        value: val,
        label: label || val,
        disabled: Boolean(child.props.disabled),
      });
    } else if (child.type === 'optgroup') {
      result.push(...parseChildrenToOptions(child.props.children));
    }
  });
  return result;
}

const SIZE_CLASSES: Record<'xs' | 'sm' | 'md', string> = {
  xs: 'h-[30px] px-2.5 text-[11.5px] rounded-[9px]',
  sm: 'h-[34px] px-2.5 text-[12px] rounded-[10px]',
  md: 'h-[36px] px-3 text-[12.5px] rounded-[10px]',
};

export function MwSelect({
  value,
  onChange,
  options,
  children,
  size = 'sm',
  leadingIcon,
  placeholder = '请选择',
  className = '',
  menuClassName = '',
  'aria-label': ariaLabel,
  disabled = false,
  required = false,
}: MwSelectProps) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState<number>(-1);
  const [coords, setCoords] = useState<{ left: number; top: number; minWidth: number; maxHeight: number }>({
    left: 0,
    top: 0,
    minWidth: 148,
    maxHeight: 260,
  });

  const listboxId = useId();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const parsedOptions = useMemo(() => {
    if (options && options.length > 0) return options;
    return parseChildrenToOptions(children);
  }, [options, children]);

  const normalizedValue = value !== undefined && value !== null ? String(value) : '';
  const selectedIdx = parsedOptions.findIndex((o) => o.value === normalizedValue);
  const selectedOption = selectedIdx >= 0 ? parsedOptions[selectedIdx] : parsedOptions[0];
  const displayLabel = selectedIdx >= 0 ? selectedOption?.label : selectedOption?.value === '' ? selectedOption.label : placeholder;

  const updatePosition = () => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const minW = Math.max(rect.width, 152);
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;
    const estHeight = Math.min(272, Math.max(48, parsedOptions.length * 34 + 14));
    const spaceBelow = viewportH - rect.bottom - 10;
    const spaceAbove = rect.top - 10;
    const openUp = spaceBelow < estHeight && spaceAbove > spaceBelow;
    const availH = Math.max(120, Math.min(272, openUp ? spaceAbove : spaceBelow));
    const actualH = Math.min(estHeight, availH);
    const top = openUp ? Math.max(8, rect.top - actualH - 6) : Math.min(viewportH - actualH - 8, rect.bottom + 6);
    const left = Math.max(8, Math.min(rect.left, viewportW - minW - 8));
    setCoords({ left, top, minWidth: minW, maxHeight: availH });
  };

  useEffect(() => {
    if (!open) return;
    updatePosition();
    setHighlightIdx(selectedIdx >= 0 ? selectedIdx : 0);

    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onResize = () => setOpen(false);
    const onScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (triggerRef.current?.closest('dialog')) e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', onDocMouseDown);
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('keydown', onKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, parsedOptions.length]);

  const handleSelect = (opt: MwSelectOption) => {
    if (opt.disabled) return;
    setOpen(false);
    if (opt.value !== normalizedValue) {
      onChange?.({ target: { value: opt.value } });
    }
    triggerRef.current?.focus();
  };

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      const len = parsedOptions.length;
      if (len === 0) return;
      setHighlightIdx((prev) => {
        let next = (prev + dir + len) % len;
        for (let i = 0; i < len && parsedOptions[next]?.disabled; i += 1) {
          next = (next + dir + len) % len;
        }
        return next;
      });
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
      } else if (highlightIdx >= 0 && parsedOptions[highlightIdx]) {
        handleSelect(parsedOptions[highlightIdx]);
      }
    }
  };

  return (
    <div className={`relative inline-flex min-w-0 items-center ${className}`}>
      {required && (
        <input
          tabIndex={-1}
          aria-hidden="true"
          required
          value={normalizedValue}
          onChange={() => {}}
          className="pointer-events-none absolute inset-0 opacity-0"
        />
      )}
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-controls={listboxId}
        aria-haspopup="listbox"
        disabled={disabled}
        onClick={() => !disabled && setOpen((v) => !v)}
        onKeyDown={handleTriggerKeyDown}
        className={`mw-select-trigger flex w-full items-center justify-between gap-2 font-medium text-[#191b2e] ${
          SIZE_CLASSES[size]
        } ${open ? 'mw-select-trigger-open' : ''} ${disabled ? 'cursor-not-allowed opacity-55' : 'cursor-pointer'}`}
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
          {leadingIcon && <span className="shrink-0">{leadingIcon}</span>}
          <span className={`truncate ${selectedIdx < 0 && displayLabel === placeholder ? 'text-[#8b8fa3]' : 'text-[#191b2e]'}`}>
            {displayLabel}
          </span>
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[#647189] transition-transform duration-150 ${open ? 'rotate-180 text-[#245ce5]' : ''}`}
        />
      </button>

      {mounted &&
        open &&
        createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            style={{
              position: 'fixed',
              left: coords.left,
              top: coords.top,
              minWidth: coords.minWidth,
              maxWidth: 'calc(100vw - 16px)',
              zIndex: 9999,
            }}
            className={`mw-popover p-1.5 ${menuClassName}`}
          >
            <div style={{ maxHeight: coords.maxHeight - 12 }} className="space-y-0.5 overflow-y-auto">
              {parsedOptions.length === 0 ? (
                <div className="px-3 py-2 text-[12px] text-[#8b8fa3]">暂无可选项</div>
              ) : (
                parsedOptions.map((opt, idx) => {
                  const isSelected = opt.value === normalizedValue;
                  const isHighlighted = idx === highlightIdx;
                  return (
                    <button
                      key={`${opt.value}-${idx}`}
                      type="button"
                      role="option"
                      data-value={opt.value}
                      aria-selected={isSelected}
                      disabled={opt.disabled}
                      onMouseEnter={() => setHighlightIdx(idx)}
                      onClick={() => handleSelect(opt)}
                      className={`mw-select-option flex w-full items-center justify-between gap-3 rounded-[8px] px-2.5 py-1.5 text-left text-[12px] transition ${
                        isSelected
                          ? 'mw-select-option-active'
                          : isHighlighted
                            ? 'bg-[#f3f6fa] text-[#191b2e]'
                            : 'text-[#3b4459] hover:bg-[#f3f6fa] hover:text-[#191b2e]'
                      } ${opt.disabled ? 'cursor-not-allowed opacity-45' : ''}`}
                    >
                      <span className="truncate">{opt.label}</span>
                      {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-[#245ce5]" />}
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          triggerRef.current?.closest('dialog') ?? document.body,
        )}
    </div>
  );
}
