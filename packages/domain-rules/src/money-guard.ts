import Decimal from 'decimal.js';
import { hasContactMaskMarker, isContactDisplayPlaceholder, isMaskedPlaceholder } from './masked-placeholder';
import {
  MONEY_PRECISION, MONEY_ROUNDING, MONEY_SCALE, RATE_PRECISION, RATE_SCALE,
  addMoney, mulMoney, mulRate, subMoney, toDecimal, toMoneyStr, toRateStr,
} from './money';

export const MONEY_GUARD_ERROR_CODES = {
  MONEY_REQUIRED: 'MONEY_REQUIRED',
  FLOAT_MONEY_FORBIDDEN: 'FLOAT_MONEY_FORBIDDEN',
  MASKED_VALUE_FORBIDDEN: 'MASKED_VALUE_FORBIDDEN',
  MONEY_INVALID_FORMAT: 'MONEY_INVALID_FORMAT',
  MONEY_PRECISION_EXCEEDED: 'MONEY_PRECISION_EXCEEDED',
} as const;

export type MoneyGuardErrorCode = (typeof MONEY_GUARD_ERROR_CODES)[keyof typeof MONEY_GUARD_ERROR_CODES];

export class MoneyGuardError extends Error {
  readonly code: MoneyGuardErrorCode;
  constructor(code: MoneyGuardErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'MoneyGuardError';
    this.code = code;
  }
}

export interface GuardInputOptions { fieldName?: string; allowNumber?: boolean; }
export interface FormatMoneyCellOptions extends GuardInputOptions { grouping?: boolean; currencySymbol?: string; }
export type ValidateMoneyCellResult = { ok: true; formatted: string } | { ok: false; code: MoneyGuardErrorCode; message: string };
export interface FloatMoneyViolation {
  code: 'FLOAT_MONEY_FORBIDDEN'; line: number; column: number; rule: string; snippet: string; filePath?: string;
}

const INVISIBLE_OR_BLANK = /[\p{White_Space}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
const STRICT_DECIMAL_PATTERN = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;
const NON_FINITE_TEXT_PATTERN = /^(?:[+-]?infinity|nan)$/i;
const FLOAT_DRIFT_TEXT_PATTERN = /\.\d*(?:0{8,}|9{8,})\d$/;
const EXPLICIT_MASK_WORDS = /(?:脱敏|掩码|无权查看|已加密)/;
const REGEX_PREV_KEYWORDS = new Set(['return', 'throw', 'case', 'default', 'delete', 'void', 'typeof', 'await', 'yield', 'in', 'of', 'instanceof', 'new']);

function hasNumberFloatDrift(value: number): boolean {
  if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) return true;
  const text = String(value);
  if (/[eE]/.test(text)) return true;
  const unsigned = text.startsWith('-') ? text.slice(1) : text;
  const dotIdx = unsigned.indexOf('.');
  if (dotIdx < 0) return false;
  const frac = unsigned.slice(dotIdx + 1);
  const sigDigits = unsigned.replace('.', '').replace(/^0+/, '');
  return frac.length > 8 || sigDigits.length >= 15 || /(?:0{6,}|9{6,})\d$/.test(frac);
}

function extractRawInput(value: unknown, prefix: string, options?: GuardInputOptions): Decimal | string | number {
  if (value === null || value === undefined) throw new MoneyGuardError('MONEY_REQUIRED', `${prefix}金额或比率不能为空`);
  if (Decimal.isDecimal(value)) {
    if (!value.isFinite()) throw new MoneyGuardError('FLOAT_MONEY_FORBIDDEN', `${prefix}禁止非有限 Decimal 数值`);
    return value;
  }
  if (typeof value === 'number') {
    if (options?.allowNumber === false) throw new MoneyGuardError('FLOAT_MONEY_FORBIDDEN', `${prefix}禁止直接传入 number 参与金额/比率运算`);
    if (!Number.isFinite(value) || hasNumberFloatDrift(value)) throw new MoneyGuardError('FLOAT_MONEY_FORBIDDEN', `${prefix}检测到非有限数或浮点误差漂移: ${String(value)}`);
    return value;
  }
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    if (Array.isArray(value)) throw new MoneyGuardError('MONEY_INVALID_FORMAT', `${prefix}不支持数组作为金额/比率输入`);
    const candidate = value as { toString?: () => string };
    if (typeof candidate.toString !== 'function' || candidate.toString === Object.prototype.toString) {
      throw new MoneyGuardError('MONEY_INVALID_FORMAT', `${prefix}不支持普通对象作为金额/比率输入`);
    }
    return candidate.toString();
  }
  throw new MoneyGuardError('MONEY_INVALID_FORMAT', `${prefix}不支持的金额/比率类型: ${typeof value}`);
}

function parseValidatedDecimal(value: unknown, precision: number, scale: number, options?: GuardInputOptions): Decimal {
  const prefix = options?.fieldName ? `${options.fieldName} ` : '';
  let normalizedInput = extractRawInput(value, prefix, options);
  if (typeof normalizedInput === 'string') {
    if (normalizedInput.replace(INVISIBLE_OR_BLANK, '') === '') throw new MoneyGuardError('MONEY_REQUIRED', `${prefix}金额或比率不能为空白`);
    const trimmed = normalizedInput.trim();
    if (isMaskedPlaceholder(trimmed) || hasContactMaskMarker(trimmed) || isContactDisplayPlaceholder(trimmed) || EXPLICIT_MASK_WORDS.test(trimmed)) {
      throw new MoneyGuardError('MASKED_VALUE_FORBIDDEN', `${prefix}遮蔽或占位值不得参与金额计算与格式化`);
    }
    if (NON_FINITE_TEXT_PATTERN.test(trimmed) || FLOAT_DRIFT_TEXT_PATTERN.test(trimmed)) {
      throw new MoneyGuardError('FLOAT_MONEY_FORBIDDEN', `${prefix}检测到非法浮点文本: ${trimmed}`);
    }
    if (/[eE]/.test(trimmed) || !STRICT_DECIMAL_PATTERN.test(trimmed)) {
      throw new MoneyGuardError('MONEY_INVALID_FORMAT', `${prefix}金额/比率格式非法: ${trimmed}`);
    }
    normalizedInput = trimmed;
  }
  const decimal = toDecimal(normalizedInput);
  if (!decimal.isFinite()) throw new MoneyGuardError('FLOAT_MONEY_FORBIDDEN', `${prefix}金额/比率必须为有限数`);
  if (decimal.toDecimalPlaces(scale, MONEY_ROUNDING).abs().gte(new Decimal(10).pow(precision - scale))) {
    throw new MoneyGuardError('MONEY_PRECISION_EXCEEDED', `${prefix}超出 Decimal(${precision},${scale}) 精度范围`);
  }
  return decimal;
}

export function assertSafeMoneyInput(value: unknown, options?: GuardInputOptions): Decimal {
  return parseValidatedDecimal(value, MONEY_PRECISION, MONEY_SCALE, options);
}
export function assertSafeRateInput(value: unknown, options?: GuardInputOptions): Decimal {
  return parseValidatedDecimal(value, RATE_PRECISION, RATE_SCALE, options);
}
export function guardMoneyStr(value: unknown, options?: GuardInputOptions): string {
  const dec = assertSafeMoneyInput(value, options);
  return dec.toDecimalPlaces(MONEY_SCALE, MONEY_ROUNDING).isZero() ? toMoneyStr('0') : toMoneyStr(dec);
}
export function guardRateStr(value: unknown, options?: GuardInputOptions): string {
  const dec = assertSafeRateInput(value, options);
  return dec.toDecimalPlaces(RATE_SCALE, MONEY_ROUNDING).isZero() ? toRateStr('0') : toRateStr(dec);
}
export function formatMoneyCell(value: unknown, options?: FormatMoneyCellOptions): string {
  const plain = guardMoneyStr(value, options);
  const neg = plain.startsWith('-');
  const [intPart, fracPart] = (neg ? plain.slice(1) : plain).split('.');
  const grouped = options?.grouping ? intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : intPart;
  return `${neg ? '-' : ''}${options?.currencySymbol ?? ''}${grouped}.${fracPart}`;
}
export function validateMoneyCell(value: unknown, options?: FormatMoneyCellOptions): ValidateMoneyCellResult {
  try {
    return { ok: true, formatted: formatMoneyCell(value, options) };
  } catch (error) {
    if (error instanceof MoneyGuardError) return { ok: false, code: error.code, message: error.message };
    throw error;
  }
}
export function safeAddMoney(a: unknown, b: unknown): string { return addMoney(assertSafeMoneyInput(a), assertSafeMoneyInput(b)); }
export function safeSubMoney(a: unknown, b: unknown): string { return subMoney(assertSafeMoneyInput(a), assertSafeMoneyInput(b)); }
export function safeMulMoney(a: unknown, multiplier: unknown): string {
  return mulMoney(assertSafeMoneyInput(a), parseValidatedDecimal(multiplier, MONEY_PRECISION, RATE_SCALE));
}
export function safeMulRate(amount: unknown, rate: unknown): string { return mulRate(assertSafeMoneyInput(amount), assertSafeRateInput(rate)); }

const STICKY_COMMENT_OR_STR = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/y;
const STICKY_REGEX_LIT = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n])+\/[a-z]*/iy;
const STICKY_IDENT_OR_NUM = /[a-zA-Z_$][\w$]*|\d[\d._eExX]*/y;

function matchSticky(re: RegExp, source: string, index: number): string | null {
  re.lastIndex = index;
  return re.exec(source)?.[0] ?? null;
}

function stripCommentsStringsAndRegex(source: string): string {
  let out = '';
  let i = 0;
  let lastToken: 'start' | 'op' | 'keyword' | 'value' = 'start';
  while (i < source.length) {
    const cs = matchSticky(STICKY_COMMENT_OR_STR, source, i);
    if (cs) {
      out += cs.startsWith('/') ? cs.replace(/[^\n]/g, ' ') : `${cs[0]}${' '.repeat(Math.max(0, cs.length - 2))}${cs[0]}`;
      if (!cs.startsWith('/')) lastToken = 'value';
      i += cs.length; continue;
    }
    if (source[i] === '`') {
      out += '`'; i += 1;
      for (let depth = 0; i < source.length; ) {
        const cur = source[i];
        if (depth === 0) {
          if (cur === '\\') { out += '  '; i += 2; continue; }
          if (cur === '$' && source[i + 1] === '{') { out += '${'; i += 2; depth = 1; lastToken = 'op'; continue; }
          out += cur === '`' ? '`' : cur === '\n' ? '\n' : ' '; i += 1;
          if (cur === '`') break;
        } else {
          if (cur === '{') depth += 1; else if (cur === '}') depth -= 1;
          out += cur; i += 1;
        }
      }
      lastToken = 'value'; continue;
    }
    if (source[i] === '/' && lastToken !== 'value') {
      const rx = matchSticky(STICKY_REGEX_LIT, source, i);
      if (rx) {
        const endSlash = rx.lastIndexOf('/');
        out += `/${' '.repeat(Math.max(0, endSlash - 1))}${rx.slice(endSlash)}`;
        i += rx.length; lastToken = 'value'; continue;
      }
    }
    const tok = matchSticky(STICKY_IDENT_OR_NUM, source, i);
    if (tok) {
      out += tok; i += tok.length;
      lastToken = REGEX_PREV_KEYWORDS.has(tok) ? 'keyword' : 'value'; continue;
    }
    const ch = source[i];
    out += ch;
    if (ch === ')' || ch === ']') lastToken = 'value'; else if (!/\s/.test(ch)) lastToken = 'op';
    i += 1;
  }
  return out;
}

const MONEY_STEM = '(?:amount|money|rent|deposit|earnest|fee|penalty|price|balance|receivable|payable|refund|deduction|rate|ratio|yuan|cents)';
const MONEY_NON_AMOUNT_SUFFIX = '(?:Days|Count|Months|Index|Id|Ids|Key|Keys|Date|At|Label|Text|List|Map|Set|Flag|Enabled|Status|Mode|Type|Code|Name|Field|Column|Width|Size|Length|Str|Input|Guard|Error|Precision|Scale|_(?:days|count|months|index|id|ids|key|keys|date|at|label|text|list|flag))';
const MONEY_IDENT = `\\b(?!\\w*${MONEY_NON_AMOUNT_SUFFIX}\\b)(?:[a-z][a-zA-Z0-9]*?(?:Amount|Money|Rent|Deposit|Earnest|Fee|Penalty|Price|Balance|Receivable|Payable|Refund|Deduction|Rate|Ratio)|(?:[a-z0-9]+_)*${MONEY_STEM}(?:_[a-z0-9_]+)*)\\b`;
const ARITH_OP = '(?:\\*\\*|\\*(?!=)|/(?![/=])|\\+(?![+=])|-(?![-=]))';

const STATIC_RULES: ReadonlyArray<{ rule: string; pattern: RegExp }> = [
  { rule: 'parse-float', pattern: /\bparseFloat\s*\(/ },
  {
    rule: 'number-arithmetic',
    pattern: new RegExp(`\\bNumber\\s*\\([^()]*\\)\\s*${ARITH_OP}\\s*(?!['"\`])|(?:[\\w$)\\]]\\s*${ARITH_OP})\\s*Number\\s*\\([^()]*\\)|\\bNumber\\s*\\(\\s*(?:[a-zA-Z_$][\\w$]*\\.)*${MONEY_IDENT}\\s*\\)`),
  },
  { rule: 'math-round-money', pattern: new RegExp(`\\bMath\\s*\\.\\s*(?:round|floor|ceil|trunc)\\s*\\([^)]*(?:${MONEY_IDENT}|\\*\\s*100\\b|/\\s*100\\b)`) },
  { rule: 'native-float-rounding', pattern: new RegExp(`(?:\\bNumber\\s*\\([^()]*\\)|\\(\\s*-?\\d+(?:\\.\\d+)?\\s*\\)|${MONEY_IDENT})\\s*\\.\\s*toFixed\\s*\\(`) },
  {
    rule: 'money-identifier-arithmetic',
    pattern: new RegExp(`${MONEY_IDENT}\\s*(?:\\+=|-=|\\*=|/=)(?!\\s*['"\`])|${MONEY_IDENT}\\s*${ARITH_OP}\\s*(?!['"\`])(?:\\d+(?:\\.\\d+)?|${MONEY_IDENT})|(?:\\d+(?:\\.\\d+)?|${MONEY_IDENT})\\s*${ARITH_OP}\\s*${MONEY_IDENT}`),
  },
  {
    rule: 'float-literal-arithmetic',
    pattern: new RegExp(`(?<![\\w$.])\\d+\\.\\d+\\s*${ARITH_OP}\\s*(?!['"\`])[\\w$(]|(?<![\\w$.])(?:\\d+(?:\\.\\d+)?|[a-zA-Z_$][\\w$]*|\\))\\s*${ARITH_OP}\\s*\\d+\\.\\d+(?![\\w$])`),
  },
];

export function scanFloatMoneyViolations(source: string, filePath?: string): FloatMoneyViolation[] {
  const sanitizedLines = stripCommentsStringsAndRegex(source).split(/\r?\n/);
  const rawLines = source.split(/\r?\n/);
  const violations: FloatMoneyViolation[] = [];
  for (let idx = 0; idx < sanitizedLines.length; idx += 1) {
    for (const { rule, pattern } of STATIC_RULES) {
      const match = pattern.exec(sanitizedLines[idx]);
      if (!match) continue;
      violations.push({
        code: 'FLOAT_MONEY_FORBIDDEN', line: idx + 1, column: match.index + 1,
        rule, snippet: (rawLines[idx] ?? '').trim(), ...(filePath ? { filePath } : {}),
      });
      break;
    }
  }
  return violations;
}

export function assertNoFloatMoneyArithmetic(source: string, filePath?: string): void {
  const violations = scanFloatMoneyViolations(source, filePath);
  if (violations.length === 0) return;
  throw new MoneyGuardError('FLOAT_MONEY_FORBIDDEN', `${filePath ? `${filePath} ` : ''}检测到浮点金额运算: ${violations.map((v) => `L${v.line}(${v.rule})`).join(', ')}`);
}
