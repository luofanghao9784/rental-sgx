import { describe, expect, it } from 'vitest';
import { cohabitantCreateSchema, cohabitantRemoveQuerySchema } from '../../src/tenant/tenant-write.schemas';

const validInput = { name: '测试-勿用-同住人', idCard: '110101201001011234', phone: '13700137008', relation: '子女', expectedTenantVersion: 0 };

describe('同住人写接口请求契约（RQ-005 §6.1）', () => {
  it('新增契约必填同住人四项信息与期望版本，拒绝空值与未知字段', () => {
    expect(cohabitantCreateSchema.parse(validInput)).toEqual(validInput);
    const invalid: unknown[] = [
      { ...validInput, name: '' }, { ...validInput, idCard: '' }, { ...validInput, phone: '' }, { ...validInput, relation: '' },
      { ...validInput, expectedTenantVersion: undefined }, { ...validInput, expectedTenantVersion: -1 }, { ...validInput, expectedTenantVersion: 1.5 },
      { ...validInput, tenantId: '测试-勿用-越权字段' },
    ];
    for (const input of invalid) expect(cohabitantCreateSchema.safeParse(input).success).toBe(false);
  });

  it('删除契约从 query 强制转换期望版本，缺失、负数与小数一律拒绝', () => {
    expect(cohabitantRemoveQuerySchema.parse({ expectedTenantVersion: '3' })).toEqual({ expectedTenantVersion: 3 });
    for (const query of [{}, { expectedTenantVersion: '-1' }, { expectedTenantVersion: '1.5' }, { expectedTenantVersion: '测试-勿用' }]) {
      expect(cohabitantRemoveQuerySchema.safeParse(query).success).toBe(false);
    }
  });
});
