import type { PricingRule } from '@prisma/client';
import { compareMoney } from '@sgx/domain-rules/money';
import type { LayoutScopeKey } from '@sgx/domain-rules/rent-pricing';
import { DomainHttpException } from '../common/http-envelope';

/** 区间校验只需规则的层级、作用域与区间两列（金额已归一为十进制字符串）。 */
export interface PricingRangeRuleRow {
  scopeType: PricingRule['scopeType'];
  scopeId: string;
  layoutScopeKey: LayoutScopeKey;
  unitPriceMin: string | null;
  unitPriceMax: string | null;
}

export interface PricingScopeChain {
  projectId: string;
  buildingId: string | null;
  roomId: string | null;
}

export interface PricingRangeTarget {
  chain: PricingScopeChain;
  layoutScopeKey: LayoutScopeKey;
}

export interface PricingRange {
  unitPriceMin: string | null;
  unitPriceMax: string | null;
}

const CUSTOM_CODE = 'PRICING_RULE_RANGE_INVALID';

function isSameRuleIdentity(a: PricingRangeRuleRow, b: PricingRangeRuleRow): boolean {
  return a.scopeType === b.scopeType && a.scopeId === b.scopeId && a.layoutScopeKey === b.layoutScopeKey;
}

/** 规则是否命中目标户型：ALL 始终生效，户型专项仅命中同户型（RQ-003 §4.2）。 */
export function appliesToLayout(ruleLayout: LayoutScopeKey, targetLayout: LayoutScopeKey): boolean {
  return ruleLayout === 'ALL' || ruleLayout === targetLayout;
}

type PricingScopeTier = PricingRule['scopeType'];

function chainLevels(chain: PricingScopeChain): { scopeType: PricingScopeTier; scopeId: string }[] {
  const levels: { scopeType: PricingScopeTier; scopeId: string }[] = [{ scopeType: 'PROJECT', scopeId: chain.projectId }];
  if (chain.buildingId !== null) levels.push({ scopeType: 'BUILDING', scopeId: chain.buildingId });
  if (chain.roomId !== null) levels.push({ scopeType: 'ROOM', scopeId: chain.roomId });
  return levels;
}

/**
 * 合并候选规则 + 既有规则链，求目标链路的有效区间：同层户型专项覆写优先、缺键继承同层 ALL；
 * 跨层下层非空键覆盖上层（RQ-003 §4.2 PROJECT < BUILDING < ROOM）。
 */
export function resolveEffectiveRange(
  rows: readonly PricingRangeRuleRow[],
  candidate: PricingRangeRuleRow,
  chain: PricingScopeChain,
  layoutScopeKey: LayoutScopeKey,
): PricingRange {
  const merged = rows.filter((row) => !isSameRuleIdentity(row, candidate));
  merged.push(candidate);
  let unitPriceMin: string | null = null;
  let unitPriceMax: string | null = null;
  for (const level of chainLevels(chain)) {
    const applicable = merged.filter(
      (row) => row.scopeType === level.scopeType && row.scopeId === level.scopeId && appliesToLayout(row.layoutScopeKey, layoutScopeKey),
    );
    const base = applicable.find((row) => row.layoutScopeKey === 'ALL');
    const specific = layoutScopeKey === 'ALL' ? undefined : applicable.find((row) => row.layoutScopeKey === layoutScopeKey);
    const levelMin = specific?.unitPriceMin ?? base?.unitPriceMin ?? null;
    const levelMax = specific?.unitPriceMax ?? base?.unitPriceMax ?? null;
    if (levelMin !== null) unitPriceMin = levelMin;
    if (levelMax !== null) unitPriceMax = levelMax;
  }
  return { unitPriceMin, unitPriceMax };
}

/** 落库前区间防倒挂：任一受影响链路的有效区间下限大于上限即 400 PRICING_RULE_RANGE_INVALID。 */
export function assertNoRangeInversion(
  rows: readonly PricingRangeRuleRow[],
  candidate: PricingRangeRuleRow,
  targets: readonly PricingRangeTarget[],
): void {
  for (const target of targets) {
    if (!appliesToLayout(candidate.layoutScopeKey, target.layoutScopeKey)) continue;
    const range = resolveEffectiveRange(rows, candidate, target.chain, target.layoutScopeKey);
    if (range.unitPriceMin === null || range.unitPriceMax === null) continue;
    if (compareMoney(range.unitPriceMin, range.unitPriceMax) > 0) {
      throw new DomainHttpException(400, CUSTOM_CODE, '定价规则区间下限不能大于上限', [
        {
          scopeType: target.layoutScopeKey === 'ALL' ? 'PROJECT' : 'ROOM',
          scopeId: target.chain.roomId ?? target.chain.buildingId ?? target.chain.projectId,
          layoutScopeKey: target.layoutScopeKey,
          unitPriceMin: range.unitPriceMin,
          unitPriceMax: range.unitPriceMax,
        },
      ]);
    }
  }
}
