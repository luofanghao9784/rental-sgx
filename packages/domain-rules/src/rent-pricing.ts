/**
 * RQ-003 租金与定价纯领域规则（面积×单价、三级继承、三重上限校验、同价与续租不变）。
 * 全程使用 `@sgx/domain-rules/money` 与 `money-guard`（Decimal(14,2)/(14,4) + ROUND_HALF_UP），严禁浮点。
 */
import { compareMoney, mulMoney, mulRate } from './money';
import { MoneyGuardError, assertSafeMoneyInput, assertSafeRateInput, guardMoneyStr, guardRateStr } from './money-guard';
import { resolveEffectiveRules, type ScopeTier, type ScopedRuleEntry } from './rule-inheritance';

export type LeaseMode = 'INDIVIDUAL' | 'ENTERPRISE';
export type LayoutScopeKey = 'ALL' | 'TWO_BEDROOM' | 'THREE_BEDROOM';
export type PendingPricingField = 'publicUnitPrice' | 'assessedRent';

export const DEFAULT_UNIT_PRICE_MIN = '16.00';
export const DEFAULT_UNIT_PRICE_MAX = '18.00';
export const DEFAULT_REFINED_RENT_CAP_RATIO = '0.8000';
export const RENT_PRICE_CAP_RULE_KEY = 'rent_price_cap';

export type PricingErrorCode =
  | 'PRICING_AREA_REQUIRED'
  | 'PRICING_UNIT_PRICE_INVALID'
  | 'PRICING_RULE_RANGE_INVALID'
  | 'PRICING_UNIT_PRICE_OUT_OF_RANGE'
  | 'PRICING_EXCEEDS_PUBLIC_UNIT_PRICE'
  | 'PRICING_EXCEEDS_REFINED_CAP'
  | 'RENEWAL_RENT_CHANGE_NOT_ALLOWED';

export class RentPricingError extends Error {
  readonly code: PricingErrorCode;
  readonly actual?: string;
  readonly limit?: string;
  constructor(code: PricingErrorCode, message: string, details?: { actual?: string; limit?: string }) {
    super(`${code}: ${message}`);
    this.name = 'RentPricingError';
    this.code = code;
    this.actual = details?.actual;
    this.limit = details?.limit;
  }
}

export interface EffectivePricingPolicy {
  unitPriceMin: string;
  unitPriceMax: string;
  publicUnitPrice: string | null;
  assessedRent: string | null;
  refinedRentCapRatio: string;
  sourceScope: ScopeTier;
  keySources: Record<string, ScopeTier>;
}

export interface PricingViolation {
  code: Exclude<PricingErrorCode, 'RENEWAL_RENT_CHANGE_NOT_ALLOWED'>;
  message: string;
  actual: string;
  limit: string;
}

export interface PricingRuleInput {
  scopeType: ScopeTier;
  scopeId: string;
  layoutScopeKey: LayoutScopeKey;
  unitPriceMin?: string | null;
  unitPriceMax?: string | null;
  publicUnitPrice?: string | null;
  assessedRent?: string | null;
  refinedRentCapRatio?: string | null;
}

const TWO_DECIMAL_PATTERN = /^\d+(?:\.\d{1,2})?$/;

function parsePositiveDecimal(
  raw: string,
  fieldName: string,
  code: 'PRICING_AREA_REQUIRED' | 'PRICING_UNIT_PRICE_INVALID',
  message: string,
  requireTwoDecimals: boolean,
): string {
  try {
    const dec = assertSafeMoneyInput(raw, { fieldName, allowNumber: false });
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (compareMoney(dec, '0.00') <= 0 || (requireTwoDecimals && !TWO_DECIMAL_PATTERN.test(trimmed))) {
      throw new RentPricingError(code, message, { actual: String(raw), limit: '> 0.00' });
    }
    return guardMoneyStr(dec, { fieldName, allowNumber: false });
  } catch (error) {
    if (error instanceof RentPricingError) throw error;
    if (error instanceof MoneyGuardError && (error.code === 'FLOAT_MONEY_FORBIDDEN' || error.code === 'MASKED_VALUE_FORBIDDEN')) throw error;
    throw new RentPricingError(code, message, { actual: String(raw), limit: '> 0.00' });
  }
}

export function calculateMonthlyRent(areaSqm: string, unitPrice: string): string {
  const safeArea = parsePositiveDecimal(areaSqm, 'areaSqm', 'PRICING_AREA_REQUIRED', '房间面积必须大于 0', false);
  const safeUnitPrice = parsePositiveDecimal(unitPrice, 'unitPrice', 'PRICING_UNIT_PRICE_INVALID', '单价必须为正数且最多保留 2 位小数', true);
  return mulMoney(safeArea, safeUnitPrice);
}

export function resolveEffectivePricingPolicy(
  rules: PricingRuleInput[],
  context: { projectId: string; buildingId?: string | null; roomId?: string | null; layoutType?: Exclude<LayoutScopeKey, 'ALL'> | null; fallbackMin?: string | null; fallbackMax?: string | null },
): EffectivePricingPolicy {
  const sortedRules = [...rules].sort((a, b) => (a.layoutScopeKey === 'ALL' ? 0 : 1) - (b.layoutScopeKey === 'ALL' ? 0 : 1));
  const entries: ScopedRuleEntry[] = sortedRules.map((rule) => {
    const payload: Record<string, unknown> = {};
    if (rule.unitPriceMin != null) payload.unitPriceMin = guardMoneyStr(rule.unitPriceMin, { allowNumber: false });
    if (rule.unitPriceMax != null) payload.unitPriceMax = guardMoneyStr(rule.unitPriceMax, { allowNumber: false });
    if (rule.publicUnitPrice != null) payload.publicUnitPrice = guardMoneyStr(rule.publicUnitPrice, { allowNumber: false });
    if (rule.assessedRent != null) payload.assessedRent = guardMoneyStr(rule.assessedRent, { allowNumber: false });
    if (rule.refinedRentCapRatio != null) payload.refinedRentCapRatio = guardRateStr(rule.refinedRentCapRatio, { allowNumber: false });
    return { scopeType: rule.scopeType, scopeId: rule.scopeId, ruleKey: RENT_PRICE_CAP_RULE_KEY, businessType: rule.layoutScopeKey === 'ALL' ? null : rule.layoutScopeKey, rulePayload: payload };
  });

  const resolved = resolveEffectiveRules(entries, { projectId: context.projectId, buildingId: context.buildingId, roomId: context.roomId, businessType: context.layoutType ?? null })
    .find((item) => item.ruleKey === RENT_PRICE_CAP_RULE_KEY);
  const eff = resolved?.effectiveValue ?? {};
  const keySources: Record<string, ScopeTier> = {
    unitPriceMin: resolved?.keySources.unitPriceMin ?? 'PROJECT',
    unitPriceMax: resolved?.keySources.unitPriceMax ?? 'PROJECT',
    refinedRentCapRatio: resolved?.keySources.refinedRentCapRatio ?? 'PROJECT',
  };
  if (resolved?.keySources.publicUnitPrice) keySources.publicUnitPrice = resolved.keySources.publicUnitPrice;
  if (resolved?.keySources.assessedRent) keySources.assessedRent = resolved.keySources.assessedRent;

  return {
    unitPriceMin: typeof eff.unitPriceMin === 'string' ? eff.unitPriceMin : (context.fallbackMin ?? DEFAULT_UNIT_PRICE_MIN),
    unitPriceMax: typeof eff.unitPriceMax === 'string' ? eff.unitPriceMax : (context.fallbackMax ?? DEFAULT_UNIT_PRICE_MAX),
    publicUnitPrice: typeof eff.publicUnitPrice === 'string' ? eff.publicUnitPrice : null,
    assessedRent: typeof eff.assessedRent === 'string' ? eff.assessedRent : null,
    refinedRentCapRatio: typeof eff.refinedRentCapRatio === 'string' ? eff.refinedRentCapRatio : DEFAULT_REFINED_RENT_CAP_RATIO,
    sourceScope: resolved?.sourceScope ?? 'PROJECT',
    keySources,
  };
}

export function validateRoomPricing(input: {
  areaSqm: string; unitPrice: string; isFurnishedDecoration: boolean; policy: EffectivePricingPolicy; leaseMode?: LeaseMode;
}): { monthlyRent: string; maxAllowedRent: string | null; passed: boolean; violations: PricingViolation[]; pendingCollectionFields: PendingPricingField[] } {
  // leaseMode（INDIVIDUAL / ENTERPRISE）保持单位整租与个人租同价，不改变计价与上限。
  void input.leaseMode;
  const { policy } = input;
  const violations: PricingViolation[] = [];
  const pendingCollectionFields: PendingPricingField[] = [];
  if (policy.publicUnitPrice === null) pendingCollectionFields.push('publicUnitPrice');
  if (policy.assessedRent === null) pendingCollectionFields.push('assessedRent');

  const safeMin = guardMoneyStr(policy.unitPriceMin, { fieldName: 'unitPriceMin', allowNumber: false });
  const safeMax = guardMoneyStr(policy.unitPriceMax, { fieldName: 'unitPriceMax', allowNumber: false });
  const safeRatio = guardRateStr(assertSafeRateInput(policy.refinedRentCapRatio, { fieldName: 'refinedRentCapRatio', allowNumber: false }), { allowNumber: false });
  const maxAllowedRent = input.isFurnishedDecoration && policy.assessedRent !== null
    ? mulRate(guardMoneyStr(policy.assessedRent, { fieldName: 'assessedRent', allowNumber: false }), safeRatio)
    : null;

  let safeArea: string | null = null;
  let safeUnitPrice: string | null = null;
  try { safeArea = parsePositiveDecimal(input.areaSqm, 'areaSqm', 'PRICING_AREA_REQUIRED', '房间面积必须大于 0', false); }
  catch (error) {
    if (error instanceof RentPricingError) violations.push({ code: 'PRICING_AREA_REQUIRED', message: error.message, actual: error.actual ?? '', limit: error.limit ?? '> 0.00' });
    else throw error;
  }
  try { safeUnitPrice = parsePositiveDecimal(input.unitPrice, 'unitPrice', 'PRICING_UNIT_PRICE_INVALID', '单价必须为正数且最多保留 2 位小数', true); }
  catch (error) {
    if (error instanceof RentPricingError) violations.push({ code: 'PRICING_UNIT_PRICE_INVALID', message: error.message, actual: error.actual ?? '', limit: error.limit ?? '> 0.00' });
    else throw error;
  }

  const monthlyRent = safeArea !== null && safeUnitPrice !== null ? mulMoney(safeArea, safeUnitPrice) : '0.00';
  if (compareMoney(safeMin, safeMax) > 0) {
    violations.push({ code: 'PRICING_RULE_RANGE_INVALID', message: `定价规则区间倒挂：下限 ${safeMin} 大于上限 ${safeMax}`, actual: safeMin, limit: safeMax });
  }
  if (safeUnitPrice !== null) {
    if (compareMoney(safeUnitPrice, safeMin) < 0) {
      violations.push({ code: 'PRICING_UNIT_PRICE_OUT_OF_RANGE', message: `单价 ${safeUnitPrice} 低于允许下限 ${safeMin} 元/㎡/月`, actual: safeUnitPrice, limit: safeMin });
    } else if (compareMoney(safeUnitPrice, safeMax) > 0) {
      violations.push({ code: 'PRICING_UNIT_PRICE_OUT_OF_RANGE', message: `单价 ${safeUnitPrice} 高于允许上限 ${safeMax} 元/㎡/月`, actual: safeUnitPrice, limit: safeMax });
    }
    if (policy.publicUnitPrice !== null) {
      const safePublic = guardMoneyStr(policy.publicUnitPrice, { fieldName: 'publicUnitPrice', allowNumber: false });
      if (compareMoney(safeUnitPrice, safePublic) > 0) {
        violations.push({ code: 'PRICING_EXCEEDS_PUBLIC_UNIT_PRICE', message: `单价 ${safeUnitPrice} 高于公示单价上限 ${safePublic} 元/㎡/月`, actual: safeUnitPrice, limit: safePublic });
      }
    }
  }
  if (safeArea !== null && safeUnitPrice !== null && input.isFurnishedDecoration && maxAllowedRent !== null && compareMoney(monthlyRent, maxAllowedRent) > 0) {
    violations.push({ code: 'PRICING_EXCEEDS_REFINED_CAP', message: `精装房月租 ${monthlyRent} 超过评估租金上限 ${maxAllowedRent}`, actual: monthlyRent, limit: maxAllowedRent });
  }
  return { monthlyRent, maxAllowedRent, passed: violations.length === 0, violations, pendingCollectionFields };
}

export function resolveRenewalPricing(input: {
  originalMonthlyRent: string; originalUnitPrice: string | null; newMonthlyRent?: string; newUnitPrice?: string;
}): { monthlyRent: string; unitPrice: string | null; inherited: true } {
  const baseMonthlyRent = guardMoneyStr(input.originalMonthlyRent, { fieldName: 'originalMonthlyRent', allowNumber: false });
  const baseUnitPrice = input.originalUnitPrice === null ? null : guardMoneyStr(input.originalUnitPrice, { fieldName: 'originalUnitPrice', allowNumber: false });
  if (input.newMonthlyRent !== undefined) {
    const nextMonthlyRent = guardMoneyStr(input.newMonthlyRent, { fieldName: 'newMonthlyRent', allowNumber: false });
    if (compareMoney(nextMonthlyRent, baseMonthlyRent) !== 0) {
      throw new RentPricingError('RENEWAL_RENT_CHANGE_NOT_ALLOWED', '续租租金必须沿用原合同月租，不允许变更', { actual: nextMonthlyRent, limit: baseMonthlyRent });
    }
  }
  if (input.newUnitPrice !== undefined) {
    const nextUnitPrice = guardMoneyStr(input.newUnitPrice, { fieldName: 'newUnitPrice', allowNumber: false });
    if (baseUnitPrice === null || compareMoney(nextUnitPrice, baseUnitPrice) !== 0) {
      throw new RentPricingError('RENEWAL_RENT_CHANGE_NOT_ALLOWED', '续租单价必须沿用原合同单价，不允许变更', { actual: nextUnitPrice, limit: baseUnitPrice ?? 'null' });
    }
  }
  return { monthlyRent: baseMonthlyRent, unitPrice: baseUnitPrice, inherited: true };
}
