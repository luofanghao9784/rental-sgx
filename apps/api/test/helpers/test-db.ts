import { execFileSync } from 'node:child_process';
import path from 'node:path';
import Redis from 'ioredis';
import { createFixedClock, maskName, maskPhone } from '../../../../packages/domain-rules/src';
import { PrismaService } from '../../src/common/prisma.service';

const API_ROOT = path.resolve(__dirname, '../..');
const SAFE_TEST_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'postgres', 'db']);

export interface FailureSnapshot {
  caseName: string;
  businessDate: string;
  capturedAtUtc: string;
  tables: Record<string, Array<Record<string, string | number | boolean | null>>>;
}

export interface TestDbContext {
  workerId: string;
  databaseUrl: string;
  prisma: PrismaService;
  resetData(): Promise<void>;
  captureFailureSnapshot(caseName: string, scope?: { projectIds?: string[] }): Promise<FailureSnapshot>;
  dispose(): Promise<void>;
}

export function assertSafeTestDatabaseUrl(url: string): void {
  if (!url || !url.trim()) throw new Error('TEST_DATABASE_URL is required and cannot be empty');
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error(`Invalid TEST_DATABASE_URL: ${url}`); }
  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error(`TEST_DATABASE_URL must use postgresql protocol, got: ${parsed.protocol}`);
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!SAFE_TEST_HOSTS.has(host)) throw new Error(`Refusing non-local/non-CI database host: ${host}`);
  const dbName = parsed.pathname.replace(/^\//, '');
  const schema = parsed.searchParams.get('schema') ?? '';
  const hasTestMarker = (v: string) => v.includes('_test') || v.includes('sgx_test_');
  if (!hasTestMarker(dbName) && !hasTestMarker(schema)) {
    throw new Error(`Refusing database without _test/sgx_test_ marker: db=${dbName || '<empty>'}`);
  }
}

async function listTablesInDeleteOrder(prisma: PrismaService): Promise<string[]> {
  const tables = await prisma.$queryRawUnsafe<Array<{ tablename: string }>>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY tablename`,
  );
  const fks = await prisma.$queryRawUnsafe<Array<{ child: string; parent: string }>>(
    `SELECT c.relname AS child, p.relname AS parent FROM pg_constraint fk JOIN pg_class c ON c.oid = fk.conrelid JOIN pg_class p ON p.oid = fk.confrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE fk.contype = 'f' AND n.nspname = 'public'`,
  );
  const parentsOf = new Map<string, Set<string>>();
  for (const t of tables) parentsOf.set(t.tablename, new Set());
  for (const fk of fks) { if (fk.child !== fk.parent) parentsOf.get(fk.child)?.add(fk.parent); }
  const visited = new Set<string>();
  const ordered: string[] = [];
  const visit = (name: string) => {
    if (visited.has(name)) return;
    visited.add(name);
    for (const p of parentsOf.get(name) ?? []) visit(p);
    ordered.push(name);
  };
  for (const t of tables) visit(t.tablename);
  return ordered.reverse();
}

export async function createTestDb(options?: { withRedis?: boolean }): Promise<TestDbContext> {
  const databaseUrl = process.env.TEST_DATABASE_URL ?? '';
  assertSafeTestDatabaseUrl(databaseUrl);
  const migratorUrl = process.env.TEST_MIGRATOR_DATABASE_URL || databaseUrl;
  assertSafeTestDatabaseUrl(migratorUrl);
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: API_ROOT,
    env: { ...process.env, DATABASE_URL: migratorUrl },
    stdio: 'pipe',
  });
  const prisma = new PrismaService({ datasources: { db: { url: databaseUrl } } });
  await prisma.$connect();
  const migratorPrisma = migratorUrl === databaseUrl ? prisma : new PrismaService({ datasources: { db: { url: migratorUrl } } });
  if (migratorPrisma !== prisma) await migratorPrisma.$connect();
  const redis = options?.withRedis ? new Redis(process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379/1') : null;
  if (redis) await redis.ping();

  const resetData = async (): Promise<void> => {
    const tables = await listTablesInDeleteOrder(migratorPrisma);
    if (tables.length > 0) {
      await migratorPrisma.$executeRawUnsafe(
        `TRUNCATE TABLE ${tables.map((t) => `"public"."${t}"`).join(', ')} RESTART IDENTITY CASCADE`,
      );
    }
    if (redis) await redis.flushdb();
  };

  const captureFailureSnapshot = async (caseName: string, scope?: { projectIds?: string[] }): Promise<FailureSnapshot> => {
    const clock = createFixedClock();
    const projectIds = scope?.projectIds;
    const accounts = await prisma.staffAccount.findMany({
      where: projectIds?.length ? { projectScopes: { some: { projectId: { in: projectIds } } } } : undefined,
      select: { id: true, username: true, status: true, dataScopeMode: true, tokenVersion: true, version: true },
      orderBy: { id: 'asc' },
    });
    return {
      caseName,
      businessDate: clock.todayIso(),
      capturedAtUtc: clock.now().toISOString(),
      tables: {
        staff_accounts: accounts.map((a) => ({
          id: a.id, username: a.username, nameMasked: maskName(a.username), phoneMasked: maskPhone('00000000000'),
          status: a.status, dataScopeMode: a.dataScopeMode, tokenVersion: a.tokenVersion, version: a.version,
        })),
      },
    };
  };

  const dispose = async (): Promise<void> => {
    await prisma.$disconnect();
    if (migratorPrisma !== prisma) await migratorPrisma.$disconnect();
    if (redis) await redis.quit();
  };
  return { workerId: process.env.VITEST_WORKER_ID ?? '1', databaseUrl, prisma, resetData, captureFailureSnapshot, dispose };
}
