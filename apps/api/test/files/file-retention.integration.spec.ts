import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Prisma } from '@prisma/client';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLogWriter } from '../../src/audit/audit-log.writer';
import { encryptPii, hashPassword } from '../../src/auth/auth-crypto';
import { DomainHttpException } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { FilesLifecycleService } from '../../src/files/files.lifecycle.service';
import { FilesOriginalGrantService } from '../../src/files/files.original-grant.service';
import { InMemoryObjectStorage } from '../../src/files/object-storage.memory';

const BASE_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const MIGRATOR_BASE_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_DB_URL;
const SCHEMA_NAME = `sgx_test_retention_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string) => { const u = new URL(rawUrl); u.searchParams.set('schema', SCHEMA_NAME); return u.toString(); };
const TEST_DB_URL = withSchema(BASE_DB_URL);
const MIGRATOR_DB_URL = withSchema(MIGRATOR_BASE_URL);
const clock = createFixedClock('2026-12-08');
const BODY = Buffer.from('测试-勿用-到期归档对象');
const sha256Hex = (buffer: Buffer) => createHash('sha256').update(buffer).digest('hex');

let prisma: PrismaService, migrator: PrismaService, lifecycle: FilesLifecycleService, grants: FilesOriginalGrantService;
let storage: InMemoryObjectStorage;
let projectAId: string, projectBId: string, staffId: string;

async function expectDomainError(promise: Promise<unknown>, status: number, code: string): Promise<void> {
  try { await promise; } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    expect((error as DomainHttpException).getStatus()).toBe(status);
    expect((error as DomainHttpException).errorCode).toBe(code);
    return;
  }
  throw new Error('预期的领域拒绝未抛出');
}

function createFile(overrides: Partial<Prisma.FileAssetUncheckedCreateInput> = {}) {
  return prisma.fileAsset.create({
    data: {
      projectId: projectAId, roomId: randomUUID(), bizType: 'CONTRACT_SCAN', sensitivity: 'GENERAL_ATTACHMENT',
      originalFilenameCipher: '测试-勿用-cipher', safeDisplayName: '测试-勿用-附件.pdf', storageProvider: 'IN_MEMORY',
      objectKey: `测试-勿用/objects/${randomUUID()}`, mimeType: 'application/pdf', extension: 'pdf', sizeBytes: BigInt(BODY.length),
      sha256: sha256Hex(BODY), encryptionMode: 'SSE_S3', scanStatus: 'CLEAN', lifecycleStatus: 'ACTIVE',
      uploadedByActorType: 'INTERNAL_STAFF', uploadedByActorId: '测试-勿用-uploader', idempotencyKey: `测试-勿用-idem-${randomUUID()}`, ...overrides,
    },
  });
}
const auditsOf = (fileId: string) => prisma.auditLog.findMany({ where: { resourceId: fileId }, orderBy: { seqNo: 'asc' } });
const grantInput = (fileId: string, overrides: Record<string, unknown> = {}) => ({ fileId, projectId: projectAId, granteeActorId: randomUUID(), reason: '测试-勿用-查看证件原件', ttlMinutes: 30, staffId, roles: ['LEASING'], requestId: '测试-勿用-请求', idempotencyKey: `测试-勿用-grant-${randomUUID()}`, ...overrides });

beforeAll(async () => {
  migrator = new PrismaService({ datasources: { db: { url: MIGRATOR_BASE_URL } } });
  await migrator.$connect();
  await migrator.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${SCHEMA_NAME}"`);
  await migrator.$executeRawUnsafe(`GRANT ALL ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: path.resolve(__dirname, '../..'), env: { ...process.env, DATABASE_URL: MIGRATOR_DB_URL }, stdio: 'pipe' });
  await migrator.$executeRawUnsafe(`GRANT USAGE ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  await migrator.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  process.env.DATABASE_URL = TEST_DB_URL;
  prisma = new PrismaService({ datasources: { db: { url: TEST_DB_URL } } });
  await prisma.$connect();
  storage = new InMemoryObjectStorage();
  const audit = new AuditLogWriter(prisma, clock);
  lifecycle = new FilesLifecycleService(prisma, clock, storage, audit);
  grants = new FilesOriginalGrantService(prisma, clock, audit);
});

afterAll(async () => {
  if (prisma) await prisma.$disconnect();
  if (migrator) {
    await migrator.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA_NAME}" CASCADE`);
    await migrator.$disconnect();
  }
});

beforeEach(async () => {
  clock.reset();
  await migrator.$executeRawUnsafe(`TRUNCATE TABLE "${SCHEMA_NAME}"."audit_logs"`);
  await prisma.fileOriginalAccessGrant.deleteMany();
  await prisma.fileAsset.deleteMany();
  await prisma.staffAccount.deleteMany();
  projectAId = randomUUID();
  projectBId = randomUUID();
  staffId = (await prisma.staffAccount.create({
    data: {
      username: `测试-勿用-retention-${randomUUID().slice(0, 8)}`, passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-员工'), nameBlindIndex: `bi-${randomUUID()}`, phoneCipher: encryptPii('13800138000'), phoneBlindIndex: `bp-${randomUUID()}`,
    },
  })).id;
});

describe('FilesLifecycleService.cleanupExpired 保留期到期清理（真 PG，P-02 AC-05/AC-06）', () => {
  it('到期且 legalHold=false 的 ACTIVE/SOFT_DELETED 文件流转 EXPIRED_ARCHIVED 并写 file:delete_expired 审计', async () => {
    const active = await createFile({ retentionExpiresAt: new Date(clock.now().getTime() - 3_600_000) });
    const softDeleted = await createFile({ lifecycleStatus: 'SOFT_DELETED', retentionExpiresAt: new Date(clock.now().getTime() - 1_000) });
    await storage.putObject({ objectKey: active.objectKey, body: BODY, contentType: 'application/pdf', sha256: sha256Hex(BODY) });
    await storage.putObject({ objectKey: softDeleted.objectKey, body: BODY, contentType: 'application/pdf', sha256: sha256Hex(BODY) });
    const result = await lifecycle.cleanupExpired('测试-勿用-清理请求');
    expect(result).toEqual({ archived: 2, skipped: 0 });
    for (const file of [active, softDeleted]) {
      const row = await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } });
      expect(row.lifecycleStatus).toBe('EXPIRED_ARCHIVED');
      expect(row.version).toBe(file.version + 1);
      const audits = await auditsOf(file.id);
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({ actionCode: 'file:delete_expired', resourceType: 'FILE_ASSET', actorType: 'SYSTEM', outcome: 'SUCCESS' });
    }
  });

  it('未到期、retention=null 或 legalHold=true 的文件不清理且零审计', async () => {
    const future = await createFile({ retentionExpiresAt: new Date(clock.now().getTime() + 86_400_000) });
    const noRetention = await createFile({ retentionExpiresAt: null });
    const legalHold = await createFile({ legalHold: true, retentionExpiresAt: new Date(clock.now().getTime() - 1_000) });
    const result = await lifecycle.cleanupExpired('测试-勿用-清理请求');
    expect(result).toEqual({ archived: 0, skipped: 0 });
    for (const file of [future, noRetention, legalHold]) {
      expect((await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } })).lifecycleStatus).toBe('ACTIVE');
      expect(await auditsOf(file.id)).toHaveLength(0);
    }
    expect(await lifecycle.cleanupExpired('测试-勿用-清理请求')).toEqual({ archived: 0, skipped: 0 });
  });
});

describe('FilesOriginalGrantService 证件原件逐次授权签发（真 PG，P-02 §3.4/AC-04）', () => {
  it('为 ORIGINAL_DOCUMENT 文件签发 ACTIVE 授权单（expiresAt=固定时钟+ttl）并写 file:original_grant 审计', async () => {
    const file = await createFile({ bizType: 'TENANT_ID_ORIGINAL', sensitivity: 'ORIGINAL_DOCUMENT' });
    const input = grantInput(file.id);
    const result = await grants.createOriginalGrant(input);
    expect(result).toMatchObject({ fileId: file.id, status: 'ACTIVE' });
    expect(result.expiresAt).toBe(new Date(clock.now().getTime() + 30 * 60_000).toISOString());
    const grant = await prisma.fileOriginalAccessGrant.findUniqueOrThrow({ where: { id: result.grantId } });
    expect(grant).toMatchObject({ fileId: file.id, projectId: projectAId, granteeActorId: input.granteeActorId, grantedByStaffId: staffId, status: 'ACTIVE', consumedAt: null });
    const audits = await auditsOf(file.id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actionCode: 'file:original_grant', resourceType: 'FILE_ASSET', actorType: 'INTERNAL_STAFF' });
  });

  it('同一幂等键重放返回首次 grantId，不重复建单/写审计', async () => {
    const file = await createFile({ bizType: 'TENANT_QUALIFICATION_DOC', sensitivity: 'ORIGINAL_DOCUMENT' });
    const input = grantInput(file.id);
    const first = await grants.createOriginalGrant(input);
    const replay = await grants.createOriginalGrant(input);
    expect(replay).toEqual(first);
    expect(await prisma.fileOriginalAccessGrant.count({ where: { fileId: file.id } })).toBe(1);
    expect(await auditsOf(file.id)).toHaveLength(1);
  });

  it('非原件业务类型 400、跨项目或不存在文件 404，均不建单零审计', async () => {
    const normal = await createFile();
    await expectDomainError(grants.createOriginalGrant(grantInput(normal.id)), 400, 'VALIDATION_ERROR');
    const originalFile = await createFile({ bizType: 'TENANT_ID_ORIGINAL', sensitivity: 'ORIGINAL_DOCUMENT' });
    await expectDomainError(grants.createOriginalGrant(grantInput(originalFile.id, { projectId: projectBId })), 404, 'FILE_NOT_FOUND');
    await expectDomainError(grants.createOriginalGrant(grantInput(randomUUID())), 404, 'FILE_NOT_FOUND');
    expect(await prisma.fileOriginalAccessGrant.count()).toBe(0);
    expect(await auditsOf(normal.id)).toHaveLength(0);
  });
});
