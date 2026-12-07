/**
 * 统一脱敏生成工具。
 *
 * 仓库里 `masked-placeholder.ts` 只负责「识别」掩码形状，生成侧一直缺位。
 * 本模块是唯一允许产出掩码的地方：业务代码、页面、mock 数据一律只能调用
 * 这里导出的函数，不允许自己拼星号，也不允许从掩码反推原文。
 *
 * 产出的形状必须能被 `masked-placeholder.ts` 的 `isMaskedPlaceholder` 识别：
 * - 姓名：首字 + 若干星（`^[^*\s]\*+$`），单字姓名退化成纯星（`^\*+$`）
 * - 证件号：前 4 + 四星 + 末 4（`^.{4}\*{4}.{4}$`）
 * - 手机号：长号前 3 后 4、短号前 2 后 2（`^(?:.{3}\*{4}.{4}|.{2}\*{4}.{2})$`）
 */

/** 掩码字符。业务代码不允许自己拼这个字符。 */
export const MASK_CHAR = '*';

/** 掩码中间固定保留的星号位数。 */
export const MASK_MIDDLE_LENGTH = 4;

const PHONE_LONG_HEAD = 3;
const PHONE_LONG_TAIL = 4;
const PHONE_SHORT_HEAD = 2;
const PHONE_SHORT_TAIL = 2;
const PHONE_LONG_THRESHOLD = 11;
const ID_CARD_HEAD = 4;
const ID_CARD_TAIL = 4;

function normalize(value: string | null | undefined): string {
  if (value == null) return '';
  return String(value).trim();
}

function repeatMask(count: number): string {
  return MASK_CHAR.repeat(count);
}

/**
 * 姓名脱敏：保留首字，其余全部替换成星号。
 * 单字姓名无法满足「首字 + 至少一颗星」，退化成纯星，同样不泄露原文。
 */
export function maskName(value: string | null | undefined): string {
  const text = normalize(value);
  if (!text) return '';
  const chars = Array.from(text);
  if (chars.length === 1) return MASK_CHAR;
  return `${chars[0]}${repeatMask(chars.length - 1)}`;
}

/**
 * 证件号脱敏：保留前 4 与末 4，中间固定 4 颗星。
 * 长度不足 9 位时无法凑出合法形状，整体退化成纯星。
 */
export function maskIdCard(value: string | null | undefined): string {
  const text = normalize(value);
  if (!text) return '';
  if (text.length <= ID_CARD_HEAD + ID_CARD_TAIL) return repeatMask(text.length);
  return `${text.slice(0, ID_CARD_HEAD)}${repeatMask(MASK_MIDDLE_LENGTH)}${text.slice(text.length - ID_CARD_TAIL)}`;
}

/**
 * 手机号脱敏：11 位及以上保留前 3 后 4，其余保留前 2 后 2，中间固定 4 颗星。
 * 长度不足以保留前后段时整体退化成纯星，绝不整段明文外泄。
 */
export function maskPhone(value: string | null | undefined): string {
  const text = normalize(value);
  if (!text) return '';
  const long = text.length >= PHONE_LONG_THRESHOLD;
  const head = long ? PHONE_LONG_HEAD : PHONE_SHORT_HEAD;
  const tail = long ? PHONE_LONG_TAIL : PHONE_SHORT_TAIL;
  if (text.length <= head + tail) return repeatMask(text.length);
  return `${text.slice(0, head)}${repeatMask(MASK_MIDDLE_LENGTH)}${text.slice(text.length - tail)}`;
}

/** 一次性脱敏一个联系人三件套，字段名与 `masked-placeholder` 的展示约定保持一致。 */
export interface MaskedPerson {
  name: string;
  idCard: string;
  phone: string;
}

export function maskPerson(person: {
  name?: string | null;
  idCard?: string | null;
  phone?: string | null;
}): MaskedPerson {
  return {
    name: maskName(person.name),
    idCard: maskIdCard(person.idCard),
    phone: maskPhone(person.phone),
  };
}
