import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REFINED_RENT_CAP_RATIO,
  DEFAULT_UNIT_PRICE_MAX,
  DEFAULT_UNIT_PRICE_MIN,
  MoneyGuardError,
  RentPricingError,
  calculateMonthlyRent,
  compareMoney,
  resolveEffectivePricingPolicy,
  resolveRenewalPricing,
  validateRoomPricing,
  type EffectivePricingPolicy,
} from '../src';

function createBasePolicy(overrides: Partial<EffectivePricingPolicy> = {}): EffectivePricingPolicy {
  return {
    unitPriceMin: DEFAULT_UNIT_PRICE_MIN,
    unitPriceMax: DEFAULT_UNIT_PRICE_MAX,
    publicUnitPrice: null,
    assessedRent: null,
    refinedRentCapRatio: DEFAULT_REFINED_RENT_CAP_RATIO,
    sourceScope: 'PROJECT',
    keySources: { unitPriceMin: 'PROJECT', unitPriceMax: 'PROJECT', refinedRentCapRatio: 'PROJECT' },
    ...overrides,
  };
}

function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

describe('RQ-003 租金与定价纯领域规则', () => {
  describe('calculateMonthlyRent（面积 × 单价与 ROUND_HALF_UP）', () => {
    it('按面积 × 单价计算标准算例与舍入边界', () => {
      expect(calculateMonthlyRent('75.00', '16.00')).toBe('1200.00');
      expect(calculateMonthlyRent('75.00', '18.00')).toBe('1350.00');
      expect(calculateMonthlyRent('75.33', '16.55')).toBe('1246.71');
      expect(calculateMonthlyRent('75.01', '16.50')).toBe('1237.67');
    });

    it('拒绝非正面积、非法单价、超过 2 位小数单价、浮点与遮蔽值', () => {
      expect(() => calculateMonthlyRent('0.00', '16.00')).toThrowError(RentPricingError);
      expect(() => calculateMonthlyRent('-10.00', '16.00')).toThrowError(/PRICING_AREA_REQUIRED/);
      expect(() => calculateMonthlyRent('75.00', '0.00')).toThrowError(/PRICING_UNIT_PRICE_INVALID/);
      expect(() => calculateMonthlyRent('75.00', '16.123')).toThrowError(/PRICING_UNIT_PRICE_INVALID/);
      expect(() => calculateMonthlyRent('75.00', 16.5 as unknown as string)).toThrowError(MoneyGuardError);
      expect(() => calculateMonthlyRent('***', '16.00')).toThrowError(MoneyGuardError);
      expect(() => calculateMonthlyRent('75.00', '已脱敏')).toThrowError(MoneyGuardError);
    });
  });

  describe('validateRoomPricing（首批区间、公示单价、精装 80% 上限与同价约束）', () => {
    it('首批单价 16.00~18.00 闭区间边界校验', () => {
      const policy = createBasePolicy();
      const atMin = validateRoomPricing({ areaSqm: '75.00', unitPrice: '16.00', isFurnishedDecoration: false, policy });
      expect(atMin.passed).toBe(true);
      expect(atMin.monthlyRent).toBe('1200.00');
      expect(atMin.violations).toEqual([]);
      expect(atMin.pendingCollectionFields).toEqual(['publicUnitPrice', 'assessedRent']);

      const atMax = validateRoomPricing({ areaSqm: '75.00', unitPrice: '18.00', isFurnishedDecoration: false, policy });
      expect(atMax.passed).toBe(true);
      expect(atMax.monthlyRent).toBe('1350.00');

      const belowMin = validateRoomPricing({ areaSqm: '75.00', unitPrice: '15.99', isFurnishedDecoration: false, policy });
      expect(belowMin.passed).toBe(false);
      expect(belowMin.violations[0]?.code).toBe('PRICING_UNIT_PRICE_OUT_OF_RANGE');

      const aboveMax = validateRoomPricing({ areaSqm: '75.00', unitPrice: '18.01', isFurnishedDecoration: false, policy });
      expect(aboveMax.passed).toBe(false);
      expect(aboveMax.violations[0]?.code).toBe('PRICING_UNIT_PRICE_OUT_OF_RANGE');
    });

    it('待采集字段为 null 时跳过对应上限校验并列入 pendingCollectionFields，传入时严格拦截', () => {
      const withPublic = createBasePolicy({ publicUnitPrice: '17.50' });
      expect(validateRoomPricing({ areaSqm: '75.00', unitPrice: '17.50', isFurnishedDecoration: false, policy: withPublic }).passed).toBe(true);
      const exceedPublic = validateRoomPricing({ areaSqm: '75.00', unitPrice: '17.51', isFurnishedDecoration: false, policy: withPublic });
      expect(exceedPublic.passed).toBe(false);
      expect(exceedPublic.violations.map((v) => v.code)).toEqual(['PRICING_EXCEEDS_PUBLIC_UNIT_PRICE']);
      expect(exceedPublic.pendingCollectionFields).toEqual(['assessedRent']);
    });

    it('精装房校验 月租 <= 评估租金 × 0.8000（含 ROUND_HALF_UP 舍入），非精装不触发', () => {
      const policy = createBasePolicy({ assessedRent: '1500.00' });
      const passAtCap = validateRoomPricing({ areaSqm: '75.00', unitPrice: '16.00', isFurnishedDecoration: true, policy });
      expect(passAtCap.passed).toBe(true);
      expect(passAtCap.maxAllowedRent).toBe('1200.00');

      const exceedCap = validateRoomPricing({ areaSqm: '75.01', unitPrice: '16.00', isFurnishedDecoration: true, policy });
      expect(exceedCap.passed).toBe(false);
      expect(exceedCap.monthlyRent).toBe('1200.16');
      expect(exceedCap.violations.map((v) => v.code)).toEqual(['PRICING_EXCEEDS_REFINED_CAP']);

      const nonFurnished = validateRoomPricing({ areaSqm: '75.01', unitPrice: '16.00', isFurnishedDecoration: false, policy });
      expect(nonFurnished.passed).toBe(true);
      expect(nonFurnished.maxAllowedRent).toBeNull();

      const roundingDown = validateRoomPricing({ areaSqm: '75.00', unitPrice: '16.00', isFurnishedDecoration: true, policy: createBasePolicy({ assessedRent: '1500.03' }) });
      expect(roundingDown.maxAllowedRent).toBe('1200.02');

      const roundingUp = validateRoomPricing({ areaSqm: '75.00', unitPrice: '16.00', isFurnishedDecoration: true, policy: createBasePolicy({ assessedRent: '1500.07' }) });
      expect(roundingUp.maxAllowedRent).toBe('1200.06');
    });

    it('策略区间倒挂时返回 PRICING_RULE_RANGE_INVALID；单位整租与个人租同价', () => {
      const inverted = createBasePolicy({ unitPriceMin: '18.50', unitPriceMax: '18.00' });
      const resInverted = validateRoomPricing({ areaSqm: '75.00', unitPrice: '18.00', isFurnishedDecoration: false, policy: inverted });
      expect(resInverted.passed).toBe(false);
      expect(resInverted.violations[0]?.code).toBe('PRICING_RULE_RANGE_INVALID');

      const policy = createBasePolicy({ publicUnitPrice: '18.00', assessedRent: '1700.00' });
      const ind = validateRoomPricing({ areaSqm: '75.00', unitPrice: '17.00', isFurnishedDecoration: true, policy, leaseMode: 'INDIVIDUAL' });
      const ent = validateRoomPricing({ areaSqm: '75.00', unitPrice: '17.00', isFurnishedDecoration: true, policy, leaseMode: 'ENTERPRISE' });
      expect(ent).toEqual(ind);
    });
  });

  describe('resolveEffectivePricingPolicy（PROJECT > BUILDING > ROOM 与户型覆盖）', () => {
    it('按三级与户型优先级合并叶子键，未配置 null 列不覆盖上层值', () => {
      const policy = resolveEffectivePricingPolicy(
        [
          { scopeType: 'PROJECT', scopeId: 'proj-1', layoutScopeKey: 'ALL', unitPriceMin: '16.00', unitPriceMax: '18.00', publicUnitPrice: '17.80', assessedRent: null, refinedRentCapRatio: '0.8000' },
          { scopeType: 'BUILDING', scopeId: 'bld-1', layoutScopeKey: 'TWO_BEDROOM', unitPriceMin: null, unitPriceMax: '17.50', publicUnitPrice: null, assessedRent: '1600.00', refinedRentCapRatio: null },
          { scopeType: 'BUILDING', scopeId: 'bld-1', layoutScopeKey: 'ALL', unitPriceMin: '16.20', unitPriceMax: null, publicUnitPrice: null, assessedRent: null, refinedRentCapRatio: null },
          { scopeType: 'ROOM', scopeId: 'room-1', layoutScopeKey: 'ALL', unitPriceMin: null, unitPriceMax: null, publicUnitPrice: '17.20', assessedRent: null, refinedRentCapRatio: null },
        ],
        { projectId: 'proj-1', buildingId: 'bld-1', roomId: 'room-1', layoutType: 'TWO_BEDROOM' },
      );

      expect(policy.unitPriceMin).toBe('16.20');
      expect(policy.unitPriceMax).toBe('17.50');
      expect(policy.publicUnitPrice).toBe('17.20');
      expect(policy.assessedRent).toBe('1600.00');
      expect(policy.refinedRentCapRatio).toBe('0.8000');
      expect(policy.keySources.unitPriceMin).toBe('BUILDING');
      expect(policy.keySources.unitPriceMax).toBe('BUILDING');
      expect(policy.keySources.publicUnitPrice).toBe('ROOM');
      expect(policy.keySources.refinedRentCapRatio).toBe('PROJECT');
    });
  });

  describe('resolveRenewalPricing（续租租金不变）', () => {
    it('省略或回传相等金额时沿用原合同快照；传入不同值或无原单价时传新单价一律拒绝', () => {
      expect(resolveRenewalPricing({ originalMonthlyRent: '1200.00', originalUnitPrice: '16.00' })).toEqual({ monthlyRent: '1200.00', unitPrice: '16.00', inherited: true });
      expect(resolveRenewalPricing({ originalMonthlyRent: '1200.00', originalUnitPrice: '16.00', newMonthlyRent: '1200', newUnitPrice: '16' })).toEqual({ monthlyRent: '1200.00', unitPrice: '16.00', inherited: true });
      expect(() => resolveRenewalPricing({ originalMonthlyRent: '1200.00', originalUnitPrice: '16.00', newMonthlyRent: '1350.00' })).toThrowError(/RENEWAL_RENT_CHANGE_NOT_ALLOWED/);
      expect(() => resolveRenewalPricing({ originalMonthlyRent: '1200.00', originalUnitPrice: null, newUnitPrice: '16.00' })).toThrowError(/RENEWAL_RENT_CHANGE_NOT_ALLOWED/);
    });
  });

  describe('基于属性的测试（单调性、同价不变性、重算幂等，seed=20261208）', () => {
    it('面积与单价单调非减、单位整租与个人租同价、重复计算幂等', () => {
      const rand = createPrng(20261208);
      const policy = createBasePolicy({ publicUnitPrice: '18.00', assessedRent: '3000.00' });
      const formatCents = (cents: number): string => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;

      for (let i = 0; i < 60; i += 1) {
        const areaCentsA = Math.floor(rand() * 8000) + 2000;
        const areaCentsB = areaCentsA + Math.floor(rand() * 2000);
        const priceCentsA = Math.floor(rand() * 200) + 1600;
        const priceCentsB = priceCentsA + Math.floor(rand() * (1800 - priceCentsA + 1));
        const areaA = formatCents(areaCentsA);
        const areaB = formatCents(areaCentsB);
        const priceA = formatCents(priceCentsA);
        const priceB = formatCents(priceCentsB);

        const rentAA = calculateMonthlyRent(areaA, priceA);
        expect(compareMoney(calculateMonthlyRent(areaB, priceA), rentAA)).toBeGreaterThanOrEqual(0);
        expect(compareMoney(calculateMonthlyRent(areaA, priceB), rentAA)).toBeGreaterThanOrEqual(0);
        expect(calculateMonthlyRent(areaA, priceA)).toBe(rentAA);

        const ind = validateRoomPricing({ areaSqm: areaA, unitPrice: priceA, isFurnishedDecoration: true, policy, leaseMode: 'INDIVIDUAL' });
        const ent = validateRoomPricing({ areaSqm: areaA, unitPrice: priceA, isFurnishedDecoration: true, policy, leaseMode: 'ENTERPRISE' });
        expect(ent.monthlyRent).toBe(ind.monthlyRent);
        expect(ent.passed).toBe(ind.passed);
      }
    });
  });
});
