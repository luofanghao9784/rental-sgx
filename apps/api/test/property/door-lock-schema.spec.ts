import { describe, expect, it } from 'vitest';
import { doorLockActionSchema } from '../../src/property/property-write.schemas';

describe('doorLockActionSchema（门锁开通/收回载荷契约）', () => {
  it('合法载荷保留 contractId/remark/expectedVersion 并拒绝未知字段', () => {
    const parsed = doorLockActionSchema.parse({ contractId: '00000000-0000-4000-8000-000000000001', remark: ' 测试-勿用-门锁开通 ', expectedVersion: 0 });
    expect(parsed).toEqual({ contractId: '00000000-0000-4000-8000-000000000001', remark: '测试-勿用-门锁开通', expectedVersion: 0 });
    expect(doorLockActionSchema.parse({ expectedVersion: 3 })).toEqual({ expectedVersion: 3 });
    expect(() => doorLockActionSchema.parse({ expectedVersion: 0, roomNumber: '15-01-04' })).toThrow();
  });

  it('拒绝非法 contractId、负版本、非整数版本与缺失 expectedVersion', () => {
    for (const payload of [{ expectedVersion: 0, contractId: 'not-uuid' }, { expectedVersion: -1 }, { expectedVersion: 1.5 }, {}]) {
      expect(() => doorLockActionSchema.parse(payload)).toThrow();
    }
  });
});
