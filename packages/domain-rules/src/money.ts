/**
 * 金额与比率的唯一入口。全仓禁止浮点运算。
 *
 * 移植自参考仓库 `packages/domain-rules/src/money.ts`，保留全部精度口径；
 * 去掉了参考仓库「房东应付四级净额拆分」这一全房通专属语义。
 *
 * 红线（交接文档 §10）：
 * - 全程 decimal.js，禁止浮点
 * - 金额 `Decimal(14,2)`，比率 `Decimal(14,4)`，统一 `ROUND_HALF_UP`
 */
import Decimal from 'decimal.js';

export type DecimalInput = Decimal.Value | { toString(): string };

/** 金额落库精度：Decimal(14,2)。 */
export const MONEY_PRECISION = 14;
export const MONEY_SCALE = 2;

/** 比率落库精度：Decimal(14,4)。 */
export const RATE_PRECISION = 14;
export const RATE_SCALE = 4;

/** 全仓统一的舍入方向。 */
export const MONEY_ROUNDING = Decimal.ROUND_HALF_UP;

export function toDecimal(value: DecimalInput): Decimal {
  return new Decimal(typeof value === 'object' && value !== null ? value.toString() : value);
}

/** 金额字符串，固定 2 位小数，ROUND_HALF_UP。 */
export function toMoneyStr(value: DecimalInput): string {
  return toDecimal(value).toDecimalPlaces(MONEY_SCALE, MONEY_ROUNDING).toFixed(MONEY_SCALE);
}

/** 比率字符串，固定 4 位小数，ROUND_HALF_UP。 */
export function toRateStr(value: DecimalInput): string {
  return toDecimal(value).toDecimalPlaces(RATE_SCALE, MONEY_ROUNDING).toFixed(RATE_SCALE);
}

export function addMoney(a: DecimalInput, b: DecimalInput): string {
  return toMoneyStr(toDecimal(a).plus(toDecimal(b)));
}

export function subMoney(a: DecimalInput, b: DecimalInput): string {
  return toMoneyStr(toDecimal(a).minus(toDecimal(b)));
}

export function mulMoney(a: DecimalInput, b: DecimalInput): string {
  return toMoneyStr(toDecimal(a).mul(toDecimal(b)));
}

/** 比率 × 金额，先按比率 4 位收敛再乘，避免中间精度漂移。 */
export function mulRate(amount: DecimalInput, rate: DecimalInput): string {
  return toMoneyStr(toDecimal(amount).mul(toDecimal(toRateStr(rate))));
}

export function compareMoney(a: DecimalInput, b: DecimalInput): number {
  return toDecimal(a).comparedTo(toDecimal(b));
}

export function isNegativeMoney(value: DecimalInput): boolean {
  return toDecimal(value).isNegative();
}

export function assertNonNegativeMoney(value: DecimalInput, fieldName: string): Decimal {
  const d = toDecimal(value);
  if (d.isNegative()) {
    throw new Error(`${fieldName} must be non-negative, got ${d.toString()}`);
  }
  return d;
}

/** 金额是否为 0（按 2 位小数口径比较，避免 0.001 这类残值被当成非零）。 */
export function isZeroMoney(value: DecimalInput): boolean {
  return toDecimal(value).toDecimalPlaces(MONEY_SCALE, MONEY_ROUNDING).isZero();
}
