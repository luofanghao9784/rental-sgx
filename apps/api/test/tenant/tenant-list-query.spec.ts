import { describe, expect, it } from 'vitest';
import { tenantListQuerySchema } from '../../src/tenant/tenant.schemas';

describe('租客列表查询契约（Zod schema）', () => {
  it('缺省参数使用第 1 页、每页 20 条且不带筛选，未知参数被忽略', () => {
    expect(tenantListQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
    expect(tenantListQuerySchema.parse({ unexpected: '1', projectId: 'x' })).toEqual({ page: 1, pageSize: 20 });
  });

  it('字符串页码被解析为整数，关键词去除首尾空白', () => {
    expect(tenantListQuerySchema.parse({ page: '2', pageSize: '50', stage: 'APPROVED', keyword: '  关键词  ' }))
      .toEqual({ page: 2, pageSize: 50, stage: 'APPROVED', keyword: '关键词' });
  });

  it('页码越界或非数字被拒绝', () => {
    for (const bad of [{ page: '0' }, { page: '-1' }, { page: 'abc' }, { pageSize: '0' }, { pageSize: '101' }]) {
      expect(tenantListQuerySchema.safeParse(bad).success).toBe(false);
    }
  });

  it('未被确认的阶段枚举被拒绝', () => {
    expect(tenantListQuerySchema.safeParse({ stage: 'ARCHIVED' }).success).toBe(false);
    expect(tenantListQuerySchema.safeParse({ stage: 'PENDING_FINAL' }).success).toBe(true);
  });

  it('关键词长度上限 64，超出被拒绝且边界值通过', () => {
    expect(tenantListQuerySchema.safeParse({ keyword: 'x'.repeat(65) }).success).toBe(false);
    expect(tenantListQuerySchema.parse({ keyword: 'x'.repeat(64) })).toEqual({ page: 1, pageSize: 20, keyword: 'x'.repeat(64) });
  });

});
