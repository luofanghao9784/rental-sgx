/**
 * 脱敏统一入口、日志白名单守卫、自写掩码静态拦截与 PII 加密端口（Issue #82）。
 *
 * 红线约束：
 * - 统一委托 `masking.ts` 与 `masked-placeholder.ts`，严禁自写 `*` 掩码逻辑；
 * - 绝不提供从脱敏文字反推原文的接口；
 * - KMS vs 信封加密选型未拍板前显式保持「待确认」，不写死未确认密钥策略。
 */
import { maskIdCard, maskName, maskPhone, type MaskedPerson } from './masking';
import {
  EMPTY_CONTACT_DISPLAY, hasContactMaskMarker, isContactDisplayPlaceholder,
  isMaskedPlaceholder, normalizeContactStorageValue,
} from './masked-placeholder';

export const SELF_MASKING_FORBIDDEN = 'SELF_MASKING_FORBIDDEN' as const;
export const TEST_DATA_PREFIX = '测试-勿用' as const;
export const PII_KEY_MANAGEMENT_STATUS = '待确认' as const;
export const PII_CRYPTO_PORT = Symbol('PII_CRYPTO_PORT');
export const PII_MINIMAL_ENCRYPTED_FIELDS = ['name', 'phone', 'idCard'] as const;

export type MaskingGuardErrorCode =
  | typeof SELF_MASKING_FORBIDDEN
  | 'TEST_DATA_PREFIX_REQUIRED'
  | 'MASKED_WRITE_FORBIDDEN';

export class MaskingGuardError extends Error {
  readonly code: MaskingGuardErrorCode;
  constructor(code: MaskingGuardErrorCode, message: string) {
    super(`[${code}] ${message}`);
    this.name = 'MaskingGuardError';
    this.code = code;
  }
}

export type MaskablePiiField = 'name' | 'phone' | 'idCard';

/** 统一脱敏展示入口：空值展示 `'—'`，已规范掩码幂等保留，其余严格委托 `masking.ts`。 */
export function maskPiiField(kind: MaskablePiiField, value: string | null | undefined): string {
  if (value == null) return EMPTY_CONTACT_DISPLAY;
  const normalized = normalizeContactStorageValue(String(value));
  if (!normalized || normalized === EMPTY_CONTACT_DISPLAY) return EMPTY_CONTACT_DISPLAY;
  if (isMaskedPlaceholder(normalized)) return normalized;
  const masked = kind === 'name' ? maskName(normalized) : kind === 'phone' ? maskPhone(normalized) : maskIdCard(normalized);
  return masked || EMPTY_CONTACT_DISPLAY;
}

export const maskNameDisplay = (value: string | null | undefined): string => maskPiiField('name', value);
export const maskPhoneDisplay = (value: string | null | undefined): string => maskPiiField('phone', value);
export const maskIdCardDisplay = (value: string | null | undefined): string => maskPiiField('idCard', value);

export function maskPersonDisplay(person: { name?: string | null; idCard?: string | null; phone?: string | null }): MaskedPerson {
  return { name: maskNameDisplay(person.name), idCard: maskIdCardDisplay(person.idCard), phone: maskPhoneDisplay(person.phone) };
}

export function hasTestDataPrefix(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.trim().startsWith(TEST_DATA_PREFIX);
}

export function assertTestDataPrefix(value: string | null | undefined, fieldLabel = '测试数据'): string {
  if (!hasTestDataPrefix(value)) {
    throw new MaskingGuardError('TEST_DATA_PREFIX_REQUIRED', `${fieldLabel}必须带有「${TEST_DATA_PREFIX}」前缀`);
  }
  return String(value).trim();
}

export const DEFAULT_LOG_ALLOWED_FIELDS: readonly string[] = [
  'timestamp', 'level', 'event', 'action', 'module', 'requestId', 'traceId',
  'actorType', 'staffId', 'projectId', 'buildingId', 'roomId', 'contractId',
  'billId', 'checkoutId', 'resourceType', 'resourceId', 'statusCode', 'errorCode',
  'durationMs', 'message',
];

export interface LogSanitizeOptions { allowedFields?: Iterable<string>; maxDepth?: number; }

const SECRET_KEY_RE = /(?:password|passwd|secret|token|api_?key|private_?key|authorization|cookie|cipher|blind_?index)/i;
const PHONE_KEY_RE = /^(?:phone|mobile|tel|telephone|contactPhone|emergencyPhone|emergencyContactPhone)$/i;
const ID_CARD_KEY_RE = /^(?:idCard|idNo|idNumber|identityNo|certNo)$/i;
const NAME_KEY_RE = /^(?:name|tenantName|staffName|contactName|realName|fullName|displayName)$/i;
const BEARER_OR_JWT_RE = /\bBearer\s+[A-Za-z0-9._~+/-]+=*|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?/g;
const TEST_ID_IN_TEXT_RE = /测试-勿用-\d{14,18}[\dXx]?/g;
const TEST_PHONE_IN_TEXT_RE = /测试-勿用-\d{7,13}/g;
const RAW_ID_IN_TEXT_RE = /(?<!\d)\d{17}[\dXx](?!\d)/g;
const RAW_PHONE_IN_TEXT_RE = /(?<!\d)1[3-9]\d{9}(?!\d)/g;

function scrubInlinePii(text: string): string {
  return text
    .replace(BEARER_OR_JWT_RE, '[REDACTED]')
    .replace(TEST_ID_IN_TEXT_RE, (m) => maskIdCardDisplay(m))
    .replace(TEST_PHONE_IN_TEXT_RE, (m) => maskPhoneDisplay(m))
    .replace(RAW_ID_IN_TEXT_RE, (m) => maskIdCardDisplay(m))
    .replace(RAW_PHONE_IN_TEXT_RE, (m) => maskPhoneDisplay(m));
}

function classifyPiiKey(key: string): MaskablePiiField | null {
  if (PHONE_KEY_RE.test(key)) return 'phone';
  if (ID_CARD_KEY_RE.test(key)) return 'idCard';
  if (NAME_KEY_RE.test(key)) return 'name';
  return null;
}

function sanitizeValue(
  key: string, value: unknown, allowed: ReadonlySet<string>, depth: number, maxDepth: number, seen: WeakSet<object>,
): unknown {
  const piiKind = classifyPiiKey(key);
  if (piiKind) {
    return typeof value === 'string' || typeof value === 'number' ? maskPiiField(piiKind, String(value)) : EMPTY_CONTACT_DISPLAY;
  }
  if (typeof value === 'string') return scrubInlinePii(value);
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return { name: value.name, message: scrubInlinePii(value.message) };
  if (typeof value !== 'object' || depth >= maxDepth) return '[TRUNCATED]';
  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(key, item, allowed, depth + 1, maxDepth, seen));
  return sanitizeObject(value as Record<string, unknown>, allowed, depth + 1, maxDepth, seen);
}

function sanitizeObject(
  input: Readonly<Record<string, unknown>>, allowed: ReadonlySet<string>, depth: number, maxDepth: number, seen: WeakSet<object>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(input)) {
    if (val === undefined || SECRET_KEY_RE.test(key) || !allowed.has(key)) continue;
    out[key] = sanitizeValue(key, val, allowed, depth, maxDepth, seen);
  }
  return out;
}

/** 日志白名单脱敏守卫：白名单外与密钥字段自动剔除，PII 字段自动走统一脱敏入口，内联文本同步清扫。 */
export function sanitizeLogPayload(payload: Readonly<Record<string, unknown>>, options?: LogSanitizeOptions): Record<string, unknown> {
  return sanitizeObject(payload, new Set(options?.allowedFields ?? DEFAULT_LOG_ALLOWED_FIELDS), 0, options?.maxDepth ?? 4, new WeakSet());
}

export function serializeSafeLog(payload: Readonly<Record<string, unknown>>, options?: LogSanitizeOptions): string {
  return JSON.stringify(sanitizeLogPayload(payload, options));
}

export type MaskingViolationKind = 'SELF_MASKING_LITERAL' | 'SELF_MASKING_REPEAT' | 'BYPASS_MASKING_ENTRY' | 'REVERSE_MASKING_FORBIDDEN';
export interface MaskingViolation { code: typeof SELF_MASKING_FORBIDDEN; kind: MaskingViolationKind; line: number; message: string; }
export interface MaskingScanResult { ok: boolean; errorCode: typeof SELF_MASKING_FORBIDDEN | null; violations: MaskingViolation[]; }
export interface MaskingScanOptions { filePath?: string; }

const EXEMPT_MASKING_SUFFIXES = [
  'packages/domain-rules/src/masking.ts',
  'packages/domain-rules/src/masked-placeholder.ts',
  'packages/domain-rules/src/masking-guard.ts',
];
const MULTI_MARKER_LITERAL_RE = /(?:'[^'\n]*[*＊﹡•●]{2,}[^'\n]*'|"[^"\n]*[*＊﹡•●]{2,}[^"\n]*"|`[^`\n]*[*＊﹡•●]{2,}[^`\n]*`)/;
const REPLACE_WITH_MARKER_RE = /\.replace\s*\([^\n]+,\s*(?:'[^'\n]*[*＊﹡•●]+[^'\n]*'|"[^"\n]*[*＊﹡•●]+[^"\n]*"|`[^`\n]*[*＊﹡•●]+[^`\n]*`)/;
const TEMPLATE_INTERP_MARKER_RE = /`[^`\n]*(?:\$\{[^}]+\}\s*[*＊﹡•●]|[*＊﹡•●]\s*\$\{)[^`\n]*`/;
const STAR_REPEAT_OR_CONCAT_RE =
  /(?:(?:'[*＊﹡•●]'|"[*＊﹡•●]"|`[*＊﹡•●]`|\bMASK_CHAR\b)\s*(?:\.\s*(?:repeat|padStart|padEnd|fill)\s*\(|\+)|(?:\+|\.\s*fill\s*\()\s*(?:'[*＊﹡•●]'|"[*＊﹡•●]"|`[*＊﹡•●]`|\bMASK_CHAR\b))/;
const BYPASS_DECL_RE = /\b(?:function\s+mask(?:Phone|IdCard|Name|Person)\b|(?:const|let|var)\s+mask(?:Phone|IdCard|Name|Person)\s*=)/;
const REVERSE_MASK_ID_RE = /\b(?:unmask|demask|reverseMask|recoverFromMask|revealFromMask|decodeMask|lookupByMask|inferPlaintextFromMask)[A-Za-z0-9_]*\b/i;

function stripCommentsPreservingLines(source: string): string {
  return source.replace(
    /('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (match, literal?: string) => (literal ? literal : match.replace(/[^\n]/g, ' ')),
  );
}

/** 静态检查源码是否包含自写掩码拼接、绕过 `masking.ts` 或反推原文逻辑。 */
export function scanSourceMaskingViolations(source: string, options?: MaskingScanOptions): MaskingScanResult {
  const normalizedPath = (options?.filePath || '').replace(/\\/g, '/');
  if (EXEMPT_MASKING_SUFFIXES.some((s) => normalizedPath === s || normalizedPath.endsWith(`/${s}`))) {
    return { ok: true, errorCode: null, violations: [] };
  }
  const violations: MaskingViolation[] = [];
  const push = (kind: MaskingViolationKind, line: number, message: string) =>
    violations.push({ code: SELF_MASKING_FORBIDDEN, kind, line, message });
  stripCommentsPreservingLines(source).split('\n').forEach((lineText, idx) => {
    const line = idx + 1;
    if (REVERSE_MASK_ID_RE.test(lineText)) push('REVERSE_MASKING_FORBIDDEN', line, '禁止从脱敏文字反推或定位原文');
    if (BYPASS_DECL_RE.test(lineText)) push('BYPASS_MASKING_ENTRY', line, '禁止绕过 @sgx/domain-rules/masking 自行定义脱敏函数');
    if (STAR_REPEAT_OR_CONCAT_RE.test(lineText)) push('SELF_MASKING_REPEAT', line, '禁止使用掩码字符拼接或 repeat 自写脱敏');
    else if (MULTI_MARKER_LITERAL_RE.test(lineText) || REPLACE_WITH_MARKER_RE.test(lineText) || TEMPLATE_INTERP_MARKER_RE.test(lineText)) {
      push('SELF_MASKING_LITERAL', line, '禁止自写掩码星号/圆点字面量');
    }
  });
  return { ok: violations.length === 0, errorCode: violations.length > 0 ? SELF_MASKING_FORBIDDEN : null, violations };
}

export function assertNoSelfMasking(source: string, options?: MaskingScanOptions): void {
  const result = scanSourceMaskingViolations(source, options);
  if (!result.ok) throw new MaskingGuardError(SELF_MASKING_FORBIDDEN, `第 ${result.violations[0].line} 行：${result.violations[0].message}`);
}

export type PiiCipherField = (typeof PII_MINIMAL_ENCRYPTED_FIELDS)[number];
export interface PiiEncryptContext { field: PiiCipherField | (string & {}); keyVersion?: string; }
export interface PiiEncryptedValue { ciphertext: string; blindIndex: string; keyVersion?: string; }

/**
 * PII 静态加密与盲索引抽象端口（Issue #82 & P-01 `TBD-AUTH-10`）。
 *
 * 【待确认口径（严禁在实现中写死）】
 * - 密钥管理方案（云 KMS 托管密钥 vs 信封加密 DEK/KEK）：待确认；
 * - 算法套件与密钥轮转周期：待确认；
 * - 扩展 PII 加密范围（如紧急联系人/银行卡等）：待确认，最小基线覆盖 name/phone/idCard。
 */
export interface PiiCryptoPort {
  readonly keyManagementStatus: typeof PII_KEY_MANAGEMENT_STATUS;
  encrypt(plaintext: string, context: PiiEncryptContext): Promise<string> | string;
  decrypt(ciphertext: string, context: PiiEncryptContext): Promise<string> | string;
  hmacBlindIndex(normalizedValue: string, context: PiiEncryptContext): Promise<string> | string;
}

export function assertPlaintextForPiiStorage(value: string, fieldName: string): string {
  const normalized = normalizeContactStorageValue(value);
  if (!normalized || isMaskedPlaceholder(normalized) || isContactDisplayPlaceholder(normalized) || hasContactMaskMarker(normalized)) {
    throw new MaskingGuardError('MASKED_WRITE_FORBIDDEN', `${fieldName} 为空或脱敏占位，禁止写入加密存储`);
  }
  return normalized;
}

export async function encryptPiiWithBlindIndex(
  port: PiiCryptoPort, plaintext: string, context: PiiEncryptContext,
): Promise<PiiEncryptedValue> {
  const normalized = assertPlaintextForPiiStorage(plaintext, String(context.field));
  const [ciphertext, blindIndex] = await Promise.all([port.encrypt(normalized, context), port.hmacBlindIndex(normalized, context)]);
  return { ciphertext, blindIndex, keyVersion: context.keyVersion };
}
