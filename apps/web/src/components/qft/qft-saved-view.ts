import { hashKey } from '@tanstack/react-query';
import {
  mergeSavedColumnConfig,
  resolveFrozenVisibleColumnKeys,
  type QftColumnDef,
} from './qft-columns';
import { QFT_DEFAULT_FROZEN_COLUMNS, clampFrozenColumnCount, type QftRowDensity } from './qft-shell-config';

/**
 * 列表视图（列 / 行高 / 冻结列）持久化（时光序版）。
 *
 * 与参考实现的差异：时光序是单租户系统，没有「切企业」，因此去掉企业维度的
 * 身份隔离与会话代号复核。仍然保留的口径：
 *
 * - 保存只能命中当前成员的个人视图，绝不能拿共享视图的 id 去 PUT；
 * - 视图列表未读取成功（undefined）时不得发任何写请求，避免用默认草稿
 *   覆盖用户原有配置；
 * - 只有列表为空数组才允许 POST 新建，仅有共享视图时明确阻止请求；
 * - 更新带 `expectedVersion`，服务端据此拒绝过期载荷覆盖新配置；
 * - POST 幂等命中（`createdNow === false`）时必须比对配置，
 *   不一致就报冲突，不能把别人的配置当成本次保存成功。
 *
 * 并发串行化（同身份多次保存排队）由弹层「保存中禁用按钮」加服务端版本
 * CAS 承担；接入真实接口后若出现并发保存，再补排队。
 */

export interface QftSavedViewFilterConfig {
  frozenColCount?: number;
  [key: string]: unknown;
}

export interface QftSavedViewLike {
  id: string;
  scope?: 'PERSONAL' | 'SHARED';
  /** POST 响应区分本次插入与幂等命中。 */
  createdNow?: boolean;
  viewName?: string;
  isDefault?: boolean;
  rowHeight?: QftRowDensity;
  filterConfig?: QftSavedViewFilterConfig;
  columnConfig?: QftColumnDef[];
  updatedAt?: string;
  /** 整数版本号；条件更新只比较它，避免 Date 毫秒与 TIMESTAMPTZ(6) 微秒不等。 */
  version?: number;
}

/**
 * 保存列设置只能命中当前成员的个人视图。
 * 列表接口按 `isDefault desc, sortOrder asc` 返回，首项可能是共享视图；
 * 绝不能拿 `savedViews[0]` 去 PUT，否则会把共享配置改成 PERSONAL。
 */
export function resolvePersonalSavedView<T extends QftSavedViewLike>(
  views: ReadonlyArray<T> | undefined,
): T | undefined {
  const personalViews = views?.filter((view) => view.scope === 'PERSONAL') ?? [];
  return personalViews.find((view) => view.isDefault) ?? personalViews[0];
}

/**
 * 页面初始展示必须和保存目标一致：优先个人视图（个人默认优先），
 * 没有再退回共享默认或首项。
 */
export function resolveDefaultSavedView<T extends QftSavedViewLike>(
  views: ReadonlyArray<T> | undefined,
): T | undefined {
  return resolvePersonalSavedView(views) || views?.find((view) => view.isDefault) || views?.[0];
}

export interface QftPersonalColumnViewPayload {
  scope: 'PERSONAL';
  viewName: string;
  isDefault: boolean;
  rowHeight: QftRowDensity;
  filterConfig: QftSavedViewFilterConfig;
  columnConfig: QftColumnDef[];
  /** 更新已有视图时带上读取到的整数版本；服务端据此拒绝过期载荷覆盖新配置。 */
  expectedVersion?: number;
}

/**
 * 只把已声明列和用户仍启用的旧列写回，隐藏的未声明旧列不再扩散到下次存档。
 *
 * 更新已有个人视图时必须保留它原有的名称、默认标记和筛选条件：
 * - 只改列设置不意味着把非默认个人视图改成默认；
 * - `filterConfig` 在原有键上只覆写 `frozenColCount`，不得整份替换。
 */
export function buildPersonalColumnViewPayload(
  draft: {
    columns: QftColumnDef[];
    frozenColCount: number;
    rowDensity: QftRowDensity;
  },
  existingView?: QftSavedViewLike,
): QftPersonalColumnViewPayload {
  const payload: QftPersonalColumnViewPayload = {
    scope: 'PERSONAL',
    viewName: existingView?.viewName?.trim() ? existingView.viewName : '默认列视图',
    isDefault: existingView?.isDefault ?? true,
    rowHeight: draft.rowDensity,
    filterConfig: {
      ...(existingView?.filterConfig ?? {}),
      frozenColCount: draft.frozenColCount,
    },
    columnConfig: draft.columns.filter((column) => !column.pendingCollection || column.visible),
  };
  if (typeof existingView?.version === 'number') payload.expectedVersion = existingView.version;
  return payload;
}

/**
 * 当前视图列表是否已经成功读取。
 *
 * `undefined` 既可能是请求还没回来，也可能是读取失败；两种情况下都不能打开
 * 或保存列设置。读取成功但没有个人视图时接口返回 `[]`，此时才允许保存并新建。
 */
export function canOpenQftColumnSettings(
  views: ReadonlyArray<QftSavedViewLike> | undefined,
): boolean {
  return views !== undefined;
}

/** 视图身份：成员 + 视图类型。切换后旧身份的个人视图 id 不得继续参与保存。 */
export interface QftColumnViewIdentityScope {
  memberId?: string | null;
  viewCode: string;
}

export function qftColumnViewIdentityKey(scope: QftColumnViewIdentityScope): string {
  return [scope.memberId ?? '', scope.viewCode].join('::');
}

export type QftColumnViewSaveTarget = { method: 'PUT'; viewId: string } | { method: 'POST' };

/**
 * 视图列表未就绪（undefined）时没有保存目标，调用方不得发请求。
 *
 * 只有接口成功返回空数组（`[]`）才允许 POST 新建个人视图。若列表里已有
 * 共享视图但没有个人视图，同样不发 POST/PUT。
 */
export function resolveQftColumnViewSaveTarget<T extends QftSavedViewLike>(
  views: ReadonlyArray<T> | undefined,
): QftColumnViewSaveTarget | null {
  if (views === undefined) return null;
  const personalView = resolvePersonalSavedView(views);
  if (personalView) return { method: 'PUT', viewId: personalView.id };
  return views.length === 0 ? { method: 'POST' } : null;
}

/**
 * 当前身份应该展示的列布局。视图为空 / 没有个人视图 / columnConfig 为空时
 * 一律回到默认列、默认行高和默认冻结数。
 */
export function resolveQftColumnViewLayout(
  savedViews: ReadonlyArray<QftSavedViewLike> | undefined,
  baseColumns: QftColumnDef[],
): {
  columns: QftColumnDef[];
  rowHeight: QftRowDensity;
  frozenColCount: number;
} {
  const def = resolveDefaultSavedView(savedViews);
  const hasSavedColumns =
    Boolean(def) && Array.isArray(def?.columnConfig) && (def?.columnConfig?.length ?? 0) > 0;
  const savedFrozen = def?.filterConfig?.frozenColCount;
  return {
    columns: hasSavedColumns ? mergeSavedColumnConfig(baseColumns, def?.columnConfig) : baseColumns,
    rowHeight: def?.rowHeight ?? 'COMPACT',
    frozenColCount:
      typeof savedFrozen === 'number' && Number.isFinite(savedFrozen)
        ? clampFrozenColumnCount(savedFrozen)
        : QFT_DEFAULT_FROZEN_COLUMNS,
  };
}

export type QftColumnViewSend = (
  url: string,
  init: { method: 'PUT' | 'POST'; body: QftPersonalColumnViewPayload },
) => Promise<QftSavedViewLike | undefined>;

export interface QftColumnViewSaveOutcome {
  target: QftColumnViewSaveTarget;
  /** 服务端保存后的记录；POST 时是新建的个人视图。 */
  savedView?: QftSavedViewLike;
}

/** 幂等命中但配置不同：本次编辑不能算保存成功。 */
export class QftViewCreateConflict extends Error {
  constructor() {
    super('已有个人视图与本次编辑不同，本次更改未保存。请关闭并重新打开列设置，核对已保存的配置。');
    this.name = 'QftViewCreateConflict';
  }
}

/**
 * 读取完成后再决定 PUT 个人视图 / POST 新视图。
 * 未就绪或仅有共享视图时返回 null 且绝不调用 `send`，
 * 把「不得用默认草稿覆盖、不得改写共享视图」锁在数据层。
 */
export async function savePersonalColumnView(
  views: ReadonlyArray<QftSavedViewLike> | undefined,
  viewCode: string,
  draft: {
    columns: QftColumnDef[];
    frozenColCount: number;
    rowDensity: QftRowDensity;
  },
  send: QftColumnViewSend,
): Promise<QftColumnViewSaveOutcome | null> {
  const target = resolveQftColumnViewSaveTarget(views);
  if (!target) return null;
  const personalView = target.method === 'PUT' ? resolvePersonalSavedView(views) : undefined;
  const body = buildPersonalColumnViewPayload(draft, personalView);
  const url =
    target.method === 'PUT'
      ? `/api/v1/views/${viewCode}/${target.viewId}`
      : `/api/v1/views/${viewCode}`;
  const savedView = await send(url, { method: target.method, body });
  if (target.method === 'POST' && savedView?.createdNow === false) {
    // JSONB 不保留对象键顺序，但列数组的顺序是布局的一部分。
    const config = (view: QftSavedViewLike | QftPersonalColumnViewPayload) =>
      hashKey([
        view.scope,
        view.viewName,
        view.isDefault,
        view.rowHeight,
        view.filterConfig,
        view.columnConfig,
      ]);
    if (config(savedView) !== config(body)) throw new QftViewCreateConflict();
  }
  return { target, savedView };
}

/**
 * 保存成功提示里的冻结列数必须和弹层「已冻结 N」同源：按表格实际的可见冻结集合
 * 计算，而不是草稿里可能偏大的 frozenColCount（例如只勾了 1 列却填 5）。
 */
export function buildPersonalColumnViewSavedNotice(draft: {
  columns: QftColumnDef[];
  frozenColCount: number;
}): string {
  const frozenCount = resolveFrozenVisibleColumnKeys(draft.columns, draft.frozenColCount).length;
  return `已保存列显示、前 ${frozenCount} 列冻结及行高配置`;
}
