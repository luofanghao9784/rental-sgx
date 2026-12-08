import { describe, expect, it } from 'vitest';
import { PG_ADVISORY_XACT_LOCK_SQL, PgAdvisoryLockAdapter, type PrismaLikeClient } from '../../src/common/concurrency/advisory-lock';

describe('PG advisory lock 适配器的 raw 执行通道（回归：void 列反序列化失败）', () => {
  it('事务客户端同时暴露两种 raw 通道时优先 $executeRawUnsafe，SQL 与参数保持 hashtext 双参', async () => {
    const channelCalls: Array<{ channel: 'execute' | 'query'; sql: string; params: unknown[] }> = [];
    type FakeTx = { $executeRawUnsafe: (sql: string, ...values: unknown[]) => Promise<unknown>; $queryRawUnsafe: <R>(sql: string, ...values: unknown[]) => Promise<R> };
    const dualChannelPrisma: PrismaLikeClient = {
      $transaction: async <T>(fn: (tx: FakeTx) => Promise<T>) =>
        fn({
          $executeRawUnsafe: async (sql: string, ...values: unknown[]) => { channelCalls.push({ channel: 'execute', sql, params: values }); return 1; },
          $queryRawUnsafe: async <R>(sql: string, ...values: unknown[]) => { channelCalls.push({ channel: 'query', sql, params: values }); return [] as unknown as R; },
        }),
    };
    const lockedResult = await new PgAdvisoryLockAdapter(dualChannelPrisma).withAdvisoryLock({ namespace: 'room', resourceId: '测试-勿用-room-01' }, async () => 'locked');
    expect(lockedResult).toBe('locked');
    expect(channelCalls).toStrictEqual([{ channel: 'execute', sql: PG_ADVISORY_XACT_LOCK_SQL, params: ['room', '测试-勿用-room-01'] }]);
  });

  it('事务客户端只有 $queryRawUnsafe 时回退查询通道，保持内存假实现兼容', async () => {
    const fallbackCalls: Array<{ sql: string; params: unknown[] }> = [];
    type QueryOnlyTx = { $queryRawUnsafe: <R>(sql: string, ...values: unknown[]) => Promise<R> };
    const queryOnlyPrisma: PrismaLikeClient = {
      $transaction: async <T>(fn: (tx: QueryOnlyTx) => Promise<T>) =>
        fn({ $queryRawUnsafe: async <R>(sql: string, ...values: unknown[]) => { fallbackCalls.push({ sql, params: values }); return [] as unknown as R; } }),
    };
    await new PgAdvisoryLockAdapter(queryOnlyPrisma).withAdvisoryLock(
      [{ namespace: 'bill', resourceId: '测试-勿用-bill-0001' }, { namespace: 'bill', resourceId: '测试-勿用-bill-0002' }],
      async () => undefined,
    );
    expect(fallbackCalls).toStrictEqual([
      { sql: PG_ADVISORY_XACT_LOCK_SQL, params: ['bill', '测试-勿用-bill-0001'] },
      { sql: PG_ADVISORY_XACT_LOCK_SQL, params: ['bill', '测试-勿用-bill-0002'] },
    ]);
  });
});
