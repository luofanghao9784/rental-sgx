/**
 * 列表外壳配置（时光序版）。
 *
 * 只放列表外壳真正共用的文案与上限，不放任何业态专属文案——
 * 时光序的四个业务模块（房源 / 合同 / 账单 / 租客）由原型阶段各自声明列与筛选项。
 */

/** 列高：小为默认。 */
export const QFT_COLUMN_DENSITY_OPTIONS = [
  { value: 'COMPACT', label: '小' },
  { value: 'DEFAULT', label: '中' },
  { value: 'RELAXED', label: '大' },
] as const;

export type QftRowDensity = (typeof QFT_COLUMN_DENSITY_OPTIONS)[number]['value'];

export const QFT_COLUMNS_TITLE = '列设置';

/** 左侧冻结列上限。 */
export const QFT_MAX_FROZEN_COLUMNS = 5;

export const QFT_DEFAULT_FROZEN_COLUMNS = 2;

export function clampFrozenColumnCount(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(QFT_MAX_FROZEN_COLUMNS, Math.trunc(value)));
}
