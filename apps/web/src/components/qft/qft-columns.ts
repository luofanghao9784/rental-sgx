/**
 * 列表列定义与列设置计算（时光序版，业态无关）。
 *
 * 参考实现把列写死在「整租 / 合租 / 集中」三套业态里；时光序的列由各业务模块
 * 自己声明，这里只保留与业态无关的计算：
 * - 弹层展示顺序（按 `optionKeys`）；
 * - 旧存档里出现过、但当前规格没声明的列归入 pending，标「待采集」；
 * - 冻结列 = 表头可见顺序的前 N 列；
 * - 合并已保存配置时保留历史列，不把用户旧配置直接丢掉。
 */

export type QftColumnKey = string;

export interface QftColumnDef {
  key: QftColumnKey;
  label: string;
  visible: boolean;
  /**
   * 旧存档遗留列：当前规格未声明。保留用于兼容历史存档与表格渲染，
   * 默认不可见，且不进入弹层的已声明顺序。
   */
  pendingCollection?: boolean;
}

/**
 * 列设置弹层只展示规格声明过的列，按 `optionKeys` 的顺序；
 * 其余归入 pending，由弹层标「待采集」。
 */
export function partitionColumnsForSettings(
  columns: QftColumnDef[],
  optionKeys: readonly string[],
): { collected: QftColumnDef[]; pending: QftColumnDef[] } {
  const rank = new Map(optionKeys.map((key, index) => [key, index]));
  const collected: QftColumnDef[] = [];
  const pending: QftColumnDef[] = [];
  for (const column of columns) {
    if (column.pendingCollection || !rank.has(column.key)) pending.push({ ...column });
    else collected.push({ ...column });
  }
  collected.sort((left, right) => (rank.get(left.key) ?? 0) - (rank.get(right.key) ?? 0));
  return { collected, pending };
}

/** 按规格顺序排序；只返回已声明列，旧存档列不再追加进已声明顺序。 */
export function sortColumnsForSettings(
  columns: QftColumnDef[],
  optionKeys: readonly string[],
): QftColumnDef[] {
  return partitionColumnsForSettings(columns, optionKeys).collected;
}

/**
 * 表格实际冻结的可见列（按表头可见顺序取前 N 列）。
 * 列设置弹层必须用同一组 key 打图钉，不能按弹层自己的展示顺序标记。
 */
export function resolveFrozenVisibleColumnKeys(
  columns: QftColumnDef[],
  frozenColCount: number,
): string[] {
  if (!Number.isFinite(frozenColCount) || frozenColCount <= 0) return [];
  return columns
    .filter((column) => column.visible)
    .slice(0, Math.trunc(frozenColCount))
    .map((column) => column.key);
}

/** 合并服务端保存的列配置，保留历史中存在但当前规格未声明的可选列。 */
export function mergeSavedColumnConfig(
  baseColumns: QftColumnDef[],
  saved: QftColumnDef[] | undefined,
): QftColumnDef[] {
  if (!saved?.length) return baseColumns;
  const baseKeySet = new Set(baseColumns.map((column) => column.key));
  const savedMap = new Map(saved.map((column) => [column.key, column]));
  const merged = baseColumns.map((column) => {
    const hit = savedMap.get(column.key);
    return {
      ...column,
      visible: hit ? Boolean(hit.visible) : column.visible,
      label: hit?.label ?? column.label,
    };
  });
  for (const column of saved) {
    if (!baseKeySet.has(column.key)) {
      merged.push({
        key: column.key,
        label: column.label,
        visible: column.visible,
        pendingCollection: true,
      });
    }
  }
  return merged;
}
