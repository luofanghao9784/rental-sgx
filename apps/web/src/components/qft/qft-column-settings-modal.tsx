'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Lock } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import {
  partitionColumnsForSettings,
  resolveFrozenVisibleColumnKeys,
  type QftColumnDef,
} from './qft-columns';
import {
  QFT_COLUMNS_TITLE,
  QFT_COLUMN_DENSITY_OPTIONS,
  QFT_MAX_FROZEN_COLUMNS,
  clampFrozenColumnCount,
  type QftRowDensity,
} from './qft-shell-config';

export interface QftColumnSettingsDraft {
  columns: QftColumnDef[];
  frozenColCount: number;
  rowDensity: QftRowDensity;
}

/**
 * 列设置草稿必须深拷贝每个列对象。
 * 否则浅拷贝数组后直接改 `target.visible`，会把模块级默认列对象一起改掉，
 * 点「取消」也恢复不回来。
 */
export function createQftColumnSettingsDraft(
  columns: QftColumnDef[],
  frozenColCount: number,
  rowDensity: QftRowDensity,
): QftColumnSettingsDraft {
  return {
    columns: columns.map((column) => ({ ...column })),
    frozenColCount: clampFrozenColumnCount(frozenColCount),
    rowDensity,
  };
}

export function toggleQftColumnSettingsDraftVisibility(
  draft: QftColumnSettingsDraft,
  key: string,
  visible: boolean,
): QftColumnSettingsDraft {
  return {
    ...draft,
    columns: draft.columns.map((column) => (column.key === key ? { ...column, visible } : column)),
  };
}

export function QftColumnSettingsModal({
  columns,
  frozenColCount,
  rowDensity,
  optionKeys,
  identityKey,
  onCancel,
  onSave,
}: {
  columns: QftColumnDef[];
  frozenColCount: number;
  rowDensity: QftRowDensity;
  /** 当前列表规格声明的列顺序；不在其中的列归入「待采集」。 */
  optionKeys: readonly string[];
  /**
   * 当前成员 + 视图类型。切换身份后即使弹层没有立刻卸载，
   * 也必须丢掉旧身份草稿，改为以新身份传入的列 / 冻结数 / 行高重新起稿，
   * 避免用旧草稿配新凭据写入。
   */
  identityKey?: string;
  onCancel: () => void;
  onSave: (draft: QftColumnSettingsDraft) => void | Promise<void>;
}) {
  const [draft, setDraft] = useState<QftColumnSettingsDraft>(() =>
    createQftColumnSettingsDraft(columns, frozenColCount, rowDensity),
  );
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // 身份切换：丢弃旧草稿与错误提示，按新身份的数据重新起稿。
  // 只在 identityKey 变化时重置；列 / 冻结数 / 行高的普通父级刷新不能打断编辑。
  const latestInitialDraftRef = useRef({ columns, frozenColCount, rowDensity });
  latestInitialDraftRef.current = { columns, frozenColCount, rowDensity };
  useEffect(() => {
    const latest = latestInitialDraftRef.current;
    setDraft(
      createQftColumnSettingsDraft(latest.columns, latest.frozenColCount, latest.rowDensity),
    );
    setSaveError(null);
  }, [identityKey]);

  const { collected, pending } = useMemo(
    () => partitionColumnsForSettings(draft.columns, optionKeys),
    [draft.columns, optionKeys],
  );
  const pendingVisible = pending.filter((column) => column.visible);
  const visibleKeys = useMemo(
    () => draft.columns.filter((column) => column.visible).map((column) => column.key),
    [draft.columns],
  );
  const frozenKeys = useMemo(
    () => resolveFrozenVisibleColumnKeys(draft.columns, draft.frozenColCount),
    [draft.columns, draft.frozenColCount],
  );
  const frozenKeySet = useMemo(() => new Set(frozenKeys), [frozenKeys]);

  const updateColumn = (key: string, visible: boolean) => {
    setDraft((prev) => toggleQftColumnSettingsDraftVisibility(prev, key, visible));
  };

  const updateFrozenCount = (value: number) => {
    setDraft((prev) => ({ ...prev, frozenColCount: clampFrozenColumnCount(value) }));
  };

  const updateRowDensity = (value: QftRowDensity) => {
    setDraft((prev) => ({ ...prev, rowDensity: value }));
  };

  const togglePin = (key: string) => {
    const visibleIndex = visibleKeys.indexOf(key);
    if (visibleIndex < 0) return;
    if (frozenKeySet.has(key)) {
      // 冻结是按「前 N 个可见列」生效：取消其中一列时从该列起全部解冻。
      updateFrozenCount(visibleIndex);
      return;
    }
    if (visibleIndex < QFT_MAX_FROZEN_COLUMNS) updateFrozenCount(visibleIndex + 1);
  };

  const renderPin = (col: QftColumnDef) => {
    const frozen = frozenKeySet.has(col.key);
    const visibleIndex = visibleKeys.indexOf(col.key);
    const canPin = visibleIndex >= 0 && (frozen || visibleIndex < QFT_MAX_FROZEN_COLUMNS);
    const pinTitle = !canPin
      ? visibleIndex < 0
        ? '勾选该列后才可冻结'
        : `最多冻结${QFT_MAX_FROZEN_COLUMNS}个`
      : frozen
        ? '取消冻结'
        : '冻结此列';
    return (
      <button
        type="button"
        title={pinTitle}
        aria-label={`冻结 ${col.label}`}
        aria-pressed={frozen}
        data-frozen={frozen ? 'true' : 'false'}
        disabled={!canPin}
        onClick={() => togglePin(col.key)}
        className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded ${
          frozen ? 'text-mw-cobalt' : 'text-mw-ink3 hover:bg-mw-selectedBg hover:text-mw-cobalt'
        } disabled:cursor-not-allowed disabled:opacity-40`}
      >
        <Lock className="h-3.5 w-3.5" />
      </button>
    );
  };

  const handleSave = async () => {
    setSaveError(null);
    setSaving(true);
    try {
      await onSave(draft);
    } catch (error) {
      setSaveError(`保存列设置失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleBackdropClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    onCancel();
  };

  return (
    <div
      className="mw-modal-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      data-testid="qft-column-settings-backdrop"
      onClick={handleBackdropClick}
    >
      <div
        role="dialog"
        aria-label={QFT_COLUMNS_TITLE}
        data-testid="qft-column-settings"
        className="w-full max-w-2xl space-y-4 rounded-[12px] bg-white p-5 shadow-xl"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-[15.5px] font-semibold text-mw-ink">{QFT_COLUMNS_TITLE}</h3>
          <span className="text-[12px] text-mw-ink3" data-testid="qft-frozen-count">
            已冻结 {frozenKeys.length} / {QFT_MAX_FROZEN_COLUMNS} 列
          </span>
        </div>
        <div className="grid grid-cols-2 gap-3 rounded-[8px] border border-mw-border bg-mw-surfaceSubtle p-3 text-[12.5px]">
          <label className="space-y-1">
            <span className="text-mw-ink2">左侧列冻结数量</span>
            <MwSelect
              aria-label="左侧列冻结数量"
              size="sm"
              value={String(draft.frozenColCount)}
              onChange={(e) => updateFrozenCount(Number(e.target.value))}
              className="w-full"
            >
              {[0, 1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={String(n)}>
                  {n === 0 ? '不冻结' : `冻结前 ${n} 列`}
                </option>
              ))}
            </MwSelect>
          </label>
          <label className="space-y-1">
            <span className="text-mw-ink2">列高</span>
            <MwSelect
              aria-label="列高"
              size="sm"
              value={draft.rowDensity}
              onChange={(e) => updateRowDensity(e.target.value as QftRowDensity)}
              className="w-full"
            >
              {QFT_COLUMN_DENSITY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </MwSelect>
          </label>
        </div>
        <div className="grid max-h-72 grid-cols-3 gap-2 overflow-y-auto pr-1">
          {collected.map((col) => {
            return (
              <div
                key={col.key}
                data-testid={`qft-column-option-${col.key}`}
                className="flex items-center justify-between rounded-lg border border-mw-border px-3 py-2 text-[13px]"
              >
                <label className="flex min-w-0 cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    aria-label={`显示 ${col.label}`}
                    checked={col.visible}
                    onChange={(e) => updateColumn(col.key, e.target.checked)}
                  />
                  <span className="truncate">{col.label}</span>
                </label>
                {renderPin(col)}
              </div>
            );
          })}
        </div>
        {pendingVisible.length > 0 && (
          <div className="space-y-1.5 rounded-[8px] border border-mw-warningBorder bg-mw-warningBg p-2.5 text-[12.5px]">
            <div className="text-[12px] font-medium text-mw-warningInk">
              旧存档列（当前规格未声明，可在此关闭）
            </div>
            <div className="grid grid-cols-3 gap-2">
              {pendingVisible.map((col) => (
                <div
                  key={col.key}
                  data-testid={`qft-pending-column-option-${col.key}`}
                  className="flex min-w-0 items-center justify-between gap-1.5 text-mw-ink2"
                >
                  <label className="flex min-w-0 cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      aria-label={`显示 ${col.label}`}
                      checked={col.visible}
                      onChange={(e) => updateColumn(col.key, e.target.checked)}
                    />
                    <span className="truncate">{col.label}</span>
                    <span className="shrink-0 rounded bg-mw-warningBg px-1 py-0 text-[11px] text-mw-warningInk">
                      待采集
                    </span>
                  </label>
                  {renderPin(col)}
                </div>
              ))}
            </div>
          </div>
        )}
        {saveError && (
          <div
            role="alert"
            className="rounded-[8px] border border-mw-dangerBorder bg-mw-dangerBg px-3 py-2 text-[12px] text-mw-dangerInk"
          >
            {saveError}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="mw-btn-secondary px-3 py-1.5 text-[12.5px]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="mw-btn-primary px-3.5 py-1.5 text-[12.5px] disabled:opacity-60"
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
}
