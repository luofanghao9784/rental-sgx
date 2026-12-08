import { describe, expect, it } from 'vitest';
import { assertNoVacantDays, furnitureItemsReplaceSchema } from '../../src/property/property-write.schemas';
import { DomainHttpException } from '../../src/common/http-envelope';

const furnitureItem = (overrides: Record<string, unknown> = {}) => ({
  name: '测试-勿用-床',
  category: 'FURNITURE',
  quantity: 1,
  status: 'CONFIGURED',
  ...overrides,
});

describe('RQ-002 §4.3 家具清单写接口契约（Zod）', () => {
  it('接受整数 quantity 与十进制字符串 referenceValue，trim 名称并保留空数组交由业务返回 FURNITURE_LIST_EMPTY', () => {
    const parsed = furnitureItemsReplaceSchema.parse({
      items: [furnitureItem({ name: ' 测试-勿用-床 ', brandModel: '测试-勿用-品牌', referenceValue: '1200.50', note: '测试-勿用-备注' })],
      expectedVersion: 0,
    });
    expect(parsed.items[0].name).toBe('测试-勿用-床');
    expect(parsed.items[0].referenceValue).toBe('1200.50');
    expect(parsed.items[0].brandModel).toBe('测试-勿用-品牌');
    expect(furnitureItemsReplaceSchema.parse({ items: [], expectedVersion: 0 }).items).toHaveLength(0);
  });

  it('拒绝 JSON number 参考价值、非法分类/状态、未知字段与缺失或负数 expectedVersion', () => {
    for (const payload of [
      { items: [furnitureItem({ referenceValue: 1200.5 })], expectedVersion: 0 },
      { items: [furnitureItem({ category: 'DECORATION' })], expectedVersion: 0 },
      { items: [furnitureItem({ status: 'DONE' })], expectedVersion: 0 },
      { items: [furnitureItem({ unknownField: true })], expectedVersion: 0 },
      { items: [] },
      { items: [], expectedVersion: -1 },
    ]) {
      expect(() => furnitureItemsReplaceSchema.parse(payload)).toThrow();
    }
  });

  it('vacant_days 为只读计算字段：任意写载荷递归出现即 400 VACANT_DAYS_READONLY', () => {
    for (const payload of [{ vacantDays: 1 }, { items: [{ vacant_days: 1 }] }, { nested: [{ VacantDays: 1 }] }]) {
      let errorCode: string | null = null;
      try {
        assertNoVacantDays(payload);
      } catch (error) {
        expect(error).toBeInstanceOf(DomainHttpException);
        errorCode = (error as DomainHttpException).errorCode;
      }
      expect(errorCode).toBe('VACANT_DAYS_READONLY');
    }
    assertNoVacantDays({ items: [furnitureItem()], expectedVersion: 0 });
  });
});
