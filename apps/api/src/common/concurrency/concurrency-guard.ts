// 并发控制与幂等核心守卫：version CAS、Idempotency-Key（>=16 字符）、角色写守卫与防绕过静态检查。
import { DomainHttpException } from '../http-envelope';
import type { AdvisoryLockKey, ConcurrencyLockPort, LockTransactionContext } from './advisory-lock';

export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';
export const IDEMPOTENCY_KEY_MIN_LENGTH = 16;
export const FINANCE_WRITE_ROLES = ['FINANCE'] as const;

export interface ConcurrencyClock { now(): Date; }
export interface FinanceActorContext { role?: string; roles?: readonly string[]; actorType?: string; }
export type HeaderContainer = string | null | undefined | Record<string, string | readonly string[] | undefined> | { get(name: string): string | null | undefined };
export interface IdempotencyRecord<T = unknown> { scope: string; key: string; result: T; createdAtMs: number; }
export interface IdempotencyStorePort {
  find<T>(scope: string, key: string, tx?: unknown): Promise<IdempotencyRecord<T> | null>;
  save<T>(record: IdempotencyRecord<T>, tx?: unknown): Promise<void>;
}
export interface GuardedWriteOptions<TResult, TClient = unknown> {
  lockPort: ConcurrencyLockPort<TClient>; idempotencyStore: IdempotencyStorePort;
  lockKeys: AdvisoryLockKey | readonly AdvisoryLockKey[]; idempotencyScope: string; idempotencyHeader: HeaderContainer;
  actor?: FinanceActorContext | null; allowedRoles?: readonly string[];
  // 待确认：幂等重放窗口时长（未确认前默认 undefined，表示同一幂等键永久同结果）。
  replayWindowMs?: number; clock?: ConcurrencyClock;
  execute: (tx: LockTransactionContext<TClient>, idempotencyKey: string) => Promise<TResult>;
}

function throwVersionConflict(label: string | undefined, details?: Record<string, unknown>[]): never {
  throw new DomainHttpException(409, 'VERSION_CONFLICT', label ? `${label}版本冲突，请刷新后重试` : '数据版本已变更，请刷新后重试', details);
}
export function assertValidVersion(version: number, label = 'version'): number {
  if (!Number.isInteger(version) || version < 0) throw new DomainHttpException(400, 'VALIDATION_ERROR', `${label} 必须为非负整数`);
  return version;
}
export function assertExpectedVersion(expected: number, current: number, label?: string): void {
  if (assertValidVersion(expected, 'expectedVersion') !== assertValidVersion(current, 'currentVersion')) throwVersionConflict(label, [{ expectedVersion: expected, currentVersion: current }]);
}
export function assertCasUpdated(affectedRows: number, expectedVersion?: number, label?: string): void {
  if (!Number.isInteger(affectedRows) || affectedRows <= 0) throwVersionConflict(label, expectedVersion !== undefined ? [{ expectedVersion }] : undefined);
}
export function nextVersion(currentVersion: number): number { return assertValidVersion(currentVersion, 'currentVersion') + 1; }

export function extractIdempotencyKey(source: HeaderContainer): string {
  let raw: string | readonly string[] | undefined;
  if (typeof source === 'string') raw = source;
  else if (source && typeof (source as { get?: unknown }).get === 'function') {
    const g = source as { get(name: string): string | null | undefined };
    raw = g.get('idempotency-key') ?? g.get(IDEMPOTENCY_KEY_HEADER) ?? undefined;
  } else if (source) { for (const [k, v] of Object.entries(source)) if (k.toLowerCase() === 'idempotency-key') { raw = v; break; } }
  let text = '';
  if (Array.isArray(raw)) {
    const items = raw.map((item) => item.trim()).filter((item) => item.length > 0);
    if (new Set(items).size > 1) throw new DomainHttpException(400, 'VALIDATION_ERROR', '存在冲突的 Idempotency-Key 请求头');
    text = items[0] ?? '';
  } else if (typeof raw === 'string') text = raw.trim();
  if (text.length === 0) throw new DomainHttpException(400, 'IDEMPOTENCY_KEY_REQUIRED', '写接口必须提供 Idempotency-Key');
  if (text.length < IDEMPOTENCY_KEY_MIN_LENGTH) throw new DomainHttpException(400, 'IDEMPOTENCY_KEY_TOO_SHORT', `Idempotency-Key 长度至少为 ${IDEMPOTENCY_KEY_MIN_LENGTH} 个字符`);
  return text;
}

export function assertWriteRoleAllowed(actor: FinanceActorContext | null | undefined, allowedRoles: readonly string[] = FINANCE_WRITE_ROLES): void {
  if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证的写入主体');
  if (actor.actorType && actor.actorType !== 'INTERNAL_STAFF' && actor.actorType !== 'SYSTEM') throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前主体无权执行内部账务写操作');
  // 待确认（P-01 TBD-AUTH-02）：一人多角色合并口径未拍板前，按已授权角色集合匹配。
  const roles = actor.roles ?? (actor.role ? [actor.role] : []);
  if (roles.length === 0 || !roles.some((role) => allowedRoles.includes(role))) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前角色无权执行该账务写操作');
}
export function assertFinanceWriteRole(actor: FinanceActorContext | null | undefined): void { assertWriteRoleAllowed(actor, FINANCE_WRITE_ROLES); }

export class InMemoryIdempotencyStore implements IdempotencyStorePort {
  private readonly records = new Map<string, IdempotencyRecord<unknown>>();
  async find<T>(scope: string, key: string): Promise<IdempotencyRecord<T> | null> { return (this.records.get(`${scope}\0${key}`) as IdempotencyRecord<T> | undefined) ?? null; }
  async save<T>(record: IdempotencyRecord<T>): Promise<void> { this.records.set(`${record.scope}\0${record.key}`, record); }
}

export async function executeGuardedWrite<TResult, TClient = unknown>(options: GuardedWriteOptions<TResult, TClient>): Promise<TResult> {
  if (options.actor !== undefined || options.allowedRoles !== undefined) assertWriteRoleAllowed(options.actor, options.allowedRoles ?? FINANCE_WRITE_ROLES);
  const idempotencyKey = extractIdempotencyKey(options.idempotencyHeader);
  if (options.replayWindowMs !== undefined && (!Number.isFinite(options.replayWindowMs) || options.replayWindowMs <= 0)) throw new Error('replayWindowMs must be positive');
  return options.lockPort.withAdvisoryLock(options.lockKeys, async (tx) => {
    const existing = await options.idempotencyStore.find<TResult>(options.idempotencyScope, idempotencyKey, tx.client);
    const nowMs = options.replayWindowMs !== undefined ? (options.clock ? options.clock.now().getTime() : Date.now()) : 0;
    if (existing && (options.replayWindowMs === undefined || nowMs - existing.createdAtMs < options.replayWindowMs)) return existing.result;
    const result = await options.execute(tx, idempotencyKey);
    await options.idempotencyStore.save({ scope: options.idempotencyScope, key: idempotencyKey, result, createdAtMs: nowMs }, tx.client);
    return result;
  });
}

export type ConcurrencyGuardViolationCode = 'DIRECT_PRISMA_CLIENT_FORBIDDEN' | 'CONCURRENCY_LOCK_REQUIRED' | 'VERSION_CAS_REQUIRED' | 'IDEMPOTENCY_GUARD_REQUIRED';
export interface ConcurrencyGuardViolation { code: ConcurrencyGuardViolationCode; message: string; filePath?: string; }
export interface ScanConcurrencyOptions { filePath?: string; kind?: 'auto' | 'finance-service' | 'controller'; }
export class ConcurrencyContractError extends Error {
  readonly code: ConcurrencyGuardViolationCode;
  readonly violations: readonly ConcurrencyGuardViolation[];
  constructor(violations: readonly ConcurrencyGuardViolation[]) {
    super(violations.map((item) => `[${item.code}] ${item.message}`).join('; '));
    this.name = 'ConcurrencyContractError'; this.code = violations[0].code; this.violations = violations;
  }
}

// P-01 §6.1 幂等键适用边界：login/refresh/logout/change-password 四个认证端点不要求 Idempotency-Key。
const EXEMPT_AUTH_PATHS = new Set(['login', 'refresh', 'logout', 'change-password', 'auth/login', 'auth/refresh', 'auth/logout', 'auth/change-password', 'api/v1/auth/login', 'api/v1/auth/refresh', 'api/v1/auth/logout', 'api/v1/auth/change-password']);

function stripSource(source: string, stripStrings: boolean): string {
  const star = 42;
  let out = '';
  for (let i = 0; i < source.length; ) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') { while (i < source.length && source[i] !== '\n') i += 1; }
    else if (ch === '/' && source.charCodeAt(i + 1) === star) {
      i += 2;
      while (i < source.length && !(source.charCodeAt(i) === star && source[i + 1] === '/')) { if (source[i] === '\n') out += '\n'; i += 1; }
      i += 2;
    } else if (stripStrings && (ch === "'" || ch === '"' || ch === '`')) {
      const q = ch; i += 1;
      while (i < source.length && source[i] !== q) i += source[i] === '\\' ? 2 : 1;
      i += 1; out += ' ';
    } else { out += ch; i += 1; }
  }
  return out;
}

function trimQuotes(value: string): string {
  const t = value.trim();
  const unwrapped = t.length >= 2 && `'"\``.includes(t[0]) && t[t.length - 1] === t[0] ? t.slice(1, -1).trim() : t;
  return unwrapped.replace(/^\/{1,}|\/{1,}$/g, '');
}

export function scanConcurrencyGuardViolations(source: string, options: ScanConcurrencyOptions = {}): ConcurrencyGuardViolation[] {
  const violations: ConcurrencyGuardViolation[] = [], filePath = options.filePath?.replace(/\\/g, '/'), kind = options.kind ?? 'auto';
  if (kind === 'auto' && filePath?.includes('/common/concurrency/')) return violations;
  const codeNoComments = stripSource(source, false), codeOnly = stripSource(source, true);
  if (!filePath?.endsWith('/prisma.service.ts') && /\bnew\s{1,}PrismaClient\s{0,}\(/.test(codeOnly)) {
    violations.push({ code: 'DIRECT_PRISMA_CLIENT_FORBIDDEN', message: '禁止绕过 PrismaService 直接 new PrismaClient()', filePath });
  }
  if (kind === 'controller' || (kind === 'auto' && /@Controller\s{0,}\(/.test(codeNoComments))) {
    const baseMatch = /@Controller\s{0,}\(([^)]{0,})\)/.exec(codeNoComments), base = baseMatch ? trimQuotes(baseMatch[1]) : '';
    let hasWrite = false;
    for (const m of codeNoComments.matchAll(/@(?:Post|Put|Patch|Delete)\s{0,}\(([^)]{0,})\)/g)) {
      const sub = trimQuotes(m[1]), full = base ? (sub ? `${base}/${sub}` : base) : sub;
      if (!EXEMPT_AUTH_PATHS.has(sub) && !EXEMPT_AUTH_PATHS.has(full)) { hasWrite = true; break; }
    }
    if (hasWrite && !/\b(?:extractIdempotencyKey|executeGuardedWrite|RequireIdempotencyKey)\b/.test(codeNoComments) && !/idempotency-key/i.test(codeNoComments)) {
      violations.push({ code: 'IDEMPOTENCY_GUARD_REQUIRED', message: '非豁免写接口缺少 Idempotency-Key 校验', filePath });
    }
  }
  const hasMutation = /\.\$transaction\s{0,}\(|\.(?:update|updateMany|upsert|delete|deleteMany)\s{0,}\(/.test(codeOnly) || (kind === 'finance-service' && /\.(?:create|createMany)\s{0,}\(/.test(codeOnly));
  if (hasMutation && !/\b(?:pg_advisory_xact_lock|withAdvisoryLock|executeGuardedWrite|ConcurrencyLockPort)\b/.test(codeNoComments)) {
    violations.push({ code: 'CONCURRENCY_LOCK_REQUIRED', message: '账务或并发写事务缺少 pg_advisory_xact_lock / ConcurrencyLockPort', filePath });
  }
  if (/\.(?:update|updateMany)\s{0,}\(/.test(codeOnly) && !/\b(?:assertExpectedVersion|assertCasUpdated|VERSION_CONFLICT|expectedVersion)\b/.test(codeNoComments) && !/\bversion\s{0,}:/.test(codeOnly)) {
    violations.push({ code: 'VERSION_CAS_REQUIRED', message: '并发更新缺少 version CAS 校验与 VERSION_CONFLICT 处理', filePath });
  }
  return violations;
}

export function assertConcurrencyGuardClean(source: string, options: ScanConcurrencyOptions = {}): void {
  const violations = scanConcurrencyGuardViolations(source, options);
  if (violations.length > 0) throw new ConcurrencyContractError(violations);
}
