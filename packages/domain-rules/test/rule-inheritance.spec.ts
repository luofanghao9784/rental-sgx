import { describe, expect, it } from 'vitest';
import { resolveEffectiveRules, type ScopedRuleEntry } from '../src/rule-inheritance';

const entries: ScopedRuleEntry[] = [
  {
    scopeType: 'PROJECT',
    scopeId: 'project-1',
    ruleKey: 'rent_price_cap',
    businessType: null,
    rulePayload: { publicPricePerSqm: '18.00', refinedRatio: '0.80' },
  },
  {
    scopeType: 'BUILDING',
    scopeId: 'building-15',
    ruleKey: 'rent_price_cap',
    businessType: null,
    rulePayload: { publicPricePerSqm: '17.00' },
  },
  {
    scopeType: 'ROOM',
    scopeId: 'room-1501',
    ruleKey: 'rent_price_cap',
    businessType: null,
    rulePayload: { refinedRatio: '0.75' },
  },
  {
    scopeType: 'PROJECT',
    scopeId: 'project-1',
    ruleKey: 'deposit_amount',
    businessType: null,
    rulePayload: { amount: '1000.00' },
  },
  {
    scopeType: 'PROJECT',
    scopeId: 'project-2',
    ruleKey: 'rent_price_cap',
    businessType: null,
    rulePayload: { publicPricePerSqm: '99.00' },
  },
];

describe('规则继承（项目 > 楼栋 > 房间）', () => {
  it('按叶子键合并，并记录每个键的来源层级', () => {
    const results = resolveEffectiveRules(entries, {
      projectId: 'project-1',
      buildingId: 'building-15',
      roomId: 'room-1501',
    });
    const priceCap = results.find((item) => item.ruleKey === 'rent_price_cap');

    expect(priceCap?.ruleKey).toBe('rent_price_cap');
    expect(priceCap?.effectiveValue).toEqual({
      publicPricePerSqm: '17.00',
      refinedRatio: '0.75',
    });
    expect(priceCap?.keySources).toEqual({
      publicPricePerSqm: 'BUILDING',
      refinedRatio: 'ROOM',
    });
    expect(priceCap?.sourceScope).toBe('ROOM');
  });

  it('只给项目时，项目层生效', () => {
    const results = resolveEffectiveRules(entries, { projectId: 'project-1' });
    const priceCap = results.find((item) => item.ruleKey === 'rent_price_cap');

    expect(priceCap?.effectiveValue).toEqual({
      publicPricePerSqm: '18.00',
      refinedRatio: '0.80',
    });
    expect(priceCap?.sourceScope).toBe('PROJECT');
  });

  it('其他项目的规则不参与合并', () => {
    const results = resolveEffectiveRules(entries, { projectId: 'project-2' });

    expect(results).toHaveLength(1);
    expect(results[0].effectiveValue).toEqual({ publicPricePerSqm: '99.00' });
  });

  it('楼栋 / 房间 id 不匹配时不生效', () => {
    const results = resolveEffectiveRules(entries, {
      projectId: 'project-1',
      buildingId: 'building-16',
      roomId: 'room-1601',
    });
    const priceCap = results.find((item) => item.ruleKey === 'rent_price_cap');

    expect(priceCap?.effectiveValue).toEqual({
      publicPricePerSqm: '18.00',
      refinedRatio: '0.80',
    });
    expect(priceCap?.sourceScope).toBe('PROJECT');
  });

  it('结果按 ruleKey 排序，多条规则都返回', () => {
    const results = resolveEffectiveRules(entries, { projectId: 'project-1' });

    expect(results.map((item) => item.ruleKey)).toEqual(['deposit_amount', 'rent_price_cap']);
    expect(results[0].effectiveValue).toEqual({ amount: '1000.00' });
  });

  it('businessType 不匹配的条目被过滤掉', () => {
    const typed: ScopedRuleEntry[] = [
      {
        scopeType: 'PROJECT',
        scopeId: 'project-1',
        ruleKey: 'rent_price_cap',
        businessType: 'COMMERCIAL',
        rulePayload: { publicPricePerSqm: '30.00' },
      },
      {
        scopeType: 'PROJECT',
        scopeId: 'project-1',
        ruleKey: 'rent_price_cap',
        businessType: 'RESIDENTIAL',
        rulePayload: { publicPricePerSqm: '18.00' },
      },
    ];

    const [residential] = resolveEffectiveRules(typed, {
      projectId: 'project-1',
      businessType: 'RESIDENTIAL',
    });
    expect(residential.effectiveValue).toEqual({ publicPricePerSqm: '18.00' });

    const [commercial] = resolveEffectiveRules(typed, {
      projectId: 'project-1',
      businessType: 'COMMERCIAL',
    });
    expect(commercial.effectiveValue).toEqual({ publicPricePerSqm: '30.00' });
  });

  it('没有任何匹配条目时返回空数组', () => {
    expect(resolveEffectiveRules(entries, { projectId: 'project-404' })).toEqual([]);
  });
});
