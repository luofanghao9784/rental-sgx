/**
 * 业务规则继承引擎。
 *
 * 移植自参考仓库 `packages/domain-rules/src/rule-inheritance.ts`，保留「按叶子键合并 + 记录来源层级」
 * 的解析方式，去掉全房通专属的四级层级（COMPANY > STORE > COMMUNITY > ROOM）
 * 与 `AUDIT_GATE` / `contract_gates` 的特例优先级。
 *
 * 时光序是「项目—楼栋—房间」三级档案（RQ-002），因此层级改为 PROJECT > BUILDING > ROOM。
 */
export type ScopeTier = 'PROJECT' | 'BUILDING' | 'ROOM';

export interface ScopedRuleEntry {
  scopeType: ScopeTier;
  scopeId: string;
  ruleKey: string;
  /** 业务类型；null 表示对所有业务类型生效。 */
  businessType: string | null;
  rulePayload: Record<string, unknown>;
}

export interface ResolvedRuleResult {
  ruleKey: string;
  effectiveValue: Record<string, unknown>;
  /** 整个规则最终生效的层级（优先级最高的那一条）。 */
  sourceScope: ScopeTier;
  /** 每个叶子键各自来自哪一层，供界面展示来源。 */
  keySources: Record<string, ScopeTier>;
}

/** 数值越小越先合并、越容易被上层覆盖。 */
const TIER_PRECEDENCE: Record<ScopeTier, number> = {
  PROJECT: 1,
  BUILDING: 2,
  ROOM: 3,
};

export function resolveEffectiveRules(
  entries: ScopedRuleEntry[],
  context: {
    projectId: string;
    buildingId?: string | null;
    roomId?: string | null;
    businessType?: string | null;
  },
): ResolvedRuleResult[] {
  const relevant = entries.filter((entry) => {
    if (context.businessType && entry.businessType && entry.businessType !== context.businessType) {
      return false;
    }
    if (entry.scopeType === 'PROJECT') return entry.scopeId === context.projectId;
    if (entry.scopeType === 'BUILDING') return Boolean(context.buildingId && entry.scopeId === context.buildingId);
    if (entry.scopeType === 'ROOM') return Boolean(context.roomId && entry.scopeId === context.roomId);
    return false;
  });

  const byKey = new Map<string, ScopedRuleEntry[]>();
  for (const entry of relevant) {
    const list = byKey.get(entry.ruleKey) ?? [];
    list.push(entry);
    byKey.set(entry.ruleKey, list);
  }

  const results: ResolvedRuleResult[] = [];
  for (const [ruleKey, list] of byKey.entries()) {
    const sorted = [...list].sort((a, b) => TIER_PRECEDENCE[a.scopeType] - TIER_PRECEDENCE[b.scopeType]);
    const effectiveValue: Record<string, unknown> = {};
    const keySources: Record<string, ScopeTier> = {};

    for (const item of sorted) {
      for (const [key, value] of Object.entries(item.rulePayload)) {
        effectiveValue[key] = value;
        keySources[key] = item.scopeType;
      }
    }

    results.push({
      ruleKey,
      effectiveValue,
      sourceScope: sorted[sorted.length - 1].scopeType,
      keySources,
    });
  }

  return results.sort((a, b) => a.ruleKey.localeCompare(b.ruleKey));
}
