import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { DomainHttpException } from '../../src/common/http-envelope';
import {
  normalizeLayoutScopeKey,
  pendingPricingFields,
  toPricingRuleInput,
  toPricingRulePayload,
  type PricingRuleRow,
} from '../../src/pricing/pricing-rule-mapper';
import { pricingRuleListQuerySchema } from '../../src/pricing/pricing.schemas';

const RULE_ID = '99999999-9999-4999-8999-999999999179';
const PROJECT_ID = '11111111-1111-4111-8111-111111111179';
const BUILDING_ID = '22222222-2222-4222-8222-222222222179';
const FIXED_TIME = new Date('2026-12-08T00:00:00.000Z');

function ruleRow(overrides: Partial<PricingRuleRow> = {}): PricingRuleRow {
  return {
    id: RULE_ID,
    projectId: PROJECT_ID,
    scopeType: 'PROJECT',
    scopeId: PROJECT_ID,
    ruleKey: 'rent_price_cap',
    layoutScopeKey: 'ALL',
    unitPriceMin: new Prisma.Decimal('16.00'),
    unitPriceMax: new Prisma.Decimal('18.00'),
    publicUnitPrice: new Prisma.Decimal('17.50'),
    assessedRent: null,
    refinedRentCapRatio: new Prisma.Decimal('0.8000'),
    version: 3,
    updatedBy: RULE_ID,
    updatedAt: FIXED_TIME,
    ...overrides,
  };
}

describe('RQ-003 定价规则只读契约（Zod + 落库映射）', () => {
  it('规则列表查询参数允许缺省过滤，并拒绝非法枚举、非 UUID 与孤立 scopeId', () => {
    expect(pricingRuleListQuerySchema.parse({})).toEqual({});
    expect(
      pricingRuleListQuerySchema.parse({ scopeType: 'BUILDING', scopeId: BUILDING_ID, layoutScopeKey: 'TWO_BEDROOM' }),
    ).toMatchObject({ scopeType: 'BUILDING', scopeId: BUILDING_ID, layoutScopeKey: 'TWO_BEDROOM' });
    expect(() => pricingRuleListQuerySchema.parse({ scopeType: 'TENANT' })).toThrow();
    expect(() => pricingRuleListQuerySchema.parse({ scopeType: 'ROOM', scopeId: 'not-a-uuid' })).toThrow();
    expect(() => pricingRuleListQuerySchema.parse({ scopeId: BUILDING_ID })).toThrow();
  });

  it('领域输入映射把 Decimal 转十进制字符串，NULL 键保留为未覆写', () => {
    expect(toPricingRuleInput(ruleRow())).toEqual({
      scopeType: 'PROJECT',
      scopeId: PROJECT_ID,
      layoutScopeKey: 'ALL',
      unitPriceMin: '16.00',
      unitPriceMax: '18.00',
      publicUnitPrice: '17.50',
      assessedRent: null,
      refinedRentCapRatio: '0.8000',
    });
    expect(toPricingRuleInput(ruleRow({ layoutScopeKey: 'THREE_BEDROOM', unitPriceMin: null }))).toMatchObject({
      layoutScopeKey: 'THREE_BEDROOM',
      unitPriceMin: null,
    });
  });

  it('接口响应映射输出十进制字符串、version 与 ISO 时间戳', () => {
    expect(toPricingRulePayload(ruleRow())).toEqual({
      id: RULE_ID,
      projectId: PROJECT_ID,
      scopeType: 'PROJECT',
      scopeId: PROJECT_ID,
      ruleKey: 'rent_price_cap',
      layoutScopeKey: 'ALL',
      unitPriceMin: '16.00',
      unitPriceMax: '18.00',
      publicUnitPrice: '17.50',
      assessedRent: null,
      refinedRentCapRatio: '0.8000',
      version: 3,
      updatedBy: RULE_ID,
      updatedAt: '2026-12-08T00:00:00.000Z',
    });
  });

  it('待采集字段随有效策略 NULL 变化', () => {
    const policy = {
      unitPriceMin: '16.00',
      unitPriceMax: '18.00',
      publicUnitPrice: null,
      assessedRent: '9000.00',
      refinedRentCapRatio: '0.8000',
      sourceScope: 'PROJECT' as const,
      keySources: {},
    };
    expect(pendingPricingFields(policy)).toEqual(['publicUnitPrice']);
    expect(pendingPricingFields({ ...policy, assessedRent: null })).toEqual(['publicUnitPrice', 'assessedRent']);
  });

  it('非法户型作用域按内部错误处理', () => {
    expect(normalizeLayoutScopeKey('TWO_BEDROOM')).toBe('TWO_BEDROOM');
    try {
      normalizeLayoutScopeKey('STORE');
      expect.unreachable('未知户型作用域应抛错');
    } catch (error) {
      expect(error).toBeInstanceOf(DomainHttpException);
      expect((error as DomainHttpException).getStatus()).toBe(500);
    }
  });
});
