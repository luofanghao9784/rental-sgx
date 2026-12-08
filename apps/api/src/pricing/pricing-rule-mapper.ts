import type { PricingRule } from '@prisma/client';
import { toMoneyStr, toRateStr } from '@sgx/domain-rules/money';
import type { EffectivePricingPolicy, LayoutScopeKey, PendingPricingField, PricingRuleInput } from '@sgx/domain-rules/rent-pricing';
import { DomainHttpException } from '../common/http-envelope';

const LAYOUT_SCOPE_KEYS: readonly string[] = ['ALL', 'TWO_BEDROOM', 'THREE_BEDROOM'];

/** 规则行 layoutScopeKey 为 String（TBD-PRICE-03 冻结为三种枚举字面量），落库值需按领域枚举归一。 */
export function normalizeLayoutScopeKey(value: string): LayoutScopeKey {
  if (LAYOUT_SCOPE_KEYS.includes(value)) return value as LayoutScopeKey;
  throw new DomainHttpException(500, 'INTERNAL_ERROR', `无法识别的定价规则户型作用域：${value}`);
}

/** GET/PUT /pricing-rules 的响应条目（金额/比率一律十进制字符串，version 供 CAS 回填）。 */
export interface PricingRulePayload {
  id: string;
  projectId: string;
  scopeType: PricingRule['scopeType'];
  scopeId: string;
  ruleKey: string;
  layoutScopeKey: LayoutScopeKey;
  unitPriceMin: string | null;
  unitPriceMax: string | null;
  publicUnitPrice: string | null;
  assessedRent: string | null;
  refinedRentCapRatio: string | null;
  version: number;
  updatedBy: string;
  updatedAt: string;
}

export type PricingRuleRow = Pick<
  PricingRule,
  | 'id'
  | 'projectId'
  | 'scopeType'
  | 'scopeId'
  | 'ruleKey'
  | 'layoutScopeKey'
  | 'unitPriceMin'
  | 'unitPriceMax'
  | 'publicUnitPrice'
  | 'assessedRent'
  | 'refinedRentCapRatio'
  | 'version'
  | 'updatedBy'
  | 'updatedAt'
>;

/** 落库行 → 领域规则输入：NULL 键由 resolveEffectiveRules 视为「本层未覆写、继承上级」。 */
export function toPricingRuleInput(rule: PricingRuleRow): PricingRuleInput {
  return {
    scopeType: rule.scopeType,
    scopeId: rule.scopeId,
    layoutScopeKey: normalizeLayoutScopeKey(rule.layoutScopeKey),
    unitPriceMin: rule.unitPriceMin === null ? null : toMoneyStr(rule.unitPriceMin),
    unitPriceMax: rule.unitPriceMax === null ? null : toMoneyStr(rule.unitPriceMax),
    publicUnitPrice: rule.publicUnitPrice === null ? null : toMoneyStr(rule.publicUnitPrice),
    assessedRent: rule.assessedRent === null ? null : toMoneyStr(rule.assessedRent),
    refinedRentCapRatio: rule.refinedRentCapRatio === null ? null : toRateStr(rule.refinedRentCapRatio),
  };
}

/** 落库行 → 接口响应条目（Decimal 转字符串，时间转 ISO 字符串）。 */
export function toPricingRulePayload(rule: PricingRuleRow): PricingRulePayload {
  return {
    id: rule.id,
    projectId: rule.projectId,
    scopeType: rule.scopeType,
    scopeId: rule.scopeId,
    ruleKey: rule.ruleKey,
    layoutScopeKey: normalizeLayoutScopeKey(rule.layoutScopeKey),
    unitPriceMin: rule.unitPriceMin === null ? null : toMoneyStr(rule.unitPriceMin),
    unitPriceMax: rule.unitPriceMax === null ? null : toMoneyStr(rule.unitPriceMax),
    publicUnitPrice: rule.publicUnitPrice === null ? null : toMoneyStr(rule.publicUnitPrice),
    assessedRent: rule.assessedRent === null ? null : toMoneyStr(rule.assessedRent),
    refinedRentCapRatio: rule.refinedRentCapRatio === null ? null : toRateStr(rule.refinedRentCapRatio),
    version: rule.version,
    updatedBy: rule.updatedBy,
    updatedAt: rule.updatedAt.toISOString(),
  };
}

/** 有效策略中尚未采集的上限字段（RQ-003 §4.3：NULL 跳过校验并回填待采集清单）。 */
export function pendingPricingFields(policy: EffectivePricingPolicy): PendingPricingField[] {
  const pending: PendingPricingField[] = [];
  if (policy.publicUnitPrice === null) pending.push('publicUnitPrice');
  if (policy.assessedRent === null) pending.push('assessedRent');
  return pending;
}
