/**
 * 审计快照脱敏与敏感数据防线（P-03 §4.4、§6.1）。
 *
 * 三个职责：
 * - PII 键按统一 masking 工具脱敏（姓名/手机号/证件号），已脱敏占位不二次改写；
 * - 凭据类字段（口令/令牌/签名地址/密文/盲索引）一律剥离，绝不进审计快照；
 * - 未登记的自由文本若疑似含明文手机号或 18 位证件号，按 Fail-Closed 拒绝整条事件。
 *
 * 本模块只处理 JSON 快照；调用方不得把 Date、类实例等非 JSON 值塞进快照。
 */
import { maskIdCard, maskName, maskPhone } from '@sgx/domain-rules/masking';
import { isMaskedPlaceholder } from '@sgx/domain-rules/masked-placeholder';
import { DomainHttpException } from '../common/http-envelope';

/** SYSTEM 类事件落库的固定非 PII 标识（TBD-AUDIT-04 拍板前不采集系统账号姓名）。 */
export const SYSTEM_ACTOR_NAME = 'SYSTEM_JOB';

/** 中国大陆手机号：11 位、1 开头、第二位 3-9，前后不得紧邻数字。 */
const PLAINTEXT_MOBILE_PATTERN = /(?<!\d)1[3-9]\d{9}(?!\d)/;
/** 18 位居民身份证号，前后不得紧邻字母数字。 */
const PLAINTEXT_ID_CARD_PATTERN = /(?<![0-9A-Za-z])\d{17}[0-9Xx](?![0-9A-Za-z])/;

type PiiKind = 'name' | 'phone' | 'idCard';

/** 登记为 PII 的键（已做 key 归一化：去空白/下划线/连字符并转小写）。 */
const PII_KEY_KINDS: ReadonlyMap<string, PiiKind> = new Map([
  ['name', 'name'],
  ['actorname', 'name'],
  ['staffname', 'name'],
  ['tenantname', 'name'],
  ['contactname', 'name'],
  ['realname', 'name'],
  ['customername', 'name'],
  ['signername', 'name'],
  ['phone', 'phone'],
  ['phonenumber', 'phone'],
  ['mobile', 'phone'],
  ['mobilephone', 'phone'],
  ['contactphone', 'phone'],
  ['telephone', 'phone'],
  ['tel', 'phone'],
  ['emergencycontactphone', 'phone'],
  ['idcard', 'idCard'],
  ['idcardnumber', 'idCard'],
  ['idnumber', 'idCard'],
  ['idno', 'idCard'],
  ['identitynumber', 'idCard'],
  ['identitycard', 'idCard'],
  ['certno', 'idCard'],
  ['certnumber', 'idCard'],
  ['certificateno', 'idCard'],
]);

/** 凭据键精确匹配集合（归一化后）。 */
const CREDENTIAL_KEY_EXACT: ReadonlySet<string> = new Set([
  'password', 'passwordhash', 'passwd', 'pwd', 'accesstoken', 'refreshtoken', 'token',
  'authorization', 'cookie', 'apikey', 'secret', 'signedurl', 'privatekey', 'credential', 'salt',
]);

/** 凭据键后缀匹配集合（归一化后），覆盖 *Cipher / *BlindIndex 等业务命名。 */
const CREDENTIAL_KEY_SUFFIXES: readonly string[] = [
  'cipher', 'blindindex', 'password', 'passwordhash', 'token', 'secret', 'privatekey', 'apikey',
];

export function auditPayloadInvalid(field: string, message = '审计事件字段不合法'): DomainHttpException {
  return new DomainHttpException(400, 'AUDIT_PAYLOAD_INVALID', `${message}：${field}`, [{ field }]);
}

function normalizeAuditKey(key: string): string {
  return key.replace(/[\s_-]/g, '').toLowerCase();
}

function isCredentialKey(key: string): boolean {
  const normalized = normalizeAuditKey(key);
  return (
    CREDENTIAL_KEY_EXACT.has(normalized) ||
    CREDENTIAL_KEY_SUFFIXES.some((suffix) => normalized.endsWith(suffix))
  );
}

function piiKindOfKey(key: string): PiiKind | undefined {
  return PII_KEY_KINDS.get(normalizeAuditKey(key));
}

function findPlaintextSensitiveKind(text: string): 'mobile' | 'idCard' | undefined {
  if (PLAINTEXT_MOBILE_PATTERN.test(text)) return 'mobile';
  if (PLAINTEXT_ID_CARD_PATTERN.test(text)) return 'idCard';
  return undefined;
}

/** 自由文本（reason、未登记快照字段）命中疑似明文 PII 时整条事件拒绝写入。 */
function assertNoPlaintextSensitiveData(text: string, field: string): void {
  const kind = findPlaintextSensitiveKind(text);
  if (!kind) return;
  throw new DomainHttpException(
    400,
    'AUDIT_SENSITIVE_DATA_REJECTED',
    '审计事件疑似包含明文敏感数据，已拒绝写入',
    [{ field, kind }],
  );
}

function maskPiiValue(kind: PiiKind, value: unknown, field: string): string {
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw auditPayloadInvalid(field, 'PII 字段必须是字符串或数字');
  }
  const text = String(value);
  if (isMaskedPlaceholder(text)) return text;
  if (kind === 'name') return maskName(text);
  if (kind === 'phone') return maskPhone(text);
  return maskIdCard(text);
}

function sanitizeArray(value: readonly unknown[], field: string): unknown[] {
  return value.map((item, index) => sanitizeJsonValue(item, `${field}[${index}]`));
}

function sanitizeJsonValue(value: unknown, field: string): unknown {
  if (value === null) return null;
  if (typeof value === 'string') {
    assertNoPlaintextSensitiveData(value, field);
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw auditPayloadInvalid(field, '快照数字必须是有限值');
    assertNoPlaintextSensitiveData(String(value), field);
    return value;
  }
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) return sanitizeArray(value, field);
  if (typeof value === 'object') return sanitizeSnapshotObject(value as Record<string, unknown>, field);
  throw auditPayloadInvalid(field, '快照只允许 JSON 值');
}

function sanitizeSnapshotObject(
  snapshot: Record<string, unknown>,
  field: string,
): Record<string, unknown> {
  const prototype = Object.getPrototypeOf(snapshot);
  if (prototype !== Object.prototype && prototype !== null) {
    throw auditPayloadInvalid(field, '快照只允许纯 JSON 对象');
  }
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(snapshot)) {
    if (value === undefined) continue;
    const path = `${field}.${key}`;
    if (isCredentialKey(key)) continue;
    const piiKind = piiKindOfKey(key);
    sanitized[key] = piiKind ? maskPiiValue(piiKind, value, path) : sanitizeJsonValue(value, path);
  }
  return sanitized;
}

/** 清洗 before/after 快照；null/undefined 保持 null。 */
export function sanitizeAuditSnapshot(snapshot: unknown): Record<string, unknown> | null {
  if (snapshot === null || snapshot === undefined) return null;
  if (typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw auditPayloadInvalid('snapshot', '快照必须是 JSON 对象');
  }
  return sanitizeSnapshotObject(snapshot as Record<string, unknown>, 'snapshot');
}

/** 清洗 reason：去首尾空白、空串归 null，命中明文 PII 时拒绝。 */
export function sanitizeAuditReason(reason: unknown): string | null {
  if (reason === null || reason === undefined) return null;
  if (typeof reason !== 'string') throw auditPayloadInvalid('reason');
  const trimmed = reason.trim();
  if (trimmed === '') return null;
  assertNoPlaintextSensitiveData(trimmed, 'reason');
  return trimmed;
}

/** 姓名脱敏：SYSTEM 固定非 PII 标识；其余走统一 maskName，占位不二次改写。 */
export function sanitizeAuditActorName(actor: { actorType: string; actorName: string }): string {
  if (actor.actorType === 'SYSTEM') return SYSTEM_ACTOR_NAME;
  if (typeof actor.actorName !== 'string') throw auditPayloadInvalid('actor.actorName');
  const name = actor.actorName.trim();
  if (name === '') return '';
  if (isMaskedPlaceholder(name)) return name;
  return maskName(name);
}

function toCanonicalJsonValue(value: unknown, field: string): unknown {
  if (value === null) return null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw auditPayloadInvalid(field, '哈希输入数字必须是有限值');
    return value;
  }
  if (Array.isArray(value)) return value.map((item, index) => toCanonicalJsonValue(item, `${field}[${index}]`));
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw auditPayloadInvalid(field, '哈希输入只允许纯 JSON 对象');
    }
    const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined);
    entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    const canonical: Record<string, unknown> = {};
    for (const [key, item] of entries) canonical[key] = toCanonicalJsonValue(item, `${field}.${key}`);
    return canonical;
  }
  throw auditPayloadInvalid(field, '哈希输入只允许 JSON 值');
}

/** 键递归排序的规范化 JSON，payloadHash 的唯一序列化口径。 */
export function canonicalizeAuditJson(value: unknown): string {
  return JSON.stringify(toCanonicalJsonValue(value, 'payload'));
}