import { describe, expect, it } from 'vitest';
import {
  mergeSavedColumnConfig,
  partitionColumnsForSettings,
  resolveFrozenVisibleColumnKeys,
  sortColumnsForSettings,
  type QftColumnDef,
} from '@/components/qft/qft-columns';

const BASE: QftColumnDef[] = [
  { key: 'roomNo', label: '房间号', visible: true },
  { key: 'area', label: '建筑面积', visible: true },
  { key: 'tenantName', label: '租客姓名', visible: true },
  { key: 'monthlyRent', label: '月租', visible: false },
];

const OPTION_KEYS = ['roomNo', 'area', 'tenantName', 'monthlyRent'] as const;

describe('列设置分区', () => {
  it('按规格顺序返回已声明列，旧存档列归入 pending', () => {
    const columns: QftColumnDef[] = [
      { key: 'legacyWater', label: '水电欠费', visible: true },
      { key: 'area', label: '建筑面积', visible: true },
      { key: 'roomNo', label: '房间号', visible: true },
    ];

    const { collected, pending } = partitionColumnsForSettings(columns, OPTION_KEYS);

    expect(collected.map((column) => column.key)).toEqual(['roomNo', 'area']);
    expect(pending.map((column) => column.key)).toEqual(['legacyWater']);
  });

  it('标记 pendingCollection 的列即使在规格里也归入 pending', () => {
    const columns: QftColumnDef[] = [
      { key: 'roomNo', label: '房间号', visible: true, pendingCollection: true },
    ];

    const { collected, pending } = partitionColumnsForSettings(columns, OPTION_KEYS);

    expect(collected).toEqual([]);
    expect(pending.map((column) => column.key)).toEqual(['roomNo']);
  });

  it('分区结果是新对象，不会改写调用方传入的列', () => {
    const columns: QftColumnDef[] = [{ key: 'roomNo', label: '房间号', visible: true }];

    const { collected } = partitionColumnsForSettings(columns, OPTION_KEYS);
    collected[0].label = '被改掉的标签';

    expect(columns[0].label).toBe('房间号');
  });

  it('sortColumnsForSettings 只返回已声明列', () => {
    const columns: QftColumnDef[] = [
      { key: 'legacyWater', label: '水电欠费', visible: true },
      { key: 'monthlyRent', label: '月租', visible: false },
      { key: 'roomNo', label: '房间号', visible: true },
    ];

    expect(sortColumnsForSettings(columns, OPTION_KEYS).map((column) => column.key)).toEqual([
      'roomNo',
      'monthlyRent',
    ]);
  });
});

describe('冻结列', () => {
  it('按表头可见顺序取前 N 列，隐藏列不参与', () => {
    expect(resolveFrozenVisibleColumnKeys(BASE, 2)).toEqual(['roomNo', 'area']);
  });

  it('冻结数为 0、负数或非数字时返回空数组', () => {
    expect(resolveFrozenVisibleColumnKeys(BASE, 0)).toEqual([]);
    expect(resolveFrozenVisibleColumnKeys(BASE, -3)).toEqual([]);
    expect(resolveFrozenVisibleColumnKeys(BASE, Number.NaN)).toEqual([]);
  });

  it('冻结数超过可见列数时只冻结实际可见的列', () => {
    expect(resolveFrozenVisibleColumnKeys(BASE, 9)).toEqual(['roomNo', 'area', 'tenantName']);
  });

  it('冻结列跳过隐藏列，不因隐藏列占位而错位', () => {
    const columns: QftColumnDef[] = [
      { key: 'roomNo', label: '房间号', visible: true },
      { key: 'monthlyRent', label: '月租', visible: false },
      { key: 'area', label: '建筑面积', visible: true },
    ];

    expect(resolveFrozenVisibleColumnKeys(columns, 2)).toEqual(['roomNo', 'area']);
  });
});

describe('合并已保存列配置', () => {
  it('没有存档时原样返回默认列', () => {
    expect(mergeSavedColumnConfig(BASE, undefined)).toBe(BASE);
    expect(mergeSavedColumnConfig(BASE, [])).toBe(BASE);
  });

  it('存档覆盖可见性与标签，规格未声明的列追加为 pendingCollection', () => {
    const merged = mergeSavedColumnConfig(BASE, [
      { key: 'roomNo', label: '房间编号', visible: false },
      { key: 'legacyWater', label: '水电欠费', visible: true },
    ]);

    expect(merged[0]).toEqual({ key: 'roomNo', label: '房间编号', visible: false });
    expect(merged[1]).toEqual({ key: 'area', label: '建筑面积', visible: true });
    expect(merged.at(-1)).toEqual({
      key: 'legacyWater',
      label: '水电欠费',
      visible: true,
      pendingCollection: true,
    });
  });

  it('存档缺列时保留默认可见性，不把未提及的列隐藏', () => {
    const merged = mergeSavedColumnConfig(BASE, [{ key: 'roomNo', label: '房间号', visible: false }]);

    expect(merged.map((column) => column.visible)).toEqual([false, true, true, false]);
  });
});
