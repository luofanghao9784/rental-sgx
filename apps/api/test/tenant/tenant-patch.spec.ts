import { describe, expect, it } from 'vitest';
import { tenantPatchSchema } from '../../src/tenant/tenant-write.schemas';

describe('租客资料更新契约（RQ-005 §6.1 PATCH 与 §7 AC-2）', () => {
  it('允许部分字段与 expectedVersion，未提交字段不注入默认值', () => {
    const parsed = tenantPatchSchema.parse({ archiveLabel: '测试-勿用-改档', expectedVersion: 0 });
    expect(parsed).toEqual({ archiveLabel: '测试-勿用-改档', expectedVersion: 0 });
  });

  it('拒绝未知字段、同住人字段与缺失的 expectedVersion', () => {
    expect(tenantPatchSchema.safeParse({ expectedVersion: 0, unknownField: '测试-勿用' }).success).toBe(false);
    expect(tenantPatchSchema.safeParse({ expectedVersion: 0, cohabitants: [] }).success).toBe(false);
    expect(tenantPatchSchema.safeParse({ archiveLabel: '测试-勿用-改档' }).success).toBe(false);
    expect(tenantPatchSchema.safeParse({ expectedVersion: -1 }).success).toBe(false);
  });

  it('材料清单可整体提交且 fileId 可空，缺件交由服务端全量复核查出', () => {
    const parsed = tenantPatchSchema.parse({ expectedVersion: 1, materials: [{ materialType: 'ID_CARD_FRONT' }] });
    expect(parsed.materials).toEqual([{ materialType: 'ID_CARD_FRONT' }]);
    expect(tenantPatchSchema.safeParse({ expectedVersion: 1, materials: [{ materialType: 'UNKNOWN' }] }).success).toBe(false);
  });
});
