import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Prisma } from '@prisma/client';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLogWriter } from '../../src/audit/audit-log.writer';
import { encryptPii, hashPassword } from '../../src/auth/auth-crypto';
import { DomainHttpException } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { FilesLifecycleService, type SetLegalHoldInput } from '../../src/files/files.lifecycle.service';
import { InMemoryObjectStorage } from '../../src/files/object-storage.memory';

const BASE_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const MIGRATOR_BASE_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_DB_URL;
const SCHEMA_NAME = `sgx_test_lifecycle_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string) => { const u = new URL(rawUrl); u.searchParams.set('schema', SCHEMA_NAME); return u.toString(); };
const TEST_DB_URL = withSchema(BASE_DB_URL);
const MIGRATOR_DB_URL = withSchema(MIGRATOR_BASE_URL);
const clock = createFixedClock('2026-12-08');

let prisma: PrismaService, migrator: PrismaService, service: FilesLifecycleService;
let projectAId: string, projectBId: string, staffId: string;

async function expectDomainError(promise: Promise<unknown>, status: number, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    const domainError = error as DomainHttpException;
    expect(domainError.getStatus()).toBe(status);
    expect(domainError.errorCode).toBe(code);
    return;
  }
  throw new Error('预期的领域拒绝未抛出');
}

function createFile(overrides: Partial<Prisma.FileAssetUncheckedCreateInput> = {}) {
  return prisma.fileAsset.create({
    data: {
      projectId: projectAId,
      roomId: randomUUID(),
      bizType: 'CONTRACT_SCAN',
      sensitivity: 'GENERAL_ATTACHMENT',
      originalFilenameCipher: '测试-勿用-cipher',
      safeDisplayName: '测试-勿用-合同扫描件.pdf',
      storageProvider: 'IN_MEMORY',
      objectKey: `测试-勿用/objects/${randomUUID()}`,
      mimeType: 'application/pdf',
      extension: 'pdf',
      sizeBytes: BigInt(5),
      sha256: 'a'.repeat(64),
      encryptionMode: 'SSE_S3',
      scanStatus: 'CLEAN',
      lifecycleStatus: 'ACTIVE',
      uploadedByActorType: 'INTERNAL_STAFF',
      uploadedByActorId: '测试-勿用-uploader',
      idempotencyKey: `测试-勿用-idem-${randomUUID()}`,
      ...overrides,
    },
  });
}

const baseInput = (fileId: string, overrides: Partial<SetLegalHoldInput> = {}): SetLegalHoldInput => ({
  fileId,
  projectId: projectAId,
  expectedVersion: 0,
  reason: '测试-勿用-删除原因',
  staffId,
  roles: ['LEASING'],
  requestId: '测试-勿用-请求',
  idempotencyKey: `测试-勿用-idem-${randomUUID()}`,
  legalHold: false,
  ...overrides,
});
const auditsOf = (fileId: string) => prisma.auditLog.findMany({ where: { resourceId: fileId }, orderBy: { seqNo: 'asc' } });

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
  service = new FilesLifecycleService(prisma, clock, new InMemoryObjectStorage(), new AuditLogWriter(prisma, clock));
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
  await prisma.fileAsset.deleteMany();
  await prisma.staffAccount.deleteMany();
  projectAId = randomUUID();
  projectBId = randomUUID();
  staffId = (await prisma.staffAccount.create({
    data: {
      username: `测试-勿用-lifecycle-${randomUUID().slice(0, 8)}`,
      passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-员工'),
      nameBlindIndex: `bi-${randomUUID()}`,
      phoneCipher: encryptPii('13800138000'),
      phoneBlindIndex: `bp-${randomUUID()}`,
    },
  })).id;
});

describe('FilesLifecycleService 逻辑软删与法律保留锁（真 PG 集成，P-02 §5.2/AC-05）', () => {
  it('ACTIVE 文件软删成功：SOFT_DELETED、deletedAt=固定时钟、version+1，并同事务写 file:delete 审计', async () => {
    const file = await createFile();
    const result = await service.softDeleteFile(baseInput(file.id));
    expect(result).toEqual({ fileId: file.id, lifecycleStatus: 'SOFT_DELETED', deletedAt: clock.now().toISOString(), version: 1 });
    const row = await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } });
    expect(row.lifecycleStatus).toBe('SOFT_DELETED');
    expect(row.deletedAt?.toISOString()).toBe(clock.now().toISOString());
    expect(row.deletedByActorId).toBe(staffId);
    const audits = await auditsOf(file.id);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actionCode: 'file:delete', resourceType: 'FILE_ASSET', actorType: 'INTERNAL_STAFF', outcome: 'SUCCESS', projectId: projectAId, amountBefore: null, amountAfter: null });
  });

  it('legalHold=true 阻断软删（409 FILE_RETENTION_LOCKED）；加锁/解锁 CAS 与审计正确，解锁后可软删', async () => {
    const file = await createFile();
    const locked = await service.setLegalHold(baseInput(file.id, { legalHold: true }));
    expect(locked).toEqual({ fileId: file.id, legalHold: true, version: 1 });
    const lockedRow = await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } });
    expect(lockedRow.legalHold).toBe(true);
    expect(lockedRow.legalHoldReason).toBe('测试-勿用-删除原因');
    await expectDomainError(service.softDeleteFile(baseInput(file.id, { expectedVersion: 1 })), 409, 'FILE_RETENTION_LOCKED');
    expect((await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } })).lifecycleStatus).toBe('ACTIVE');
    const unlocked = await service.setLegalHold(baseInput(file.id, { legalHold: false, expectedVersion: 1 }));
    expect(unlocked).toEqual({ fileId: file.id, legalHold: false, version: 2 });
    const unlockedRow = await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } });
    expect(unlockedRow.legalHoldReason).toBeNull();
    const audits = await auditsOf(file.id);
    expect(audits.map((audit) => audit.actionCode)).toEqual(['file:legal_hold', 'file:legal_hold']);
  });

  it('expectedVersion 过期或文件已非 ACTIVE 时 409 CONFLICT 且零写入', async () => {
    const file = await createFile();
    await expectDomainError(service.softDeleteFile(baseInput(file.id, { expectedVersion: 7 })), 409, 'CONFLICT');
    const before = await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } });
    expect(before.version).toBe(0);
    expect(before.lifecycleStatus).toBe('ACTIVE');
    expect(await auditsOf(file.id)).toHaveLength(0);
    const deleted = await service.softDeleteFile(baseInput(file.id));
    expect(deleted.version).toBe(1);
    await expectDomainError(service.softDeleteFile(baseInput(file.id, { expectedVersion: 1 })), 409, 'CONFLICT');
    expect(await auditsOf(file.id)).toHaveLength(1);
  });

  it('文件不存在或归属其他项目时统一 404 FILE_NOT_FOUND 且零写入', async () => {
    await expectDomainError(service.softDeleteFile(baseInput(randomUUID())), 404, 'FILE_NOT_FOUND');
    const otherProjectFile = await createFile({ projectId: projectBId });
    await expectDomainError(service.softDeleteFile(baseInput(otherProjectFile.id)), 404, 'FILE_NOT_FOUND');
    expect(await auditsOf(otherProjectFile.id)).toHaveLength(0);
    expect((await prisma.fileAsset.findUniqueOrThrow({ where: { id: otherProjectFile.id } })).lifecycleStatus).toBe('ACTIVE');
  });
});
