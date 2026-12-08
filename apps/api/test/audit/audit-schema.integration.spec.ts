import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PRISMA_DIR = path.resolve(__dirname, '../../prisma');
const SCHEMA_PATH = path.join(PRISMA_DIR, 'schema.prisma');
const MIGRATION_SQL_PATH = path.join(
  PRISMA_DIR,
  'migrations',
  '20261208020000_add_audit_logs_append_only',
  'migration.sql',
);

const MIGRATOR_URL =
  process.env.TEST_MIGRATOR_DATABASE_URL ||
  'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const APP_URL =
  process.env.TEST_DATABASE_URL ||
  'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = `sgx_test_audit_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const u = new URL(rawUrl);
  u.searchParams.set('schema', schema);
  return u.toString();
};
const MIGRATOR_SCHEMA_URL = withSchema(MIGRATOR_URL, SCHEMA_NAME);
const APP_SCHEMA_URL = withSchema(APP_URL, SCHEMA_NAME);

function stripLineComments(source: string, prefix: string): string {
  return source
    .split(/\r?\n/)
    .map((line) => {
      const idx = line.indexOf(prefix);
      return idx >= 0 ? line.slice(0, idx) : line;
    })
    .join('\n');
}

function readCheckedFile(filePath: string): string {
  expect(existsSync(filePath)).toBe(true);
  return readFileSync(filePath, 'utf8');
}

function extractBlock(source: string, headerPattern: RegExp): string {
  const match = headerPattern.exec(source);
  expect(match === null).toBe(false);
  if (!match) throw new Error(`Missing block for ${headerPattern.source}`);
  const openBrace = source.indexOf('{', match.index);
  let depth = 0;
  for (let i = openBrace; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(openBrace + 1, i);
    }
  }
  throw new Error(`Unclosed block for ${headerPattern.source}`);
}

describe('审计日志只追加表与防改删触发器迁移（P-03 §5.1 / §5.2）', () => {
  it('DMMF 应包含 AuditLog 与 AuditIntegrityCheck 模型及对应枚举', () => {
    const enums = Object.fromEntries(
      Prisma.dmmf.datamodel.enums.map((e) => [e.name, e.values.map((v) => v.name)]),
    );

    expect(enums.ActorType).toEqual(['INTERNAL_STAFF', 'EXTERNAL_SUBJECT', 'SYSTEM']);
    expect(enums.AuditOutcome).toEqual(['SUCCESS', 'FAILURE']);
    expect(enums.AuditIntegrityStatus).toEqual(['PASSED', 'MISMATCH', 'GAP_DETECTED']);

    const byName = Object.fromEntries(Prisma.dmmf.datamodel.models.map((m) => [m.name, m]));
    expect(byName.AuditLog?.dbName).toBe('audit_logs');
    expect(byName.AuditIntegrityCheck?.dbName).toBe('audit_integrity_checks');

    const auditFields = Object.fromEntries(byName.AuditLog.fields.map((f) => [f.name, f]));
    expect(Object.keys(auditFields)).toEqual([
      'id', 'seqNo', 'actorType', 'actorId', 'actorNameMasked', 'actorRolesSnapshot',
      'occurredAt', 'actionCode', 'resourceType', 'resourceId', 'projectId', 'roomId',
      'beforeSnapshot', 'afterSnapshot', 'amountBefore', 'amountAfter', 'deltaAmount',
      'requestId', 'traceId', 'idempotencyKey', 'outcome', 'reason', 'payloadHash',
      'chainScopeKey', 'chainSeq', 'prevHash', 'entryHash',
    ]);
    expect(auditFields.updatedAt).toBeUndefined();
    expect(auditFields.version).toBeUndefined();
    expect(auditFields.chainSeq.isRequired).toBe(false);
    expect(auditFields.prevHash.isRequired).toBe(false);
    expect(auditFields.entryHash.isRequired).toBe(false);
    expect(auditFields.amountBefore).toMatchObject({ type: 'Decimal', isRequired: false });
    expect(auditFields.amountAfter).toMatchObject({ type: 'Decimal', isRequired: false });
    expect(auditFields.deltaAmount).toMatchObject({ type: 'Decimal', isRequired: false });
    expect(byName.AuditLog.uniqueFields).toEqual([['chainScopeKey', 'chainSeq']]);

    const checkFields = Object.fromEntries(byName.AuditIntegrityCheck.fields.map((f) => [f.name, f]));
    expect(Object.keys(checkFields)).toEqual([
      'id', 'checkedAt', 'chainScopeKey', 'fromSeqNo', 'toSeqNo',
      'checkedCount', 'status', 'firstBrokenSeqNo', 'batchSealHash', 'details',
    ]);
  });

  it('schema.prisma 与 migration.sql 应使用 Decimal(14,2)、Timestamptz(6)、防改删触发器与角色保护', () => {
    const schemaCode = stripLineComments(readCheckedFile(SCHEMA_PATH), '//');
    const auditBlock = extractBlock(schemaCode, /model\s+AuditLog\b/);
    const integrityBlock = extractBlock(schemaCode, /model\s+AuditIntegrityCheck\b/);
    expect(/\bFloat\b/.test(schemaCode)).toBe(false);
    expect(/\b(store|city|tenant|company)\w*\b/i.test(`${auditBlock}\n${integrityBlock}`)).toBe(false);
    expect(/amountBefore\s+Decimal\?[^\n]*@db\.Decimal\(14,\s*2\)/.test(auditBlock)).toBe(true);
    expect(/amountAfter\s+Decimal\?[^\n]*@db\.Decimal\(14,\s*2\)/.test(auditBlock)).toBe(true);
    expect(/deltaAmount\s+Decimal\?[^\n]*@db\.Decimal\(14,\s*2\)/.test(auditBlock)).toBe(true);
    expect(/occurredAt\s+DateTime[^\n]*@db\.Timestamptz\(6\)/.test(auditBlock)).toBe(true);

    const sqlCode = stripLineComments(readCheckedFile(MIGRATION_SQL_PATH), '--');
    expect(sqlCode.trim() === '').toBe(false);
    expect(/\b(FLOAT|DOUBLE\s+PRECISION|REAL)\b/i.test(sqlCode)).toBe(false);
    expect(/\b(store|city|tenant|company)\w*\b/i.test(sqlCode)).toBe(false);
    expect(/CREATE\s+TABLE\s+"staff_accounts"/.test(sqlCode)).toBe(false);
    expect(/CREATE\s+TABLE\s+"audit_logs"/.test(sqlCode)).toBe(true);
    expect(/CREATE\s+TABLE\s+"audit_integrity_checks"/.test(sqlCode)).toBe(true);
    expect(/prevent_audit_log_mutation/.test(sqlCode)).toBe(true);
    expect(/BEFORE\s+UPDATE\s+OR\s+DELETE\s+ON\s+"audit_logs"/i.test(sqlCode)).toBe(true);
    expect(/55000/.test(sqlCode)).toBe(true);
    expect(/pg_roles\s+WHERE\s+rolname\s*=\s*'sgx_app'/i.test(sqlCode)).toBe(true);
    expect(/REVOKE\s+UPDATE,\s*DELETE,\s*TRUNCATE\s+ON\s+TABLE\s+"audit_logs"\s+FROM\s+"sgx_app"/i.test(sqlCode)).toBe(true);
  });

  describe('PostgreSQL 16 真库只追加与防改删验证', () => {
    let migratorClient: PrismaClient;
    let appClient: PrismaClient;
    const insertedId = randomUUID();
    const projectId = '22222222-2222-4222-8222-222222222171';

    beforeAll(async () => {
      const bootstrap = new PrismaClient({ datasources: { db: { url: MIGRATOR_URL } } });
      await bootstrap.$connect();
      await bootstrap.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${SCHEMA_NAME}"`);
      await bootstrap.$executeRawUnsafe(`GRANT ALL ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
      await bootstrap.$disconnect();
      execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
        cwd: path.resolve(__dirname, '../..'),
        env: { ...process.env, DATABASE_URL: MIGRATOR_SCHEMA_URL },
        stdio: 'pipe',
      });
      migratorClient = new PrismaClient({ datasources: { db: { url: MIGRATOR_SCHEMA_URL } } });
      appClient = new PrismaClient({ datasources: { db: { url: APP_SCHEMA_URL } } });
      await migratorClient.$connect();
      await appClient.$connect();
    });

    afterAll(async () => {
      await appClient.$disconnect();
      if (migratorClient) {
        await migratorClient.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA_NAME}" CASCADE`);
        await migratorClient.$disconnect();
      }
    });

    it('sgx_app 可 INSERT 与 SELECT audit_logs，且被数据库拒绝 UPDATE/DELETE/TRUNCATE', async () => {
      const uniqueReq = `测试-勿用-req-${Date.now()}`;
      const created = await appClient.auditLog.create({
        data: {
          id: insertedId,
          actorType: 'INTERNAL_STAFF',
          actorId: '33333333-3333-4333-8333-333333333171',
          actorNameMasked: '测试-勿用-张*',
          actorRolesSnapshot: ['LEASING'],
          occurredAt: new Date('2026-12-08T02:00:00.000Z'),
          actionCode: 'room:status_change',
          resourceType: 'ROOM',
          resourceId: '44444444-4444-4444-8444-444444444171',
          projectId,
          beforeSnapshot: { status: 'VACANT' },
          afterSnapshot: { status: 'OCCUPIED' },
          amountBefore: '1000.00',
          amountAfter: '1200.50',
          deltaAmount: '200.50',
          requestId: uniqueReq,
          outcome: 'SUCCESS',
          reason: '测试-勿用-审计只追加验证',
          payloadHash: 'a'.repeat(64),
          chainScopeKey: `PROJECT:${projectId}`,
        },
      });

      expect(created.id).toBe(insertedId);
      expect(created.deltaAmount?.toFixed(2)).toBe('200.50');

      const found = await appClient.auditLog.findUnique({ where: { id: insertedId } });
      expect(found?.requestId).toBe(uniqueReq);
      expect(found?.chainSeq).toBeNull();
      expect(found?.prevHash).toBeNull();
      expect(found?.entryHash).toBeNull();

      await expect(
        appClient.$executeRawUnsafe(`UPDATE "audit_logs" SET "reason" = 'tampered' WHERE "id" = '${insertedId}'::uuid`),
      ).rejects.toThrow(/permission denied|AUDIT_IMMUTABLE_VIOLATION/i);

      await expect(
        appClient.$executeRawUnsafe(`DELETE FROM "audit_logs" WHERE "id" = '${insertedId}'::uuid`),
      ).rejects.toThrow(/permission denied|AUDIT_IMMUTABLE_VIOLATION/i);

      await expect(appClient.$executeRawUnsafe(`TRUNCATE TABLE "audit_logs"`)).rejects.toThrow(/permission denied/i);
    });

    it('即使迁移角色 sgx_migrator 对 audit_logs 执行 UPDATE/DELETE 也被触发器确定性拒绝', async () => {
      await expect(
        migratorClient.$executeRawUnsafe(
          `UPDATE "audit_logs" SET "reason" = 'tampered-by-migrator' WHERE "id" = '${insertedId}'::uuid`,
        ),
      ).rejects.toThrow(/AUDIT_IMMUTABLE_VIOLATION/);

      await expect(
        migratorClient.$executeRawUnsafe(`DELETE FROM "audit_logs" WHERE "id" = '${insertedId}'::uuid`),
      ).rejects.toThrow(/AUDIT_IMMUTABLE_VIOLATION/);

      const stillIntact = await appClient.auditLog.findUnique({ where: { id: insertedId } });
      expect(stillIntact?.reason).toBe('测试-勿用-审计只追加验证');
    });
  });
});
