import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { maskName, maskPhone } from '@sgx/domain-rules/masking';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditIntegrityService } from '../../src/audit/audit-integrity.service';
import { AuditLogWriter, type AuditEventInput } from '../../src/audit/audit-log.writer';
import { AuditModule } from '../../src/audit/audit.module';
import { DomainHttpException } from '../../src/common/http-envelope';

const MIGRATOR_URL =
  process.env.TEST_MIGRATOR_DATABASE_URL ||
  'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const APP_URL =
  process.env.TEST_DATABASE_URL ||
  'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = `sgx_test_audit_writer_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const u = new URL(rawUrl);
  u.searchParams.set('schema', schema);
  return u.toString();
};
const MIGRATOR_SCHEMA_URL = withSchema(MIGRATOR_URL, SCHEMA_NAME);
const APP_SCHEMA_URL = withSchema(APP_URL, SCHEMA_NAME);

const clock = createFixedClock('2026-12-08');
const projectId = '22222222-2222-4222-8222-222222222272';
const rawName = '测试-勿用李四';
const rawPhone = '13900002272';

const baseEvent = (overrides: Partial<AuditEventInput> = {}): AuditEventInput => ({
  actor: {
    actorType: 'INTERNAL_STAFF',
    actorId: '55555555-5555-4555-8555-555555555272',
    actorName: rawName,
    actorRoles: ['LEASING'],
  },
  actionCode: 'bill:collect',
  resourceType: 'BILL',
  resourceId: '66666666-6666-4666-8666-666666666272',
  projectId,
  roomId: '77777777-7777-4777-8777-777777777272',
  beforeSnapshot: { tenantName: rawName, contactPhone: rawPhone },
  afterSnapshot: { tenantName: rawName, contactPhone: rawPhone, password: '测试-勿用-凭据' },
  money: { amountBefore: '0.00', amountAfter: '1200.50' },
  requestId: `测试-勿用-req-${randomUUID()}`,
  traceId: '测试-勿用-trace',
  idempotencyKey: '测试-勿用-idem-000000000272',
  outcome: 'SUCCESS',
  ...overrides,
});

async function captureAuditError(execute: () => Promise<unknown>): Promise<DomainHttpException> {
  try {
    await execute();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    return error as DomainHttpException;
  }
  throw new Error('测试-勿用：预期敏感读审计落库失败被阻断，但调用成功返回');
}

describe('P-03 审计写入 SDK 真 PG 集成（同事务/敏感读阻断/seqNo 空洞校验）', () => {
  let app: INestApplicationContext | undefined;
  let migratorClient: PrismaClient;
  let appClient: PrismaClient;
  let writer: AuditLogWriter;
  let integrity: AuditIntegrityService;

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
    process.env.DATABASE_URL = APP_SCHEMA_URL;
    app = await NestFactory.createApplicationContext(AuditModule.forRoot({ clock }), { logger: false });
    writer = app.get(AuditLogWriter);
    integrity = app.get(AuditIntegrityService);
  });

  afterAll(async () => {
    if (app) await app.close();
    if (appClient) await appClient.$disconnect();
    if (migratorClient) {
      await migratorClient.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA_NAME}" CASCADE`);
      await migratorClient.$disconnect();
    }
  });

  it('业务事务提交后审计同事务落库：固定时钟、掩码、Decimal 金额与回执一致', async () => {
    const receipt = await appClient.$transaction((tx) => writer.record(tx, baseEvent()));
    expect(receipt.seqNo).toMatch(/^\d+$/);
    expect(receipt.occurredAt).toBe('2026-12-07T16:00:00.000Z');
    expect(receipt.occurredAtShanghai).toBe('2026-12-08T00:00:00+08:00');
    expect(receipt.deltaAmount).toBe('1200.50');

    const row = await appClient.auditLog.findUniqueOrThrow({ where: { id: receipt.id } });
    expect(row.occurredAt).toEqual(clock.now());
    expect(row.actorNameMasked).toBe(maskName(rawName));
    expect(row.actorRolesSnapshot).toEqual(['LEASING']);
    expect(row.beforeSnapshot).toEqual({ tenantName: maskName(rawName), contactPhone: maskPhone(rawPhone) });
    expect(row.afterSnapshot).toEqual({ tenantName: maskName(rawName), contactPhone: maskPhone(rawPhone) });
    expect(row.amountBefore?.toFixed(2)).toBe('0.00');
    expect(row.amountAfter?.toFixed(2)).toBe('1200.50');
    expect(row.deltaAmount?.toFixed(2)).toBe('1200.50');
    expect(row.payloadHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.chainScopeKey).toBe(`PROJECT:${projectId}`);
    expect(row.chainSeq).toBeNull();
    expect(row.prevHash).toBeNull();
    expect(row.entryHash).toBeNull();
  });

  it('业务事务回滚时审计写入随之回滚，不残留审计行', async () => {
    const rolledBackRequestId = `测试-勿用-req-${randomUUID()}`;
    const countBefore = await appClient.auditLog.count();
    await expect(
      appClient.$transaction(async (tx) => {
        await writer.record(tx, baseEvent({
          actionCode: 'bill:waive',
          requestId: rolledBackRequestId,
          money: { amountBefore: '1200.50', amountAfter: '0.00' },
        }));
        throw new Error('测试-勿用-业务写入失败触发回滚');
      }),
    ).rejects.toThrow('测试-勿用-业务写入失败触发回滚');
    expect(await appClient.auditLog.count()).toBe(countBefore);
    expect(await appClient.auditLog.findFirst({ where: { requestId: rolledBackRequestId } })).toBeNull();
  });

  it('seqNo 空洞（业务回滚天然消耗序列）校验 PASSED，不误报 GAP_DETECTED 且只写校验行', async () => {
    const secondReceipt = await appClient.$transaction((tx) => writer.record(tx, baseEvent()));
    const rows = await appClient.auditLog.findMany({
      where: { chainScopeKey: `PROJECT:${projectId}` },
      orderBy: { seqNo: 'asc' },
    });
    expect(rows.length).toBe(2);
    expect(Number(rows[1].seqNo - rows[0].seqNo)).toBe(2);

    const auditCountBefore = await appClient.auditLog.count();
    const result = await integrity.verifyRange({ chainScopeKey: `PROJECT:${projectId}` });
    expect(result.status).toBe('PASSED');
    expect(result.checkedCount).toBe(2);
    expect(result.firstBrokenSeqNo).toBeNull();
    expect(await appClient.auditLog.count()).toBe(auditCountBefore);

    const check = await appClient.auditIntegrityCheck.findUniqueOrThrow({ where: { id: result.checkId } });
    expect(check.status).toBe('PASSED');
    expect(check.checkedAt).toEqual(clock.now());
    expect(check.chainScopeKey).toBe(`PROJECT:${projectId}`);
    expect(check.checkedCount).toBe(2);
    expect(check.fromSeqNo.toString()).toBe(rows[0].seqNo.toString());
    expect(check.toSeqNo.toString()).toBe(secondReceipt.seqNo);
    expect(check.batchSealHash).toBeNull();
    expect(check.details).toBeNull();
  });

  it('payloadHash 被篡改时校验检出 MISMATCH，绝不改写审计行', async () => {
    const forged = await appClient.auditLog.create({
      data: {
        actorType: 'SYSTEM',
        actorId: '测试-勿用-system',
        actorNameMasked: 'SYSTEM_JOB',
        actorRolesSnapshot: [],
        occurredAt: clock.now(),
        actionCode: 'audit:verify_run',
        resourceType: 'AUDIT_LOG',
        resourceId: randomUUID(),
        projectId,
        requestId: `测试-勿用-req-${randomUUID()}`,
        outcome: 'SUCCESS',
        payloadHash: 'f'.repeat(64),
        chainScopeKey: `PROJECT:${projectId}`,
      },
    });
    const auditCountBefore = await appClient.auditLog.count();
    const result = await integrity.verifyRange({ chainScopeKey: `PROJECT:${projectId}` });
    expect(result.status).toBe('MISMATCH');
    expect(result.checkedCount).toBe(auditCountBefore);
    expect(result.firstBrokenSeqNo).toBe(forged.seqNo.toString());

    const check = await appClient.auditIntegrityCheck.findUniqueOrThrow({ where: { id: result.checkId } });
    expect(check.status).toBe('MISMATCH');
    expect(check.firstBrokenSeqNo?.toString()).toBe(forged.seqNo.toString());
    expect(await appClient.auditLog.count()).toBe(auditCountBefore);
    const forgedRow = await appClient.auditLog.findUniqueOrThrow({ where: { id: forged.id } });
    expect(forgedRow.payloadHash).toBe('f'.repeat(64));
  });

  it('recordReadAccess 在返回数据前同步落库敏感读审计行', async () => {
    const receipt = await writer.recordReadAccess(baseEvent({
      actionCode: 'document:view_original',
      resourceType: 'FILE_ASSET',
      resourceId: randomUUID(),
      money: null,
    }));
    expect(receipt.deltaAmount).toBeNull();
    const row = await appClient.auditLog.findUniqueOrThrow({ where: { id: receipt.id } });
    expect(row.actionCode).toBe('document:view_original');
    expect(row.resourceType).toBe('FILE_ASSET');
    expect(row.amountBefore).toBeNull();
    expect(row.amountAfter).toBeNull();
    expect(row.deltaAmount).toBeNull();
  });

  it('敏感读审计落库失败时返回 500 AUDIT_WRITE_FAILED 阻断数据返回', async () => {
    await migratorClient.$executeRawUnsafe(
      `REVOKE INSERT ON TABLE "${SCHEMA_NAME}"."audit_logs" FROM "sgx_app"`,
    );
    const countBefore = await appClient.auditLog.count();
    try {
      const error = await captureAuditError(() => writer.recordReadAccess(baseEvent({
        actionCode: 'document:view_original',
        resourceType: 'FILE_ASSET',
        resourceId: randomUUID(),
        money: null,
      })));
      expect(error.getStatus()).toBe(500);
      expect(error.errorCode).toBe('AUDIT_WRITE_FAILED');
      expect(await appClient.auditLog.count()).toBe(countBefore);
    } finally {
      await migratorClient.$executeRawUnsafe(
        `GRANT INSERT ON TABLE "${SCHEMA_NAME}"."audit_logs" TO "sgx_app"`,
      );
    }
  });
});
