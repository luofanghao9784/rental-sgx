// 通用事务级咨询锁端口与适配器：PG 用 pg_advisory_xact_lock，无库单测用内存互斥队列。

export const PG_ADVISORY_XACT_LOCK_SQL = 'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))';

export interface AdvisoryLockKey { namespace: string; resourceId: string; }
export interface AdvisoryLockQuery { sql: string; params: readonly [string, string]; }
export interface LockTransactionContext<TClient = unknown> {
  readonly client: TClient;
  acquireLock(key: AdvisoryLockKey): Promise<void>;
  acquireLocks(keys: readonly AdvisoryLockKey[]): Promise<void>;
}
export interface ConcurrencyLockPort<TClient = unknown> {
  withAdvisoryLock<T>(keys: AdvisoryLockKey | readonly AdvisoryLockKey[], work: (tx: LockTransactionContext<TClient>) => Promise<T>): Promise<T>;
}
export interface PrismaLikeTransaction {
  $queryRawUnsafe?<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
  $executeRawUnsafe?(query: string, ...values: unknown[]): Promise<unknown>;
}
export interface PrismaLikeClient<TTx extends PrismaLikeTransaction = PrismaLikeTransaction> { $transaction<T>(fn: (tx: TTx) => Promise<T>): Promise<T>; }

export function buildAdvisoryXactLockQuery(key: AdvisoryLockKey): AdvisoryLockQuery {
  const namespace = key.namespace.trim(), resourceId = key.resourceId.trim();
  if (!namespace || !resourceId) throw new Error('Advisory lock namespace and resourceId must be non-empty');
  return { sql: PG_ADVISORY_XACT_LOCK_SQL, params: [namespace, resourceId] };
}

export function normalizeAdvisoryLockKeys(keys: AdvisoryLockKey | readonly AdvisoryLockKey[]): AdvisoryLockKey[] {
  const list = Array.isArray(keys) ? keys : [keys];
  if (list.length === 0) throw new Error('At least one advisory lock key is required');
  const unique = new Map<string, AdvisoryLockKey>();
  for (const item of list) { const { params } = buildAdvisoryXactLockQuery(item); unique.set(`${params[0]}\0${params[1]}`, { namespace: params[0], resourceId: params[1] }); }
  return Array.from(unique.values()).sort((a, b) => (a.namespace === b.namespace ? a.resourceId.localeCompare(b.resourceId) : a.namespace.localeCompare(b.namespace)));
}

export class PgAdvisoryLockAdapter<TTx extends PrismaLikeTransaction = PrismaLikeTransaction> implements ConcurrencyLockPort<TTx> {
  constructor(private readonly prisma: PrismaLikeClient<TTx>) {}
  async withAdvisoryLock<T>(keys: AdvisoryLockKey | readonly AdvisoryLockKey[], work: (tx: LockTransactionContext<TTx>) => Promise<T>): Promise<T> {
    const initial = normalizeAdvisoryLockKeys(keys);
    return this.prisma.$transaction(async (rawTx) => {
      const held = new Set<string>();
      const acquireLock = async (key: AdvisoryLockKey): Promise<void> => {
        const q = buildAdvisoryXactLockQuery(key), id = `${q.params[0]}\0${q.params[1]}`;
        if (held.has(id)) return;
        // Prisma 6 的 $queryRaw 无法反序列化 pg_advisory_xact_lock 的 void 返回列
        // （P2010: Failed to deserialize column of type 'void'），因此优先走 $executeRaw；
        // 与 auth.service.ts / external-auth.service.ts 中既有的锁写法保持一致。
        if (typeof rawTx.$executeRawUnsafe === 'function') await rawTx.$executeRawUnsafe(q.sql, ...q.params);
        else if (typeof rawTx.$queryRawUnsafe === 'function') await rawTx.$queryRawUnsafe(q.sql, ...q.params);
        else throw new Error('Transaction client must expose $queryRawUnsafe or $executeRawUnsafe');
        held.add(id);
      };
      const acquireLocks = async (more: readonly AdvisoryLockKey[]): Promise<void> => { for (const k of normalizeAdvisoryLockKeys(more)) await acquireLock(k); };
      await acquireLocks(initial);
      return work({ client: rawTx, acquireLock, acquireLocks });
    });
  }
}

export class InMemoryAdvisoryLockAdapter implements ConcurrencyLockPort<undefined> {
  private readonly queues = new Map<string, Promise<void>>();
  private async lockSingle(id: string): Promise<() => void> {
    const prev = this.queues.get(id) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const tail = prev.then(() => current, () => current);
    this.queues.set(id, tail);
    await prev;
    return () => { release(); if (this.queues.get(id) === tail) this.queues.delete(id); };
  }
  async withAdvisoryLock<T>(keys: AdvisoryLockKey | readonly AdvisoryLockKey[], work: (tx: LockTransactionContext<undefined>) => Promise<T>): Promise<T> {
    const initial = normalizeAdvisoryLockKeys(keys), held = new Set<string>(), releasers: Array<() => void> = [];
    const acquireLock = async (key: AdvisoryLockKey): Promise<void> => {
      const { params } = buildAdvisoryXactLockQuery(key), id = `${params[0]}\0${params[1]}`;
      if (held.has(id)) return;
      releasers.push(await this.lockSingle(id));
      held.add(id);
    };
    const acquireLocks = async (more: readonly AdvisoryLockKey[]): Promise<void> => { for (const k of normalizeAdvisoryLockKeys(more)) await acquireLock(k); };
    try { await acquireLocks(initial); return await work({ client: undefined, acquireLock, acquireLocks }); }
    finally { for (let i = releasers.length - 1; i >= 0; i -= 1) releasers[i](); }
  }
}
