/**
 * 原型展示格式化。
 *
 * 金额一律先经 `@sgx/domain-rules` 的 Decimal 工具收敛成两位小数字符串，
 * 再在这里加千分位。本文件不做任何浮点运算，也不允许调用方传 number 参与计算。
 *
 * 这里走子路径 `@sgx/domain-rules/money` 而不是包根：子路径的 exports 指向源码，
 * `pnpm test` 不需要先 `pnpm build` 产出 dist 就能解析。
 */
import { mulMoney, toDecimal, toMoneyStr, toRateStr } from '@sgx/domain-rules/money';

export type MoneyInput = string | number;

/** `1200` → `1,200.00`；负数保留符号。 */
export function formatMoney(value: MoneyInput): string {
  const text = toMoneyStr(value);
  const negative = text.startsWith('-');
  const body = negative ? text.slice(1) : text;
  const [integer, fraction] = body.split('.');
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${grouped}.${fraction}`;
}

/** 带人民币符号的金额。 */
export function formatYuan(value: MoneyInput): string {
  const text = formatMoney(value);
  return text.startsWith('-') ? `-¥${text.slice(1)}` : `¥${text}`;
}

/** 面积保留两位小数并带单位。 */
export function formatArea(value: MoneyInput): string {
  return `${toMoneyStr(value)} ㎡`;
}

/** 单价（元/㎡/月）保留两位小数并带单位。 */
export function formatUnitPrice(value: MoneyInput): string {
  return `${toMoneyStr(value)} 元/㎡/月`;
}

/** 比率按百分比展示：`0.0200` → `2.00%`。 */
export function formatRate(value: MoneyInput): string {
  return `${formatMoney(mulMoney(toRateStr(value), '100'))}%`;
}

/** 天数展示。 */
export function formatDays(days: number): string {
  return `${days} 天`;
}

/** 计数展示，带千分位。 */
export function formatCount(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 出租率展示：`96 / 120` → `80.00%`。全程 Decimal，不做浮点除法。 */
export function formatOccupancy(numerator: number, denominator: number): string {
  if (denominator === 0) return '0.00%';
  const ratio = toDecimal(String(numerator)).div(toDecimal(String(denominator))).mul(100);
  return `${toMoneyStr(ratio)}%`;
}
