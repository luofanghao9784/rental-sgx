import { describe, expect, it } from 'vitest';
import type { QftColumnDef } from '@/components/qft/qft-columns';
import {
  buildPersonalColumnViewPayload,
  buildPersonalColumnViewSavedNotice,
  canOpenQftColumnSettings,
  qftColumnViewIdentityKey,
  resolveDefaultSavedView,
  resolvePersonalSavedView,
  resolveQftColumnViewLayout,
  resolveQftColumnViewSaveTarget,
  savePersonalColumnView,
  QftViewCreateConflict,
  type QftColumnViewSend,
  type QftSavedViewLike,
} from '@/components/qft/qft-saved-view';

const BASE_COLUMNS: QftColumnDef[] = [
  { key: 'roomNo', label: '房间号', visible: true },
  { key: 'area', label: '建筑面积', visible: true },
];

const DRAFT = { columns: BASE_COLUMNS, frozenColCount: 2, rowDensity: 'COMPACT' as const };

function view(overrides: Partial<QftSavedViewLike>): QftSavedViewLike {
  return { id: 'v1', scope: 'PERSONAL', ...overrides };
}

describe('个人视图解析', () => {
  it('多个个人视图并存时优先默认个人视图', () => {
    const views = [
      view({ id: 'shared', scope: 'SHARED', isDefault: true }),
      view({ id: 'p1', isDefault: false }),
      view({ id: 'p2', isDefault: true }),
    ];

    expect(resolvePersonalSavedView(views)?.id).toBe('p2');
  });

  it('没有个人视图时绝不返回共享视图', () => {
    expect(resolvePersonalSavedView([view({ id: 'shared', scope: 'SHARED' })])).toBeUndefined();
  });

  it('初始展示优先个人视图，没有才退回共享默认', () => {
    expect(resolveDefaultSavedView([view({ id: 'shared', scope: 'SHARED', isDefault: true })])?.id).toBe(
      'shared',
    );
    expect(resolveDefaultSavedView([])).toBeUndefined();
  });
});

describe('保存目标', () => {
  it('列表未读取成功时没有保存目标', () => {
    expect(canOpenQftColumnSettings(undefined)).toBe(false);
    expect(resolveQftColumnViewSaveTarget(undefined)).toBeNull();
  });

  it('空数组才允许 POST 新建', () => {
    expect(resolveQftColumnViewSaveTarget([])).toEqual({ method: 'POST' });
  });

  it('只有共享视图时明确阻止请求，不能改写共享视图', () => {
    const views = [view({ id: 'shared', scope: 'SHARED' })];

    expect(canOpenQftColumnSettings(views)).toBe(true);
    expect(resolveQftColumnViewSaveTarget(views)).toBeNull();
  });

  it('有个人视图时 PUT 到个人视图 id', () => {
    expect(resolveQftColumnViewSaveTarget([view({ id: 'p1' })])).toEqual({
      method: 'PUT',
      viewId: 'p1',
    });
  });
});

describe('保存载荷', () => {
  it('更新已有视图时保留原名称、默认标记与筛选，并带上版本号', () => {
    const payload = buildPersonalColumnViewPayload(DRAFT, {
      id: 'p1',
      viewName: '我的列',
      isDefault: false,
      version: 7,
      filterConfig: { frozenColCount: 1, keyword: '101' },
    });

    expect(payload.viewName).toBe('我的列');
    expect(payload.isDefault).toBe(false);
    expect(payload.filterConfig).toEqual({ frozenColCount: 2, keyword: '101' });
    expect(payload.expectedVersion).toBe(7);
  });

  it('没有已有视图时用默认名称，且不带版本号', () => {
    const payload = buildPersonalColumnViewPayload(DRAFT);

    expect(payload.viewName).toBe('默认列视图');
    expect(payload.isDefault).toBe(true);
    expect('expectedVersion' in payload).toBe(false);
  });

  it('隐藏的未声明旧列不写回存档', () => {
    const payload = buildPersonalColumnViewPayload({
      ...DRAFT,
      columns: [
        ...BASE_COLUMNS,
        { key: 'legacyWater', label: '水电欠费', visible: false, pendingCollection: true },
      ],
    });

    expect(payload.columnConfig.map((column) => column.key)).toEqual(['roomNo', 'area']);
  });
});

describe('列布局解析', () => {
  it('没有存档时回到默认列、默认行高与默认冻结数', () => {
    const layout = resolveQftColumnViewLayout([], BASE_COLUMNS);

    expect(layout.columns).toBe(BASE_COLUMNS);
    expect(layout.rowHeight).toBe('COMPACT');
    expect(layout.frozenColCount).toBe(2);
  });

  it('存档冻结数按上限收敛', () => {
    const layout = resolveQftColumnViewLayout(
      [view({ filterConfig: { frozenColCount: 99 } })],
      BASE_COLUMNS,
    );

    expect(layout.frozenColCount).toBe(5);
  });

  it('存档列配置合并进默认列', () => {
    const layout = resolveQftColumnViewLayout(
      [view({ columnConfig: [{ key: 'roomNo', label: '房间号', visible: false }] })],
      BASE_COLUMNS,
    );

    expect(layout.columns[0].visible).toBe(false);
  });
});

describe('保存请求', () => {
  it('列表未就绪时绝不调用 send', async () => {
    let called = 0;
    const send: QftColumnViewSend = () => {
      called += 1;
      return Promise.resolve(undefined);
    };

    const outcome = await savePersonalColumnView(undefined, 'rooms', DRAFT, send);

    expect(outcome).toBeNull();
    expect(called).toBe(0);
  });

  it('PUT 命中个人视图 id 与视图类型路径', async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const send: QftColumnViewSend = (url, init) => {
      calls.push({ url, method: init.method });
      return Promise.resolve(view({ id: 'p1' }));
    };

    const outcome = await savePersonalColumnView([view({ id: 'p1' })], 'rooms', DRAFT, send);

    expect(outcome?.target).toEqual({ method: 'PUT', viewId: 'p1' });
    expect(calls).toEqual([{ url: '/api/v1/views/rooms/p1', method: 'PUT' }]);
  });

  it('POST 幂等命中但配置不同时报冲突，不当作保存成功', async () => {
    const send: QftColumnViewSend = () =>
      Promise.resolve(
        view({ id: 'p-new', createdNow: false, columnConfig: [{ key: 'roomNo', label: '房间号', visible: false }] }),
      );

    await expect(savePersonalColumnView([], 'rooms', DRAFT, send)).rejects.toThrow(
      QftViewCreateConflict,
    );
  });

  it('POST 幂等命中且配置一致时正常返回新建结果', async () => {
    const payload = buildPersonalColumnViewPayload(DRAFT);
    const send: QftColumnViewSend = () =>
      Promise.resolve(view({ id: 'p-new', createdNow: false, ...payload }));

    const outcome = await savePersonalColumnView([], 'rooms', DRAFT, send);

    expect(outcome?.target).toEqual({ method: 'POST' });
    expect(outcome?.savedView?.id).toBe('p-new');
  });
});

describe('提示与身份', () => {
  it('成功提示按实际冻结集合计数，而不是草稿里的冻结数', () => {
    const notice = buildPersonalColumnViewSavedNotice({
      columns: [{ key: 'roomNo', label: '房间号', visible: true }],
      frozenColCount: 5,
    });

    expect(notice).toBe('已保存列显示、前 1 列冻结及行高配置');
  });

  it('身份键按成员与视图类型拼接', () => {
    expect(qftColumnViewIdentityKey({ memberId: 'm1', viewCode: 'rooms' })).toBe('m1::rooms');
    expect(qftColumnViewIdentityKey({ memberId: null, viewCode: 'rooms' })).toBe('::rooms');
  });
});
