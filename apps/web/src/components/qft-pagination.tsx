'use client';

import React, { useState } from 'react';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';

const DEFAULT_PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;

const navBtn =
  'flex h-7 w-7 items-center justify-center rounded-[4px] border border-mw-border bg-white text-mw-ink2 transition-colors hover:border-mw-borderStrong hover:bg-mw-surfaceMuted disabled:cursor-not-allowed disabled:opacity-40';

export function QftPagination({
  page,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
  leftSummary,
  rightMeta,
  pageSizeOptions,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange: (nextSize: number) => void;
  leftSummary?: React.ReactNode;
  rightMeta?: React.ReactNode;
  /**
   * 每页条数下拉的选项。默认沿用旧的四档；租赁列表要 30 条/页（内部约定），
   * 由调用方传入，避免把所有页面的可选条数一起改掉。
   */
  pageSizeOptions?: readonly number[];
}) {
  const totalPages = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const [jumpInput, setJumpInput] = useState('');
  const sizeOptions = Array.from(new Set([...(pageSizeOptions ?? DEFAULT_PAGE_SIZE_OPTIONS), pageSize])).sort(
    (left, right) => left - right,
  );

  const pageNumbers: Array<number | 'ellipsis'> = [];
  if (totalPages <= 7) {
    for (let i = 1; i <= totalPages; i += 1) pageNumbers.push(i);
  } else {
    pageNumbers.push(1);
    if (safePage > 3) pageNumbers.push('ellipsis');
    const start = Math.max(2, safePage - 1);
    const end = Math.min(totalPages - 1, safePage + 1);
    for (let i = start; i <= end; i += 1) pageNumbers.push(i);
    if (safePage < totalPages - 2) pageNumbers.push('ellipsis');
    pageNumbers.push(totalPages);
  }

  const handleJump = (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(jumpInput.trim());
    if (Number.isFinite(num) && num >= 1) {
      onPageChange(Math.min(totalPages, Math.floor(num)));
      setJumpInput('');
    }
  };

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-mw-line bg-mw-surfaceSubtle px-4 py-2 text-[12.5px] text-mw-ink2">
      <div className="min-w-0 flex-1 truncate">{leftSummary}</div>

      <div className="flex flex-wrap items-center gap-2 tabular-nums">
        {rightMeta && <span className="text-mw-ink2">{rightMeta}</span>}
        <span className="text-mw-ink3">
          第 <strong className="font-semibold text-mw-ink">{safePage}</strong> 页/共{' '}
          <strong className="font-semibold text-mw-ink">{total}</strong> 条
        </span>

        <MwSelect
          aria-label="每页显示条数"
          size="xs"
          value={String(pageSize)}
          onChange={(e) => {
            onPageSizeChange(Number(e.target.value));
            onPageChange(1);
          }}
          className="w-[88px]"
        >
          {sizeOptions.map((size) => (
            <option key={size} value={size}>
              {size}条/页
            </option>
          ))}
        </MwSelect>

        <div className="flex items-center gap-1">
          <button type="button" disabled={safePage <= 1} onClick={() => onPageChange(1)} aria-label="首页" title="首页" className={navBtn}>
            <ChevronsLeft className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => onPageChange(safePage - 1)}
            aria-label="上一页"
            className={navBtn}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </button>
          {pageNumbers.map((item, idx) =>
            item === 'ellipsis' ? (
              <span key={`e-${idx}`} className="px-1 text-mw-ink3">
                ...
              </span>
            ) : (
              <button
                key={item}
                type="button"
                onClick={() => onPageChange(item)}
                aria-current={item === safePage ? 'page' : undefined}
                className={`h-7 min-w-[28px] rounded-[4px] border px-1.5 text-[12.5px] font-medium tabular-nums transition-colors ${
                  item === safePage
                    ? 'border-mw-cobalt bg-mw-cobalt text-white'
                    : 'border-mw-border bg-white text-mw-ink2 hover:border-mw-borderStrong hover:bg-mw-surfaceMuted'
                }`}
              >
                {item}
              </button>
            ),
          )}
          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => onPageChange(safePage + 1)}
            aria-label="下一页"
            className={navBtn}
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => onPageChange(totalPages)}
            aria-label="末页"
            title="末页"
            className={navBtn}
          >
            <ChevronsRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <form onSubmit={handleJump} className="flex items-center gap-1">
          <span className="text-mw-ink3">前往</span>
          <input
            type="text"
            value={jumpInput}
            onChange={(e) => setJumpInput(e.target.value)}
            placeholder={String(safePage)}
            className="mw-input h-7 w-12 px-1.5 text-center text-[12.5px]"
          />
          <span className="text-mw-ink3">页</span>
          <button type="submit" className="mw-btn mw-btn-secondary h-7 px-2 text-[12px]">
            确认
          </button>
        </form>
      </div>
    </div>
  );
}
