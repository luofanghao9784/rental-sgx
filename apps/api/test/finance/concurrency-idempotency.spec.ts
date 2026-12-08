import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createFixedClock } from '../../../../packages/domain-rules/src/clock';
import { subMoney } from '../../../../packages/domain-rules/src/money';
import { DomainHttpException } from '../../src/common/http-envelope';
import type { PrismaService } from '../../src/common/prisma.service';
import {
  InMemoryAdvisoryLockAdapter, InMemoryIdempotencyStore, PG_ADVISORY_XACT_LOCK_SQL, PgAdvisoryLockAdapter,
  assertCasUpdated, assertConcurrencyGuardClean, assertExpectedVersion, assertFinanceWriteRole,
  executeGuardedWrite, extractIdempotencyKey, nextVersion, scanConcurrencyGuardViolations, type PrismaLikeClient,
} from '../../src/common/concurrency';

const API_SRC_DIR = path.resolve(__dirname, '../../src');

function listTsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? listTsFiles(full) : e.name.endsWith('.ts') ? [full] : [];
  });
}

async function expectDomainError(action: () => Promise<unknown> | unknown, status: number, errorCode: string): Promise<void> {
  try { await action(); expect.unreachable(`Expected DomainHttpException(${status}, ${errorCode})`); }
  catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    const err = error as DomainHttpException;
    expect(err.getStatus()).toBe(status);
    expect(err.errorCode).toBe(errorCode);
  }
}

function createBillDeductor(bill: { id: string; balance: string; version: number }, lockPort: InMemoryAdvisoryLockAdapter, store: InMemoryIdempotencyStore) {
  let writes = 0, active = 0, maxActive = 0;
  const run = (key: string, expectedVersion: number, actor: { role?: string; roles?: string[]; actorType?: string } = { role: 'FINANCE', actorType: 'INTERNAL_STAFF' }) =>
    executeGuardedWrite({
      lockPort, idempotencyStore: store, idempotencyScope: 'bill-deduct', lockKeys: { namespace: 'bill', resourceId: bill.id }, idempotencyHeader: { 'Idempotency-Key': key }, actor,
      execute: async () => {
        active += 1; maxActive = Math.max(maxActive, active);
        try {
          const snap = bill.version;
          await Promise.resolve();
          assertExpectedVersion(expectedVersion, snap, '账单');
          bill.balance = subMoney(bill.balance, '1000.00');
          bill.version = nextVersion(snap);
          writes += 1;
          return { billId: bill.id, balance: bill.balance, version: bill.version };
        } finally { active -= 1; }
      },
    });
  return { run, stats: () => ({ writes, maxActive }) };
}

describe('X-3-3 并发锁、version CAS 与幂等守卫', () => {
  it('并发不重复扣款', async () => {
    const bill = { id: '测试-勿用-bill-0001', balance: '3600.00', version: 3 };
    const { run, stats } = createBillDeductor(bill, new InMemoryAdvisoryLockAdapter(), new InMemoryIdempotencyStore());
    const [first, second] = await Promise.all([run('测试-勿用-idem-00002', 3), run('测试-勿用-idem-00002', 3)]);
    expect(stats().maxActive).toBe(1);
    expect(first).toStrictEqual({ billId: '测试-勿用-bill-0001', balance: '2600.00', version: 4 });
    expect(second).toStrictEqual(first);
    expect(stats().writes).toBe(1);
    expect(bill).toStrictEqual({ id: '测试-勿用-bill-0001', balance: '2600.00', version: 4 });
    expect(await run('测试-勿用-idem-00002', 3)).toStrictEqual(first);
    expect(stats().writes).toBe(1);
  });

  it('version CAS 冲突', async () => {
    const bill = { id: '测试-勿用-bill-0002', balance: '3600.00', version: 3 };
    const { run, stats } = createBillDeductor(bill, new InMemoryAdvisoryLockAdapter(), new InMemoryIdempotencyStore());
    const outcomes = await Promise.allSettled([run('测试-勿用-idem-00003', 3, { roles: ['FINANCE'], actorType: 'INTERNAL_STAFF' }), run('测试-勿用-idem-00004', 3, { roles: ['FINANCE'], actorType: 'INTERNAL_STAFF' })]);
    const fulfilled = outcomes.filter((item) => item.status === 'fulfilled');
    const rejected = outcomes.filter((item) => item.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(fulfilled[0].value).toStrictEqual({ billId: '测试-勿用-bill-0002', balance: '2600.00', version: 4 });
    expect(rejected[0].reason).toBeInstanceOf(DomainHttpException);
    const conflictErr = rejected[0].reason as DomainHttpException;
    expect(conflictErr.getStatus()).toBe(409);
    expect(conflictErr.errorCode).toBe('VERSION_CONFLICT');
    expect(stats().writes).toBe(1);
    expect(bill.version).toBe(4);
    await expectDomainError(() => assertCasUpdated(0, 3, '账单'), 409, 'VERSION_CONFLICT');
  });

  it('PG advisory lock 适配器生成并执行 hashtext 双参事务锁 SQL', async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const fakePrisma: PrismaLikeClient = {
      $transaction: async <T>(fn: (tx: { $queryRawUnsafe: <R>(sql: string, ...values: unknown[]) => Promise<R> }) => Promise<T>) =>
        fn({ $queryRawUnsafe: async <R>(sql: string, ...values: unknown[]) => { calls.push({ sql, params: values }); return [] as unknown as R; } }),
    };
    expect(typeof ((s: PrismaService): PgAdvisoryLockAdapter => new PgAdvisoryLockAdapter(s))).toBe('function');
    const result = await new PgAdvisoryLockAdapter(fakePrisma).withAdvisoryLock(
      [{ namespace: 'contract', resourceId: '测试-勿用-contract-1' }, { namespace: 'bill', resourceId: '测试-勿用-bill-0001' }],
      async (tx) => { await tx.acquireLock({ namespace: 'bill', resourceId: '测试-勿用-bill-0001' }); return 'locked-ok'; },
    );
    expect(result).toBe('locked-ok');
    expect(PG_ADVISORY_XACT_LOCK_SQL).toBe('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))');
    expect(calls).toStrictEqual([
      { sql: 'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', params: ['bill', '测试-勿用-bill-0001'] },
      { sql: 'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', params: ['contract', '测试-勿用-contract-1'] },
    ]);
  });

  it('缺幂等键与短幂等键分别抛出 IDEMPOTENCY_KEY_REQUIRED 与 IDEMPOTENCY_KEY_TOO_SHORT', async () => {
    const { run, stats } = createBillDeductor({ id: '测试-勿用-bill-0003', balance: '3600.00', version: 3 }, new InMemoryAdvisoryLockAdapter(), new InMemoryIdempotencyStore());
    await expectDomainError(() => extractIdempotencyKey({}), 400, 'IDEMPOTENCY_KEY_REQUIRED');
    await expectDomainError(() => extractIdempotencyKey({ 'Idempotency-Key': '   ' }), 400, 'IDEMPOTENCY_KEY_REQUIRED');
    await expectDomainError(() => extractIdempotencyKey({ 'idempotency-key': '测试-勿用-idem-0002' }), 400, 'IDEMPOTENCY_KEY_TOO_SHORT');
    expect(extractIdempotencyKey(new Headers({ 'idempotency-key': '  idem-test-00000002  ' }))).toBe('idem-test-00000002');
    await expectDomainError(() => run('测试-勿用-idem-0002', 3), 400, 'IDEMPOTENCY_KEY_TOO_SHORT');
    expect(stats().writes).toBe(0);
  });

  it('可选重放窗口默认永久同结果，显式配置窗口期内重放、超窗后重算', async () => {
    const clock = createFixedClock('2026-12-08'), lockPort = new InMemoryAdvisoryLockAdapter();
    let permRuns = 0, winRuns = 0;
    const permStore = new InMemoryIdempotencyStore(), winStore = new InMemoryIdempotencyStore();
    const runPerm = () => executeGuardedWrite({ lockPort, idempotencyStore: permStore, idempotencyScope: 'bill-deduct', lockKeys: { namespace: 'bill', resourceId: '测试-勿用-bill-0004' }, idempotencyHeader: '测试-勿用-idem-00005', clock, execute: async () => ({ seq: (permRuns += 1) }) });
    expect(await runPerm()).toStrictEqual({ seq: 1 });
    clock.advanceDays(365);
    expect(await runPerm()).toStrictEqual({ seq: 1 });
    expect(permRuns).toBe(1);
    clock.reset();
    const runWin = () => executeGuardedWrite({ lockPort, idempotencyStore: winStore, idempotencyScope: 'bill-deduct', lockKeys: { namespace: 'bill', resourceId: '测试-勿用-bill-0005' }, idempotencyHeader: '测试-勿用-idem-00006', replayWindowMs: 86_400_000, clock, execute: async () => ({ seq: (winRuns += 1) }) });
    expect(await runWin()).toStrictEqual({ seq: 1 });
    clock.advanceMs(86_399_999);
    expect(await runWin()).toStrictEqual({ seq: 1 });
    clock.advanceMs(1);
    expect(await runWin()).toStrictEqual({ seq: 2 });
    expect(winRuns).toBe(2);
  });

  it('非 FINANCE 角色写账单拒绝 AUTH_FORBIDDEN 且零写入', async () => {
    const { run, stats } = createBillDeductor({ id: '测试-勿用-bill-0006', balance: '3600.00', version: 3 }, new InMemoryAdvisoryLockAdapter(), new InMemoryIdempotencyStore());
    for (const role of ['LEASING', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER', 'CLIENT_READONLY']) {
      await expectDomainError(() => assertFinanceWriteRole({ role }), 403, 'AUTH_FORBIDDEN');
      await expectDomainError(() => run('测试-勿用-idem-00007', 3, { role, actorType: role === 'CLIENT_READONLY' ? 'EXTERNAL_SUBJECT' : 'INTERNAL_STAFF' }), 403, 'AUTH_FORBIDDEN');
    }
    await expectDomainError(() => assertFinanceWriteRole(null), 401, 'AUTH_UNAUTHORIZED');
    expect(stats().writes).toBe(0);
  });

  it('静态与契约检查拦截绕过锁、CAS、幂等键与直接 new PrismaClient', () => {
    expect(scanConcurrencyGuardViolations('const db = new PrismaClient();', { filePath: 'apps/api/src/finance/billing.service.ts' }).map((v) => v.code)).toStrictEqual(['DIRECT_PRISMA_CLIENT_FORBIDDEN']);
    expect(scanConcurrencyGuardViolations('async function pay(prisma: PrismaService) { return prisma.bill.update({ where: { id }, data: { status: "PAID" } }); }', { filePath: 'apps/api/src/finance/billing.service.ts', kind: 'finance-service' }).map((v) => v.code)).toStrictEqual(['CONCURRENCY_LOCK_REQUIRED', 'VERSION_CAS_REQUIRED']);
    expect(scanConcurrencyGuardViolations('@Controller("bills") export class BillController { @Post("collect") collect() {} }', { filePath: 'apps/api/src/finance/bill.controller.ts', kind: 'controller' }).map((v) => v.code)).toStrictEqual(['IDEMPOTENCY_GUARD_REQUIRED']);
    expect(scanConcurrencyGuardViolations('@Controller("api/v1/auth") export class AuthController { @Post("login") login() {} @Post("refresh") refresh() {} @Post("logout") logout() {} }', { filePath: 'apps/api/src/auth/auth.controller.ts', kind: 'controller' })).toStrictEqual([]);
    expect(scanConcurrencyGuardViolations('@Controller("bills") export class BillController { @Post("collect") collect() { return executeGuardedWrite(opts); } }', { filePath: 'apps/api/src/finance/bill.controller.ts', kind: 'controller' })).toStrictEqual([]);
    for (const file of listTsFiles(API_SRC_DIR)) {
      const rel = path.relative(path.resolve(__dirname, '../../../..'), file).replace(/\\/g, '/');
      const content = fs.readFileSync(file, 'utf8');
      assertConcurrencyGuardClean(content, { filePath: rel });
      if (rel.startsWith('apps/api/src/common/concurrency/')) expect(content.includes(String.fromCharCode(42))).toBe(false);
    }
  });
});
