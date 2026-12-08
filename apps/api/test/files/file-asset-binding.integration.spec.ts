import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DomainHttpException } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { FileAssetBindingService, type BindFileInput } from '../../src/files/file-asset-binding.service';

const BASE_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const MIGRATOR_BASE_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_DB_URL;
const SCHEMA_NAME = `sgx_test_binding_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string) => { const u = new URL(rawUrl); u.searchParams.set('schema', SCHEMA_NAME); return u.toString(); };
const TEST_DB_URL = withSchema(BASE_DB_URL);
const MIGRATOR_DB_URL = withSchema(MIGRATOR_BASE_URL);

let prisma: PrismaService, migrator: PrismaService, service: FileAssetBindingService;
let projectAId: string, projectBId: string, roomAId: string, roomBId: string;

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
      roomId: roomAId,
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

function bindAndAssert(tx: Prisma.TransactionClient, input: BindFileInput): Promise<void> {
  return service.assertAndBindFile(tx, input);
}

function bind(fileId: string, overrides: Partial<BindFileInput> = {}): Promise<void> {
  return prisma.$transaction((tx) => bindAndAssert(tx, { fileId, projectId: projectAId, roomId: roomAId, expectedBizType: 'CONTRACT_SCAN', bizRefId: randomUUID(), ...overrides }));
}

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
  service = new FileAssetBindingService(prisma);
});

afterAll(async () => {
  if (prisma) await prisma.$disconnect();
  if (migrator) {
    await migrator.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA_NAME}" CASCADE`);
    await migrator.$disconnect();
  }
});

beforeEach(async () => {
  await prisma.fileAsset.deleteMany();
  projectAId = randomUUID();
  projectBId = randomUUID();
  roomAId = randomUUID();
  roomBId = randomUUID();
});

describe('FileAssetBindingService.assertAndBindFile 绑定与防盗绑（真 PG 集成，P-02 §6.4）', () => {
  it('CLEAN/ACTIVE 文件首次绑定写入 bizRefId 且 version+1；相同 bizRefId 重放幂等不再升版本', async () => {
    const file = await createFile();
    const bizRefId = randomUUID();
    await bind(file.id, { bizRefId });
    let row = await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } });
    expect(row.bizRefId).toBe(bizRefId);
    expect(row.version).toBe(1);
    await bind(file.id, { bizRefId });
    row = await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } });
    expect(row.bizRefId).toBe(bizRefId);
    expect(row.version).toBe(1);
    expect(await prisma.auditLog.count()).toBe(0);
  });

  it('同项目跨单据盗绑返回 409 CONFLICT 且数据库零变化', async () => {
    const file = await createFile();
    const firstBizRefId = randomUUID();
    await bind(file.id, { bizRefId: firstBizRefId });
    await expectDomainError(bind(file.id, { bizRefId: randomUUID() }), 409, 'CONFLICT');
    const row = await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } });
    expect(row.bizRefId).toBe(firstBizRefId);
    expect(row.version).toBe(1);
  });

  it('并发两事务绑定同一文件：advisory lock 串行化后一成功一 409，version 仅加一', async () => {
    const file = await createFile();
    const bizRefIds = [randomUUID(), randomUUID()];
    const results = await Promise.allSettled(bizRefIds.map((bizRefId) => bind(file.id, { bizRefId })));
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toBeInstanceOf(DomainHttpException);
    expect((rejected[0]?.reason as DomainHttpException).errorCode).toBe('CONFLICT');
    const row = await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } });
    expect(bizRefIds).toContain(row.bizRefId);
    expect(row.version).toBe(1);
  });

  it('PENDING_SCAN 返回 403 FILE_SCAN_PENDING，INFECTED 返回 403 FILE_INFECTED_QUARANTINED，均零写入', async () => {
    const pending = await createFile({ scanStatus: 'PENDING_SCAN' });
    await expectDomainError(bind(pending.id), 403, 'FILE_SCAN_PENDING');
    const infected = await createFile({ scanStatus: 'INFECTED' });
    await expectDomainError(bind(infected.id), 403, 'FILE_INFECTED_QUARANTINED');
    for (const file of [pending, infected]) {
      const row = await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } });
      expect(row.bizRefId).toBeNull();
      expect(row.version).toBe(0);
    }
  });

  it('业务类型不匹配返回 400 FILE_TYPE_NOT_ALLOWED；非 ACTIVE 生命周期返回 404 FILE_NOT_FOUND', async () => {
    const file = await createFile();
    await expectDomainError(bind(file.id, { expectedBizType: 'REPAIR_PHOTO' }), 400, 'FILE_TYPE_NOT_ALLOWED');
    const deleted = await createFile({ lifecycleStatus: 'SOFT_DELETED' });
    await expectDomainError(bind(deleted.id), 404, 'FILE_NOT_FOUND');
  });

  it('跨项目、未知文件与房间归属不一致统一 403 AUTH_FORBIDDEN（防存在性泄露）', async () => {
    const file = await createFile();
    await expectDomainError(bind(file.id, { projectId: projectBId }), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(bind(randomUUID()), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(bind(file.id, { roomId: roomBId }), 403, 'AUTH_FORBIDDEN');
    await bind(file.id, { roomId: roomAId });
    const row = await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } });
    expect(row.version).toBe(1);
  });

  it('未归属房间的文件允许在显式房间上下文中绑定', async () => {
    const file = await createFile({ roomId: null });
    await bind(file.id, { roomId: roomAId });
    const row = await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } });
    expect(row.bizRefId).not.toBeNull();
    expect(row.version).toBe(1);
  });
});
