import { describe, expect, it } from 'vitest';
import { getFormCloseAction, getFrozenConditions } from '@/components/qft/qft-list-interactions';

interface Filters {
  keyword: string;
  building: string;
}

const FIELDS: ReadonlyArray<{ key: string; label: string; display: (filters: Filters) => string }> = [
  { key: 'keyword', label: '关键词', display: (filters) => filters.keyword },
  { key: 'building', label: '楼栋', display: (filters) => filters.building },
];

describe('冻结筛选条件', () => {
  it('未冻结时不展示任何条件', () => {
    expect(getFrozenConditions({ keyword: '101', building: '1 栋' }, false, FIELDS)).toEqual([]);
  });

  it('冻结时只展示有值的条件，顺序跟字段声明一致', () => {
    const result = getFrozenConditions({ keyword: '101', building: '' }, true, FIELDS);

    expect(result).toEqual([{ key: 'keyword', label: '关键词', value: '101' }]);
  });

  it('纯空白条件按空值处理', () => {
    const result = getFrozenConditions({ keyword: '   ', building: '1 栋' }, true, FIELDS);

    expect(result).toEqual([{ key: 'building', label: '楼栋', value: '1 栋' }]);
  });

  it('冻结但所有条件为空时返回空数组', () => {
    expect(getFrozenConditions({ keyword: '', building: '  ' }, true, FIELDS)).toEqual([]);
  });
});

describe('表单关闭动作', () => {
  it('提交中一律保持打开，避免中断在途请求', () => {
    expect(getFormCloseAction(false, true)).toBe('keep-open');
    expect(getFormCloseAction(true, true)).toBe('keep-open');
  });

  it('有改动时需要确认', () => {
    expect(getFormCloseAction(true, false)).toBe('confirm');
  });

  it('无改动且空闲时直接关闭', () => {
    expect(getFormCloseAction(false, false)).toBe('close');
  });
});
