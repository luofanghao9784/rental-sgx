/**
 * 脱敏占位识别与联系方式写入守卫。
 *
 * 移植自参考仓库 `packages/contracts/src/masked-placeholder.ts`，保留掩码形状识别、
 * 存储规范化与写入拦截逻辑；把参考仓库里那份全房通界面文案占位清单替换成时光序自己的清单。
 *
 * 红线（交接文档 §10）：
 * - 手机号、证件号、姓名等只能用公共工具函数脱敏，不得自写掩码逻辑；
 * - 不得从脱敏或掩码文字反推或定位原文。
 *
 * 本文件只负责「识别这是不是掩码 / 占位」，不做掩码生成。掩码生成统一在
 * `apps/api` 的字段脱敏层按同一套形状产出。
 */

const PURE_STARS = /^\*+$/;
const BANK_MASK = /^\*{4} \*{4} \*{4} .{4}$/;
/** 长号前 3 后 4，短号前 2 后 2。兼容旧掩码的 UTF-16 码元和新掩码的 Unicode 码点，并匹配可见段保留的换行。 */
const LEGACY_PHONE_MASK = /^(?:.{3}\*{4}.{4}|.{2}\*{4}.{2})$/s;
const PHONE_MASK = new RegExp(LEGACY_PHONE_MASK.source, 'su');
/** 电话字段也拒绝证件及银行卡占位。去掉不可见字符后，四星两侧的可见段可能缩短，卡号的三组四星会连在一起。 */
const NORMALIZED_PHONE_MASK = /^(?:.{0,4}\*{4}|\*{12}).{0,4}$/su;
/** 证件掩码：不少于 8 位时为前 4 + 四星 + 末 4。 */
const ID_CARD_MASK = /^.{4}\*{4}.{4}$/;
/** 姓名掩码：多于 1 个字时为首字加若干星；单字姓名的产出是单独一颗星，由纯星规则覆盖。 */
const NAME_MASK = /^[^*\s]\*+$/u;
const UNSUPPORTED_CONTACT_CHARACTER = /[\p{White_Space}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const UNSUPPORTED_CONTACT_CHARACTERS = new RegExp(UNSUPPORTED_CONTACT_CHARACTER.source, 'gu');
const STORAGE_INVISIBLE_CONTACT_CHARACTERS = /[\p{White_Space}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

export const UNSUPPORTED_PHONE_UPDATE_MESSAGE = '联系电话含不支持的空白或不可见字符，请重新输入';

/**
 * 联系方式落库、哈希、去重键与必填文本比较共用的规范化。
 * 去掉 Unicode White_Space（含 U+0085 NEXT LINE 等会被 trim 漏掉的码点）、Format 与默认可忽略码点；
 * 只保留号码内部的普通空格（如 `+86 21-12345678`），其余空白一律去掉，最后 trim 首尾普通空格。
 */
export function normalizeContactStorageValue(value: string): string {
  return value
    .replace(STORAGE_INVISIBLE_CONTACT_CHARACTERS, (character) => (character === ' ' ? character : ''))
    .trim();
}

export const EMPTY_CONTACT_DISPLAY = '—';
export const CONTACT_DISPLAY_PLACEHOLDERS: ReadonlySet<string> = new Set([
  // 通用空态。
  EMPTY_CONTACT_DISPLAY, '-', '--', '无', '暂无', '暂无数据', '未填', '未设置', '待核', '待采集',
  '待完善', '未命名', '系统', '系统/未指定', '未指定', '待定',
  // 表单占位与只读回显。
  '手机号', '证件号', '姓名', '请输入手机号', '请输入证件号', '请输入姓名',
  '留空表示不改', '留空表示不修改', '已登记（留空保持不变）',
  // 权限与脱敏提示。
  '无权查看', '无权查看明文', '无权查看或修改电话', '无权查看或修改证件号',
  '脱敏姓名', '脱敏手机号', '脱敏证件号',
  // 固定掩码。
  '*', '***', '****', '***********', '******************', '****已加密****',
]);

const normalizedPlaceholders = new Set(
  Array.from(CONTACT_DISPLAY_PLACEHOLDERS, (label) => label.replace(UNSUPPORTED_CONTACT_CHARACTERS, '')),
);

/** 联系资料写入时按字符拦截星号及常见圆点掩码，不依赖展示格式。 */
export function hasContactMaskMarker(value: unknown): boolean {
  return typeof value === 'string' && /[*＊﹡•●]/u.test(value);
}

function contactDisplayValueKind(value: unknown): 'blank' | 'placeholder' | undefined {
  if (typeof value !== 'string') return;
  const visible = value.replace(UNSUPPORTED_CONTACT_CHARACTERS, '');
  if (visible === '') return 'blank';
  if (
    normalizedPlaceholders.has(visible) ||
    visible.endsWith('（无权查看明文）') ||
    hasContactMaskMarker(visible)
  ) {
    return 'placeholder';
  }
}

function matchesMaskedPlaceholder(value: string, normalizedPhone: boolean): boolean {
  return (
    PURE_STARS.test(value) ||
    BANK_MASK.test(value) ||
    (normalizedPhone && NORMALIZED_PHONE_MASK.test(value)) ||
    LEGACY_PHONE_MASK.test(value) ||
    PHONE_MASK.test(value) ||
    ID_CARD_MASK.test(value) ||
    NAME_MASK.test(value)
  );
}

/** 更新接口按展示侧的 trim 规则识别掩码，同时兼容首尾空白占据可见位的原串。 */
export function isMaskedPlaceholder(value: unknown, options?: { normalizedPhone?: boolean }): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  const trimmed = value.trim();
  const normalizedPhone = options?.normalizedPhone === true;
  return (
    matchesMaskedPlaceholder(trimmed, normalizedPhone) ||
    (trimmed !== value && matchesMaskedPlaceholder(value, normalizedPhone))
  );
}

/** 只规范化用于比较的副本。编辑框留空时由调用方保留原值。 */
export function isContactDisplayPlaceholder(value: unknown): boolean {
  return value !== '' && contactDisplayValueKind(value) !== undefined;
}

/** 检查编辑输入原串，避免存储规范化掩盖非法字符。 */
export function hasUnsupportedContactUpdateCharacters(value: string): boolean {
  return UNSUPPORTED_CONTACT_CHARACTER.test(value);
}

export function contactNameUpdateError(value: string, fieldName: string): string | undefined {
  const kind = contactDisplayValueKind(value);
  if (kind === 'blank') return `${fieldName}不能只包含空白字符`;
  if (kind === 'placeholder') return `${fieldName}为脱敏占位，不能写回`;
  if (
    value.startsWith(' ') ||
    value.endsWith(' ') ||
    hasUnsupportedContactUpdateCharacters(value.replaceAll(' ', ''))
  ) {
    return `${fieldName}含不支持的空白或不可见字符，请重新输入`;
  }
}

/** 可见字符用于识别纯空白。编辑同时检查原串和待写入值；落库统一调用 normalizeContactStorageValue。 */
export function phoneWriteError(value: string, storageValue?: string): string | undefined {
  const kind = contactDisplayValueKind(value);
  if (kind === 'blank') return '联系电话不能只包含空白字符';
  if (kind === 'placeholder' || isContactDisplayPlaceholder(storageValue)) {
    return '联系电话为脱敏占位，不能写回；请填写完整号码';
  }
  if (
    storageValue !== undefined &&
    (hasUnsupportedContactUpdateCharacters(value) || hasUnsupportedContactUpdateCharacters(storageValue))
  ) {
    return UNSUPPORTED_PHONE_UPDATE_MESSAGE;
  }
}
