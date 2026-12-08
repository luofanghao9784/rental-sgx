/**
 * RQ-009 智能电表纯领域规则（电价三级继承、先充值按读数增量扣费、低余额与归零断电阈值判定）。
 * 全程使用 `./money` 与 `./money-guard`（Decimal(14,2)/(14,4) + ROUND_HALF_UP），严禁浮点；明确不包含智能水表。
 */
import { addMoney, compareMoney, subMoney, toDecimal, toMoneyStr, toRateStr } from './money';
import { MoneyGuardError, assertSafeMoneyInput, assertSafeRateInput, guardMoneyStr, guardRateStr } from './money-guard';
import { resolveEffectiveRules, type ScopeTier, type ScopedRuleEntry } from './rule-inheritance';

export const SMART_METER_TARIFF_RULE_KEY = 'smart_meter_tariff';
export const DEFAULT_MARKUP_PER_KWH = '0.1000';
export const DEFAULT_LOW_BALANCE_THRESHOLD = '20.00';
export const POWER_OFF_THRESHOLD = '0.00';
export const MAX_LOW_BALANCE_ALERTS = 3;

export type MeterPowerState = 'ON' | 'OFF';
export type PendingMeterTariffField = 'utilityBasePrice';
export type SmartMeterRuleErrorCode = 'METER_READING_REGRESSION' | 'METER_UTILITY_PRICE_PENDING' | 'INVALID_AMOUNT';

export class SmartMeterRuleError extends Error {
  readonly code: SmartMeterRuleErrorCode;
  readonly actual?: string;
  readonly limit?: string;
  constructor(code: SmartMeterRuleErrorCode, message: string, details?: { actual?: string; limit?: string }) {
    super(`${code}: ${message}`);
    this.name = 'SmartMeterRuleError';
    this.code = code;
    this.actual = details?.actual;
    this.limit = details?.limit;
  }
}

export interface MeterTariffRuleInput {
  scopeType: ScopeTier; scopeId: string;
  utilityBasePrice?: string | null; markupPerKwh?: string | null; lowBalanceThreshold?: string | null;
}

export interface EffectiveMeterTariff {
  utilityBasePrice: string | null; markupPerKwh: string; effectiveUnitPrice: string | null; lowBalanceThreshold: string;
  pendingCollectionFields: PendingMeterTariffField[]; sourceScope: ScopeTier; keySources: Record<string, ScopeTier>;
}

export interface MeterBalanceStatus {
  balanceYuan: string; lowBalanceThreshold: string; isLowBalance: boolean;
  shouldTriggerLowBalanceAlert: boolean; shouldCutOffPower: boolean; shouldResolveAlertEpisode: boolean;
  nextPowerState: MeterPowerState;
}

export interface MeterReadingDeductionResult {
  prevReadingKwh: string; currReadingKwh: string; deltaKwh: string; effectiveUnitPrice: string | null;
  deductedAmount: string; balanceBefore: string; balanceAfter: string;
  triggeredLowBalance: boolean; triggeredPowerOff: boolean; powerState: MeterPowerState;
}

export interface MeterRechargeResult {
  amount: string; balanceBefore: string; balanceAfter: string; powerRestored: boolean;
  powerState: MeterPowerState; shouldResolveAlertEpisode: boolean; remainsLowBalance: boolean;
}

function guardPositiveRate(raw: string, fieldName: string, allowZero = false): string {
  try {
    const dec = assertSafeRateInput(raw, { fieldName, allowNumber: false });
    if (allowZero ? dec.isNegative() : dec.lte(0)) {
      throw new SmartMeterRuleError('INVALID_AMOUNT', `${fieldName} 必须${allowZero ? '大于等于 0' : '大于 0'}`, {
        actual: toRateStr(dec),
        limit: allowZero ? '>= 0.0000' : '> 0.0000',
      });
    }
    return guardRateStr(dec, { fieldName, allowNumber: false });
  } catch (error) {
    if (error instanceof SmartMeterRuleError || error instanceof MoneyGuardError) throw error;
    throw new SmartMeterRuleError('INVALID_AMOUNT', `${fieldName} 格式非法`);
  }
}

function guardPositiveMoney(raw: string, fieldName: string): string {
  try {
    const dec = assertSafeMoneyInput(raw, { fieldName, allowNumber: false });
    if (compareMoney(dec, '0.00') <= 0) {
      throw new SmartMeterRuleError('INVALID_AMOUNT', `${fieldName} 必须大于 0.00`, { actual: toMoneyStr(dec), limit: '> 0.00' });
    }
    return guardMoneyStr(dec, { fieldName, allowNumber: false });
  } catch (error) {
    if (error instanceof SmartMeterRuleError || error instanceof MoneyGuardError) throw error;
    throw new SmartMeterRuleError('INVALID_AMOUNT', `${fieldName} 格式非法`);
  }
}

export function resolveEffectiveMeterTariff(
  rules: MeterTariffRuleInput[],
  context: { projectId: string; buildingId?: string | null; roomId?: string | null },
): EffectiveMeterTariff {
  const entries: ScopedRuleEntry[] = rules.map((rule) => {
    const payload: Record<string, unknown> = {};
    if (rule.utilityBasePrice != null) payload.utilityBasePrice = guardPositiveRate(rule.utilityBasePrice, 'utilityBasePrice', false);
    if (rule.markupPerKwh != null) payload.markupPerKwh = guardPositiveRate(rule.markupPerKwh, 'markupPerKwh', true);
    if (rule.lowBalanceThreshold != null) payload.lowBalanceThreshold = guardPositiveMoney(rule.lowBalanceThreshold, 'lowBalanceThreshold');
    return { scopeType: rule.scopeType, scopeId: rule.scopeId, ruleKey: SMART_METER_TARIFF_RULE_KEY, businessType: null, rulePayload: payload };
  });

  const resolved = resolveEffectiveRules(entries, {
    projectId: context.projectId, buildingId: context.buildingId, roomId: context.roomId, businessType: null,
  }).find((item) => item.ruleKey === SMART_METER_TARIFF_RULE_KEY);

  const eff = resolved?.effectiveValue ?? {};
  const utilityBasePrice = typeof eff.utilityBasePrice === 'string' ? eff.utilityBasePrice : null;
  const markupPerKwh = typeof eff.markupPerKwh === 'string' ? eff.markupPerKwh : DEFAULT_MARKUP_PER_KWH;
  const lowBalanceThreshold = typeof eff.lowBalanceThreshold === 'string' ? eff.lowBalanceThreshold : DEFAULT_LOW_BALANCE_THRESHOLD;
  const effectiveUnitPrice = utilityBasePrice !== null ? toRateStr(toDecimal(utilityBasePrice).plus(toDecimal(markupPerKwh))) : null;

  const keySources: Record<string, ScopeTier> = {
    markupPerKwh: resolved?.keySources.markupPerKwh ?? 'PROJECT',
    lowBalanceThreshold: resolved?.keySources.lowBalanceThreshold ?? 'PROJECT',
  };
  if (resolved?.keySources.utilityBasePrice) keySources.utilityBasePrice = resolved.keySources.utilityBasePrice;

  return {
    utilityBasePrice, markupPerKwh, effectiveUnitPrice, lowBalanceThreshold,
    pendingCollectionFields: utilityBasePrice === null ? ['utilityBasePrice'] : [],
    sourceScope: resolved?.sourceScope ?? 'PROJECT',
    keySources,
  };
}

export function evaluateMeterBalanceStatus(input: {
  balanceYuan: string; lowBalanceThreshold?: string; currentPowerState?: MeterPowerState;
}): MeterBalanceStatus {
  const balanceYuan = guardMoneyStr(input.balanceYuan, { fieldName: 'balanceYuan', allowNumber: false });
  const lowBalanceThreshold = input.lowBalanceThreshold !== undefined
    ? guardPositiveMoney(input.lowBalanceThreshold, 'lowBalanceThreshold')
    : DEFAULT_LOW_BALANCE_THRESHOLD;
  const currentPowerState: MeterPowerState = input.currentPowerState ?? 'ON';
  const shouldCutOffPower = compareMoney(balanceYuan, POWER_OFF_THRESHOLD) <= 0;
  const isLowBalance = compareMoney(balanceYuan, lowBalanceThreshold) < 0;
  return {
    balanceYuan, lowBalanceThreshold, isLowBalance,
    shouldTriggerLowBalanceAlert: compareMoney(balanceYuan, POWER_OFF_THRESHOLD) > 0 && isLowBalance,
    shouldCutOffPower,
    shouldResolveAlertEpisode: compareMoney(balanceYuan, lowBalanceThreshold) >= 0,
    nextPowerState: shouldCutOffPower ? 'OFF' : currentPowerState,
  };
}

export function calculateMeterReadingDeduction(input: {
  prevReadingKwh: string;
  currReadingKwh: string;
  balanceBefore: string;
  tariff: Pick<EffectiveMeterTariff, 'utilityBasePrice' | 'effectiveUnitPrice' | 'lowBalanceThreshold'>;
  currentPowerState?: MeterPowerState;
}): MeterReadingDeductionResult {
  const prevReadingKwh = guardPositiveRate(input.prevReadingKwh, 'prevReadingKwh', true);
  const currReadingKwh = guardPositiveRate(input.currReadingKwh, 'currReadingKwh', true);
  const balanceBefore = guardMoneyStr(input.balanceBefore, { fieldName: 'balanceBefore', allowNumber: false });
  const deltaDec = toDecimal(currReadingKwh).minus(toDecimal(prevReadingKwh));
  if (deltaDec.isNegative()) {
    throw new SmartMeterRuleError('METER_READING_REGRESSION', '新电表读数不得低于上次读数', { actual: currReadingKwh, limit: prevReadingKwh });
  }

  const deltaKwh = toRateStr(deltaDec);
  let deductedAmount = '0.00';
  const safeEffectiveUnitPrice = input.tariff.effectiveUnitPrice !== null
    ? guardPositiveRate(input.tariff.effectiveUnitPrice, 'effectiveUnitPrice', false)
    : null;
  if (!deltaDec.isZero()) {
    if (input.tariff.utilityBasePrice === null || safeEffectiveUnitPrice === null) {
      throw new SmartMeterRuleError('METER_UTILITY_PRICE_PENDING', '供电局基准电价待采集，拒绝非零用量算费');
    }
    deductedAmount = toMoneyStr(deltaDec.mul(toDecimal(safeEffectiveUnitPrice)));
  }

  const balanceAfter = subMoney(balanceBefore, deductedAmount);
  const status = evaluateMeterBalanceStatus({
    balanceYuan: balanceAfter, lowBalanceThreshold: input.tariff.lowBalanceThreshold, currentPowerState: input.currentPowerState,
  });
  return {
    prevReadingKwh, currReadingKwh, deltaKwh, effectiveUnitPrice: safeEffectiveUnitPrice, deductedAmount,
    balanceBefore, balanceAfter,
    triggeredLowBalance: status.shouldTriggerLowBalanceAlert,
    triggeredPowerOff: status.shouldCutOffPower,
    powerState: status.nextPowerState,
  };
}

export function calculateMeterRecharge(input: {
  balanceBefore: string; amount: string; currentPowerState: MeterPowerState; lowBalanceThreshold?: string;
}): MeterRechargeResult {
  const balanceBefore = guardMoneyStr(input.balanceBefore, { fieldName: 'balanceBefore', allowNumber: false });
  const amount = guardPositiveMoney(input.amount, 'amount');
  const lowBalanceThreshold = input.lowBalanceThreshold !== undefined
    ? guardPositiveMoney(input.lowBalanceThreshold, 'lowBalanceThreshold')
    : DEFAULT_LOW_BALANCE_THRESHOLD;
  const balanceAfter = addMoney(balanceBefore, amount);
  const isPositiveAfter = compareMoney(balanceAfter, POWER_OFF_THRESHOLD) > 0;
  return {
    amount, balanceBefore, balanceAfter,
    powerRestored: input.currentPowerState === 'OFF' && isPositiveAfter,
    powerState: isPositiveAfter ? 'ON' : input.currentPowerState,
    shouldResolveAlertEpisode: compareMoney(balanceAfter, lowBalanceThreshold) >= 0,
    remainsLowBalance: isPositiveAfter && compareMoney(balanceAfter, lowBalanceThreshold) < 0,
  };
}
