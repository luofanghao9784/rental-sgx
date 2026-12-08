import { describe, expect, it } from 'vitest';
import { DomainHttpException } from '../../src/common/http-envelope';
import {
  appliesToLayout,
  assertNoRangeInversion,
  resolveEffectiveRange,
  type PricingRangeRuleRow,
  type PricingRangeTarget,
  type PricingScopeChain,
} from '../../src/pricing/pricing-rule-range';
import {
  mergeRuleValues,
  pickPrimaryMoneyChange,
  toPricingRuleValues,
  toRuleAuditSnapshot,
} from '../../src/pricing/pricing-rule-merge';
import { pricingRuleUpdateBodySchema } from '../../src/pricing/pricing.schemas';

const PROJECT_ID = '11111111-1111-4111-8111-111111111179';
const BUILDING_ID = '22222222-2222-4222-8222-222222222179';
const ROOM_ID = '33333333-3333-4333-8333-333333333179';
const CHAIN_PROJECT: PricingScopeChain = { projectId: PROJECT_ID, buildingId: null, roomId: null };
const CHAIN_ROOM: PricingScopeChain = { projectId: PROJECT_ID, buildingId: BUILDING_ID, roomId: ROOM_ID };

function parseBody(overrides: Record<string, unknown> = {}) {
  return pricingRuleUpdateBodySchema.parse({
    scopeType: 'PROJECT',
    scopeId: PROJECT_ID,
    expectedVersion: null,
    reason: '测试-勿用-初始化定价规则',
    ...overrides,
  });
}

function ruleRow(overrides: Partial<PricingRangeRuleRow> = {}): PricingRangeRuleRow {
  return { scopeType: 'PROJECT', scopeId: PROJECT_ID, layoutScopeKey: 'ALL', unitPriceMin: null, unitPriceMax: null, ...overrides };
}

function target(chain: PricingScopeChain, layoutScopeKey: PricingRangeTarget['layoutScopeKey']): PricingRangeTarget {
  return { chain, layoutScopeKey };
}

function captureRangeError(fn: () => void): DomainHttpException {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainHttpException) return error;
    throw error;
  }
  throw new Error('预期抛出 DomainHttpException，但实际未抛出');
}

describe('RQ-003 定价规则写入请求体（§6.1/§6.2）', () => {
  it('缺省键保留、显式 null 清空本层覆写、金额与比率只收十进制字符串', () => {
    const kept = parseBody();
    expect(kept.unitPriceMin).toBeUndefined();
    expect(kept.layoutScopeKey).toBeUndefined();
    expect(kept.expectedVersion).toBeNull();
    const cleared = parseBody({ unitPriceMin: null, publicUnitPrice: null, refinedRentCapRatio: null });
    expect(cleared.unitPriceMin).toBeNull();
    expect(cleared.publicUnitPrice).toBeNull();
    const set = parseBody({
      layoutScopeKey: 'TWO_BEDROOM',
      unitPriceMin: '16.00',
      unitPriceMax: '18.00',
      publicUnitPrice: '17.50',
      assessedRent: '1500.00',
      refinedRentCapRatio: '0.8000',
      expectedVersion: 3,
    });
    expect(set).toMatchObject({ layoutScopeKey: 'TWO_BEDROOM', unitPriceMin: '16.00', publicUnitPrice: '17.50', refinedRentCapRatio: '0.8000', expectedVersion: 3 });
  });

  it('拒绝 JSON number 金额、非正金额、越界比率、未知键、负版本与空原因', () => {
    const invalidBodies: Record<string, unknown>[] = [
      { unitPriceMin: 16 },
      { assessedRent: '1500.000' },
      { unitPriceMin: '-1.00' },
      { unitPriceMin: '0.00' },
      { refinedRentCapRatio: '0.0000' },
      { refinedRentCapRatio: '1.0001' },
      { unexpectedField: true },
      { expectedVersion: -1 },
      { reason: '   ' },
    ];
    for (const invalid of invalidBodies) {
      expect(() => parseBody(invalid)).toThrow();
    }
  });
});

describe('RQ-003 定价规则区间合并与防倒挂（§4.2）', () => {
  it('同层户型专项优先、缺键继承同层 ALL、跨层非空覆盖，候选替换同身份既有行', () => {
    const rows: PricingRangeRuleRow[] = [
      ruleRow({ unitPriceMin: '15.00', unitPriceMax: '19.00' }),
      ruleRow({ scopeType: 'BUILDING', scopeId: BUILDING_ID, unitPriceMax: '18.00' }),
      ruleRow({ scopeType: 'ROOM', scopeId: ROOM_ID, layoutScopeKey: 'TWO_BEDROOM', unitPriceMin: '16.00' }),
    ];
    const candidate = ruleRow({ unitPriceMin: '15.50', unitPriceMax: '19.00' });
    expect(resolveEffectiveRange(rows, candidate, CHAIN_ROOM, 'ALL')).toEqual({ unitPriceMin: '15.50', unitPriceMax: '18.00' });
    expect(resolveEffectiveRange(rows, candidate, CHAIN_ROOM, 'TWO_BEDROOM')).toEqual({ unitPriceMin: '16.00', unitPriceMax: '18.00' });
    expect(resolveEffectiveRange([ruleRow({ unitPriceMax: '18.00' })], ruleRow({ unitPriceMin: '20.00', unitPriceMax: '21.00' }), CHAIN_PROJECT, 'ALL')).toEqual({ unitPriceMin: '20.00', unitPriceMax: '21.00' });
    expect(appliesToLayout('ALL', 'THREE_BEDROOM')).toBe(true);
    expect(appliesToLayout('TWO_BEDROOM', 'THREE_BEDROOM')).toBe(false);
  });

  it('双侧齐全且下限大于上限判倒挂，任一侧为 NULL 时跳过', () => {
    const rows: PricingRangeRuleRow[] = [ruleRow({ scopeType: 'BUILDING', scopeId: BUILDING_ID, unitPriceMax: '18.00' })];
    const targetChain: PricingRangeTarget = target({ projectId: PROJECT_ID, buildingId: BUILDING_ID, roomId: null }, 'ALL');
    const error = captureRangeError(() => assertNoRangeInversion(rows, ruleRow({ unitPriceMin: '19.00', unitPriceMax: '20.00' }), [targetChain]));
    expect(error.errorCode).toBe('PRICING_RULE_RANGE_INVALID');
    expect(error.getStatus()).toBe(400);
    expect(error.details?.[0]).toMatchObject({ unitPriceMin: '19.00', unitPriceMax: '18.00' });
    const nullRows: PricingRangeRuleRow[] = [ruleRow({ unitPriceMax: '18.00' })];
    expect(() => assertNoRangeInversion(nullRows, ruleRow({ scopeType: 'BUILDING', scopeId: BUILDING_ID, unitPriceMin: '17.00' }), [targetChain])).not.toThrow();
  });

  it('ALL 候选影响户型专项子级，户型专项候选不影响其他户型', () => {
    const rows: PricingRangeRuleRow[] = [
      ruleRow({ scopeType: 'ROOM', scopeId: ROOM_ID, layoutScopeKey: 'TWO_BEDROOM', unitPriceMax: '16.50' }),
      ruleRow({ unitPriceMax: '18.00' }),
    ];
    const allCandidate = ruleRow({ unitPriceMin: '17.00' });
    expect(() => assertNoRangeInversion(rows, allCandidate, [target(CHAIN_ROOM, 'ALL')])).not.toThrow();
    expect(captureRangeError(() => assertNoRangeInversion(rows, allCandidate, [target(CHAIN_ROOM, 'TWO_BEDROOM')])).errorCode).toBe('PRICING_RULE_RANGE_INVALID');
    expect(() => assertNoRangeInversion([ruleRow({ unitPriceMax: '18.00' })], ruleRow({ layoutScopeKey: 'TWO_BEDROOM', unitPriceMin: '19.00' }), [target(CHAIN_PROJECT, 'THREE_BEDROOM')])).not.toThrow();
  });
});

describe('RQ-003 规则三态合并与审计金额口径（§4.2/§6.3）', () => {
  it('缺省键保留既有值、显式 null 清空、字符串写入本层覆写', () => {
    const existing = { unitPriceMin: '16.00', unitPriceMax: '18.00', publicUnitPrice: '17.50', assessedRent: '1500.00', refinedRentCapRatio: '0.8000' };
    expect(toPricingRuleValues(null)).toEqual({ unitPriceMin: null, unitPriceMax: null, publicUnitPrice: null, assessedRent: null, refinedRentCapRatio: null });
    expect(mergeRuleValues(existing, {})).toEqual(existing);
    expect(mergeRuleValues(existing, { unitPriceMin: null, assessedRent: null })).toMatchObject({ unitPriceMin: null, unitPriceMax: '18.00', assessedRent: null });
    expect(mergeRuleValues(existing, { unitPriceMax: '19.50', refinedRentCapRatio: '0.9000' })).toMatchObject({ unitPriceMax: '19.50', refinedRentCapRatio: '0.9000' });
  });

  it('审计快照保留 null 真值，主变动金额按公示→评估→上限→下限优先级，仅比率记 0.00/0.00', () => {
    const meta = { scopeType: 'ROOM' as const, scopeId: ROOM_ID, layoutScopeKey: 'ALL' as const, ruleKey: 'rent_price_cap', version: 2 };
    const before = toRuleAuditSnapshot(toPricingRuleValues(null), { ...meta, version: 1 });
    const after = toRuleAuditSnapshot({ unitPriceMin: '16.00', unitPriceMax: '18.00', publicUnitPrice: '17.50', assessedRent: null, refinedRentCapRatio: '0.8000' }, meta);
    expect(before).toMatchObject({ publicUnitPrice: null, assessedRent: null, unitPriceMax: null, version: 1 });
    expect(pickPrimaryMoneyChange(null, after)).toEqual({ amountBefore: '0.00', amountAfter: '17.50' });
    const noPublic = { ...after, publicUnitPrice: null, assessedRent: null, unitPriceMax: '18.00' };
    expect(pickPrimaryMoneyChange(noPublic, { ...noPublic, unitPriceMax: '19.00' })).toEqual({ amountBefore: '18.00', amountAfter: '19.00' });
    const ratioChanged = { ...noPublic, refinedRentCapRatio: '0.8500' };
    expect(pickPrimaryMoneyChange(noPublic, ratioChanged)).toEqual({ amountBefore: '0.00', amountAfter: '0.00' });
  });
});
