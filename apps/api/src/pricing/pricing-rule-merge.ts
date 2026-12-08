import type { PricingRule } from '@prisma/client';
import { toMoneyStr, toRateStr } from '@sgx/domain-rules/money';
import type { LayoutScopeKey } from '@sgx/domain-rules/rent-pricing';

/** 规则五列金额/比率的十进制字符串视图（落库行 → 可比较、可审计的稳定口径）。 */
export interface PricingRuleValues {
  unitPriceMin: string | null;
  unitPriceMax: string | null;
  publicUnitPrice: string | null;
  assessedRent: string | null;
  refinedRentCapRatio: string | null;
}

export type PricingRulePatch = Partial<PricingRuleValues>;

export interface PricingRuleMeta {
  scopeType: PricingRule['scopeType'];
  scopeId: string;
  layoutScopeKey: LayoutScopeKey;
  ruleKey: string;
  version: number;
}

export function toPricingRuleValues(row: PricingRule | null): PricingRuleValues {
  return {
    unitPriceMin: row?.unitPriceMin == null ? null : toMoneyStr(row.unitPriceMin),
    unitPriceMax: row?.unitPriceMax == null ? null : toMoneyStr(row.unitPriceMax),
    publicUnitPrice: row?.publicUnitPrice == null ? null : toMoneyStr(row.publicUnitPrice),
    assessedRent: row?.assessedRent == null ? null : toMoneyStr(row.assessedRent),
    refinedRentCapRatio: row?.refinedRentCapRatio == null ? null : toRateStr(row.refinedRentCapRatio),
  };
}

/** RQ-003 §4.2：缺省键保留既有值，显式 null 清空本层覆写，字符串写入本层覆写。 */
export function mergeRuleValues(existing: PricingRuleValues, patch: PricingRulePatch): PricingRuleValues {
  const pick = <K extends keyof PricingRuleValues>(key: K): PricingRuleValues[K] =>
    patch[key] === undefined ? existing[key] : (patch[key] as PricingRuleValues[K]);
  return {
    unitPriceMin: pick('unitPriceMin'),
    unitPriceMax: pick('unitPriceMax'),
    publicUnitPrice: pick('publicUnitPrice'),
    assessedRent: pick('assessedRent'),
    refinedRentCapRatio: pick('refinedRentCapRatio'),
  };
}

export function toRuleAuditSnapshot(values: PricingRuleValues, meta: PricingRuleMeta): Record<string, unknown> {
  return {
    scopeType: meta.scopeType,
    scopeId: meta.scopeId,
    layoutScopeKey: meta.layoutScopeKey,
    ruleKey: meta.ruleKey,
    unitPriceMin: values.unitPriceMin,
    unitPriceMax: values.unitPriceMax,
    publicUnitPrice: values.publicUnitPrice,
    assessedRent: values.assessedRent,
    refinedRentCapRatio: values.refinedRentCapRatio,
    version: meta.version,
  };
}

/** 审计主变动金额优先级（RQ-003 §6.3）：publicUnitPrice → assessedRent → unitPriceMax → unitPriceMin，NULL 记 '0.00'。 */
export const PRIMARY_MONEY_FIELDS = ['publicUnitPrice', 'assessedRent', 'unitPriceMax', 'unitPriceMin'] as const;

function moneyOrDefault(value: unknown): string {
  return typeof value === 'string' ? value : '0.00';
}

export function pickPrimaryMoneyChange(
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
): { amountBefore: string; amountAfter: string } {
  for (const field of PRIMARY_MONEY_FIELDS) {
    const beforeValue = before?.[field] ?? null;
    const afterValue = after[field] ?? null;
    if (beforeValue !== afterValue) {
      return { amountBefore: moneyOrDefault(beforeValue), amountAfter: moneyOrDefault(afterValue) };
    }
  }
  return { amountBefore: '0.00', amountAfter: '0.00' };
}
