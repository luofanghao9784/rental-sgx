import type { MeterTariffRule, Prisma } from '@prisma/client';
import { resolveEffectiveMeterTariff, type EffectiveMeterTariff, type MeterTariffRuleInput } from '@sgx/domain-rules/smart-meter';

/** 三级电价上下文：项目 > 楼栋 > 房间（RQ-009 §5.1/§6.2）。 */
export interface MeterTariffScopeContext {
  projectId: string;
  buildingId: string | null;
  roomId: string | null;
}

/** Prisma 行 -> 领域规则输入：Decimal 一律转十进制字符串，禁止浮点。 */
export function toMeterTariffRuleInput(
  rule: Pick<MeterTariffRule, 'scopeType' | 'scopeId' | 'utilityBasePrice' | 'markupPerKwh' | 'lowBalanceThreshold'>,
): MeterTariffRuleInput {
  return {
    scopeType: rule.scopeType,
    scopeId: rule.scopeId,
    utilityBasePrice: rule.utilityBasePrice === null ? null : rule.utilityBasePrice.toString(),
    markupPerKwh: rule.markupPerKwh === null ? null : rule.markupPerKwh.toString(),
    lowBalanceThreshold: rule.lowBalanceThreshold === null ? null : rule.lowBalanceThreshold.toString(),
  };
}

/** 只取与当前上下文相关的三级规则，再交给领域合并函数求有效电价。 */
export function buildEffectiveMeterTariff(
  rules: readonly MeterTariffRule[],
  context: MeterTariffScopeContext,
): EffectiveMeterTariff {
  const relevant = rules.filter((rule) => {
    if (rule.scopeType === 'PROJECT') return rule.scopeId === context.projectId;
    if (rule.scopeType === 'BUILDING') return context.buildingId !== null && rule.scopeId === context.buildingId;
    if (rule.scopeType === 'ROOM') return context.roomId !== null && rule.scopeId === context.roomId;
    return false;
  });
  return resolveEffectiveMeterTariff(relevant.map(toMeterTariffRuleInput), context);
}

/** 查询某房间上下文可能生效的全部电价规则（项目/楼栋/房间三档）。 */
export function meterTariffRuleScopeFilter(context: MeterTariffScopeContext): Prisma.MeterTariffRuleWhereInput {
  const scoped: Prisma.MeterTariffRuleWhereInput[] = [{ scopeType: 'PROJECT', scopeId: context.projectId }];
  if (context.buildingId !== null) scoped.push({ scopeType: 'BUILDING', scopeId: context.buildingId });
  if (context.roomId !== null) scoped.push({ scopeType: 'ROOM', scopeId: context.roomId });
  return { projectId: context.projectId, OR: scoped };
}
