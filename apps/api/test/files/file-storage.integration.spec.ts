import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { encryptPii, hashPassword } from '../../src/auth/auth-crypto';
import { AuthModule } from '../../src/auth/auth.module';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { ExternalAuthModule } from '../../src/external-auth/external-auth.module';
import { FILES_DEFAULT_POLICY_CONFIG } from '../../src/files/files.constants';
import { FilesModule } from '../../src/files/files.module';
import { DownloadUrlResponseSchema, FILE_BIZ_TYPES, FileAssetMetadataSchema } from '../../src/files/files.schemas';
import { InMemoryObjectStorage } from '../../src/files/object-storage.memory';
import { HealthController } from '../../src/health.controller';

const BASE_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const MIGRATOR_BASE_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_DB_URL;
const SCHEMA_NAME = `sgx_test_files_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string) => { const u = new URL(rawUrl); u.searchParams.set('schema', SCHEMA_NAME); return u.toString(); };
const TEST_DB_URL = withSchema(BASE_DB_URL);
const MIGRATOR_DB_URL = withSchema(MIGRATOR_BASE_URL);
const clock = createFixedClock('2026-12-08');
const storage = new InMemoryObjectStorage();
const TEST_POLICY = {
  ...FILES_DEFAULT_POLICY_CONFIG,
  rules: Object.fromEntries(FILE_BIZ_TYPES.map((bizType) => [bizType, { ...FILES_DEFAULT_POLICY_CONFIG.rules[bizType], maxSizeBytes: 64 }])),
} as typeof FILES_DEFAULT_POLICY_CONFIG;
const PDF_PREFIX = Buffer.from('%PDF-');
const VALID_CONTENT = Buffer.concat([PDF_PREFIX, Buffer.from('测试-勿用-文件')]);

@Module({
  imports: [AuthModule.forRoot(clock), ExternalAuthModule.forRoot({ clock }), FilesModule.forRoot({ clock, storagePort: storage, policyConfig: TEST_POLICY })],
  controllers: [HealthController],
  providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }],
})
class TestFilesAppModule {}

type StaffRole = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER';
type ProbeMethod = 'GET' | 'POST';
let app: NestFastifyApplication, prisma: PrismaService, migrator: PrismaService;
let projectAId: string, projectBId: string, leasingToken: string, financeToken: string, adminToken: string;

async function req(method: ProbeMethod, url: string, opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  return { status: res.statusCode, body: res.json() as { success?: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } } };
}
const uploadBody = (overrides: Record<string, unknown> = {}) => ({ fileName: '测试-勿用-合同扫描件.pdf', mimeType: 'application/pdf', bizType: 'CONTRACT_SCAN', contentBase64: VALID_CONTENT.toString('base64'), ...overrides });
const projectFilesUrl = (projectId: string) => `/api/v1/projects/${projectId}/files`;
const idemKey = (tag: string) => ({ 'Idempotency-Key': `idem-files-${tag}-${randomUUID()}` });
const createProject = (name: string) => prisma.project.create({ data: { code: `测试-勿用-${randomUUID().slice(0, 8)}`, name, contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } });
async function createStaffToken(roles: StaffRole[], projectIds: string[]): Promise<string> {
  const s = randomUUID().slice(0, 8);
  const staff = await prisma.staffAccount.create({ data: { username: `测试-勿用-files-${s}`, passwordHash: hashPassword('SgxTestPass!2026'), nameCipher: encryptPii('测试-勿用-员工'), nameBlindIndex: `bi-fn-${s}`, phoneCipher: encryptPii('13800138000'), phoneBlindIndex: `bi-fp-${s}`, roleBindings: { create: roles.map((roleCode) => ({ roleCode, createdBy: '测试-勿用-seed' })) }, projectScopes: { create: projectIds.map((projectId) => ({ projectId, createdBy: '测试-勿用-seed' })) } } });
  const login = await req('POST', '/api/v1/auth/login', { body: { username: staff.username, password: 'SgxTestPass!2026' } });
  expect(login.status).toBe(200);
  return (login.body.data as { accessToken: string }).accessToken;
}
async function createClientToken(): Promise<string> {
  const s = randomUUID().slice(0, 8), username = `测试-勿用-client-${s}`;
  const party = await prisma.entrustParty.create({ data: { oralName: `测试-勿用-委托方-${s}`, agreementPartyName: `测试-勿用-运营方-${s}` } });
  const created = await req('POST', '/api/v1/external-subjects', { token: adminToken, headers: { 'Idempotency-Key': `idem-client-${s}` }, body: { subjectType: 'CLIENT_READONLY', username, password: 'SgxTestPass!2026', displayName: '测试-勿用-委托方代表', phone: '13900000022', entrustPartyId: party.id, projectIds: [projectAId] } });
  expect(created.status).toBe(201);
  const login = await req('POST', '/api/v1/external/auth/login', { body: { credentialType: 'PASSWORD', identifier: username, secretOrCode: 'SgxTestPass!2026' } });
  expect(login.status).toBe(200);
  return (login.body.data as { accessToken: string }).accessToken;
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
  app = await NestFactory.create<NestFastifyApplication>(TestFilesAppModule, new FastifyAdapter({ logger: false, maxParamLength: 2048 }), { logger: false });
  await app.init();
  prisma = app.get(PrismaService);
});
afterAll(async () => {
  if (app) await app.close();
  if (migrator) { await migrator.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA_NAME}" CASCADE`); await migrator.$disconnect(); }
});
beforeEach(async () => {
  clock.reset();
  await migrator.$executeRawUnsafe(`TRUNCATE TABLE "${SCHEMA_NAME}"."audit_logs"`);
  await prisma.fileAsset.deleteMany();
  await prisma.externalSubjectAccount.deleteMany({ where: { username: { startsWith: '测试-勿用-' } } });
  await prisma.staffAccount.deleteMany({ where: { username: { startsWith: '测试-勿用-' } } });
  await prisma.entrustParty.deleteMany({ where: { oralName: { startsWith: '测试-勿用-' } } });
  await prisma.project.deleteMany({ where: { code: { startsWith: '测试-勿用-' } } });
  projectAId = (await createProject('测试-勿用-项目A')).id;
  projectBId = (await createProject('测试-勿用-项目B')).id;
  leasingToken = await createStaffToken(['LEASING'], [projectAId]);
  financeToken = await createStaffToken(['FINANCE'], [projectAId]);
  adminToken = await createStaffToken(['BUSINESS_MANAGER'], []);
});

describe('文件上传（真 PG 集成，P-02 AC-01/AC-06）', () => {
  it('上传成功写入 PENDING_SCAN 元数据与同事务 file:upload 审计，同键重放同 fileId 且不重复写，异内容 409', async () => {
    const body = uploadBody(), headers = idemKey('ok');
    const ok = await req('POST', projectFilesUrl(projectAId), { token: leasingToken, headers, body });
    expect(ok.status).toBe(201);
    const meta = FileAssetMetadataSchema.parse(ok.body.data);
    expect(meta).toMatchObject({ projectId: projectAId, roomId: null, bizType: 'CONTRACT_SCAN', sensitivity: 'GENERAL_ATTACHMENT', scanStatus: 'PENDING_SCAN', lifecycleStatus: 'ACTIVE', version: 0, sizeBytes: VALID_CONTENT.length });
    const row = await prisma.fileAsset.findUnique({ where: { id: meta.fileId } });
    expect(row).toMatchObject({ projectId: projectAId, uploadedByActorType: 'INTERNAL_STAFF', scanStatus: 'PENDING_SCAN', lifecycleStatus: 'ACTIVE' });
    const audits = await prisma.auditLog.findMany({ where: { resourceId: meta.fileId } });
    expect(audits.map((audit) => audit.actionCode)).toEqual(['file:upload']);
    expect(audits[0]?.projectId).toBe(projectAId);
    const replay = await req('POST', projectFilesUrl(projectAId), { token: leasingToken, headers, body });
    expect(replay.status).toBe(201);
    expect((replay.body.data as { fileId: string }).fileId).toBe(meta.fileId);
    expect(await prisma.fileAsset.count()).toBe(1);
    expect(await prisma.auditLog.count()).toBe(1);
    const conflictBody = uploadBody({ contentBase64: Buffer.concat([PDF_PREFIX, Buffer.from('测试-勿用-另一份')]).toString('base64') });
    const conflict = await req('POST', projectFilesUrl(projectAId), { token: leasingToken, headers, body: conflictBody });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error?.code).toBe('CONFLICT');
  });

  it('幂等键缺失/过短与空文件、伪造类型、超上限均返回确定 400 且零写入', async () => {
    const url = projectFilesUrl(projectAId);
    expect((await req('POST', url, { token: leasingToken, body: uploadBody() })).body.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await req('POST', url, { token: leasingToken, headers: { 'Idempotency-Key': 'too-short' }, body: uploadBody() })).body.error?.code).toBe('IDEMPOTENCY_KEY_TOO_SHORT');
    expect((await req('POST', url, { token: leasingToken, headers: idemKey('empty'), body: uploadBody({ contentBase64: '====' }) })).body.error?.code).toBe('FILE_REQUIRED');
    const fake = await req('POST', url, { token: leasingToken, headers: idemKey('fake'), body: uploadBody({ fileName: '测试-勿用-伪装.png', mimeType: undefined, contentBase64: Buffer.from('MZ测试-勿用').toString('base64') }) });
    expect(fake.body.error?.code).toBe('FILE_TYPE_NOT_ALLOWED');
    const big = await req('POST', url, { token: leasingToken, headers: idemKey('big'), body: uploadBody({ contentBase64: Buffer.concat([PDF_PREFIX, Buffer.alloc(100)]).toString('base64') }) });
    expect(big.body.error?.code).toBe('FILE_SIZE_EXCEEDED');
    expect(await prisma.fileAsset.count()).toBe(0);
    expect(await prisma.auditLog.count()).toBe(0);
  });

  it('共享路由鉴权：CLIENT_READONLY 与 FINANCE(PENDING) 403，跨项目 EXISTING/MISSING 同构 403，未认证 401，均零写入', async () => {
    const clientToken = await createClientToken();
    const client = await req('POST', projectFilesUrl(projectAId), { token: clientToken, headers: idemKey('client'), body: uploadBody() });
    expect(client.status).toBe(403);
    expect(client.body.error?.code).toBe('AUTH_FORBIDDEN');
    const finance = await req('POST', projectFilesUrl(projectAId), { token: financeToken, headers: idemKey('finance'), body: uploadBody() });
    expect(finance.status).toBe(403);
    expect(finance.body.error?.code).toBe('AUTH_FORBIDDEN');
    const crossExisting = await req('POST', projectFilesUrl(projectBId), { token: leasingToken, headers: idemKey('cross'), body: uploadBody() });
    const crossMissing = await req('POST', projectFilesUrl(randomUUID()), { token: leasingToken, headers: idemKey('missing'), body: uploadBody() });
    for (const res of [crossExisting, crossMissing]) {
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ success: false, error: { code: 'AUTH_FORBIDDEN' } });
      expect(res.body.data).toBeUndefined();
    }
    expect(crossMissing.body.error).toEqual(crossExisting.body.error);
    const unauthenticated = await req('POST', projectFilesUrl(projectAId), { headers: idemKey('anon'), body: uploadBody() });
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.body.error?.code).toBe('AUTH_UNAUTHORIZED');
    expect(await prisma.fileAsset.count()).toBe(0);
  });

  it('审计写入失败时上传事务回滚并返回 500 AUDIT_WRITE_FAILED，不返回元数据', async () => {
    await migrator.$executeRawUnsafe(`ALTER TABLE "${SCHEMA_NAME}"."audit_logs" RENAME TO "audit_logs_off"`);
    try {
      const res = await req('POST', projectFilesUrl(projectAId), { token: leasingToken, headers: idemKey('audit-fail'), body: uploadBody() });
      expect(res.status).toBe(500);
      expect(res.body.error?.code).toBe('AUDIT_WRITE_FAILED');
      expect(res.body.data).toBeUndefined();
      expect(await prisma.fileAsset.count()).toBe(0);
    } finally {
      await migrator.$executeRawUnsafe(`ALTER TABLE "${SCHEMA_NAME}"."audit_logs_off" RENAME TO "audit_logs"`);
    }
  });
});

describe('扫描回调与隔离（真 PG 集成，P-02 AC-02/AC-06）', () => {
  const scanUrl = (fileId: string) => `/api/v1/files/${fileId}/scan-result`;
  const scanBody = (status: 'CLEAN' | 'INFECTED', overrides: Record<string, unknown> = {}) => ({ status, engine: '测试-勿用-扫描引擎', ...overrides });
  const scanIdem = () => ({ 'Idempotency-Key': 'idem-scan-' + randomUUID() });
  async function uploadForScan(): Promise<string> {
    const res = await req('POST', projectFilesUrl(projectAId), { token: leasingToken, headers: idemKey('scan'), body: uploadBody() });
    expect(res.status).toBe(201);
    return (res.body.data as { fileId: string }).fileId;
  }
  const auditsOf = async (fileId: string) =>
    (await prisma.auditLog.findMany({ where: { resourceId: fileId }, orderBy: { seqNo: 'asc' } })).map((audit) => audit.actionCode);

  it('CLEAN 流转写 scannedAt/scanEngine 且同事务写 file:scan_result_update 审计', async () => {
    const fileId = await uploadForScan();
    const before = await prisma.fileAsset.findUniqueOrThrow({ where: { id: fileId } });
    const res = await req('POST', scanUrl(fileId), { token: leasingToken, body: scanBody('CLEAN'), headers: scanIdem() });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ fileId, scanStatus: 'CLEAN', version: before.version + 1 });
    const row = await prisma.fileAsset.findUniqueOrThrow({ where: { id: fileId } });
    expect(row.scanStatus).toBe('CLEAN');
    expect(row.scanEngine).toBe('测试-勿用-扫描引擎');
    expect(row.scannedAt?.toISOString()).toBe(clock.now().toISOString());
    expect(await auditsOf(fileId)).toEqual(['file:upload', 'file:scan_result_update']);
    expect(await prisma.fileAsset.count({ where: { scanStatus: 'PENDING_SCAN' } })).toBe(0);
  });

  it('INFECTED 同一次回调完成隔离：QUARANTINED、对象移入隔离前缀、写两条审计', async () => {
    const fileId = await uploadForScan();
    const before = await prisma.fileAsset.findUniqueOrThrow({ where: { id: fileId } });
    const res = await req('POST', scanUrl(fileId), { token: leasingToken, body: scanBody('INFECTED', { detailCode: 'TEST-EICAR' }), headers: scanIdem() });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ fileId, scanStatus: 'QUARANTINED', version: before.version + 2 });
    const row = await prisma.fileAsset.findUniqueOrThrow({ where: { id: fileId } });
    expect(row.scanStatus).toBe('QUARANTINED');
    expect(row.scanDetailCode).toBe('TEST-EICAR');
    expect(row.quarantineObjectKey).toBe(`quarantine/${before.objectKey}`);
    expect(storage.hasObject(before.objectKey)).toBe(false);
    expect(storage.hasObject(`quarantine/${before.objectKey}`)).toBe(true);
    expect(await auditsOf(fileId)).toEqual(['file:upload', 'file:scan_result_update', 'file:quarantine']);
  });

  it('已 CLEAN 或已 QUARANTINED 的非法流转返回 409 CONFLICT 且不追加审计', async () => {
    const cleanId = await uploadForScan();
    expect((await req('POST', scanUrl(cleanId), { token: leasingToken, body: scanBody('CLEAN'), headers: scanIdem() })).status).toBe(200);
    const cleanAudits = await auditsOf(cleanId);
    const againClean = await req('POST', scanUrl(cleanId), { token: leasingToken, body: scanBody('CLEAN'), headers: scanIdem() });
    expect(againClean.status).toBe(409);
    expect(againClean.body.error?.code).toBe('CONFLICT');
    expect(await auditsOf(cleanId)).toEqual(cleanAudits);

    const infectedId = await uploadForScan();
    expect((await req('POST', scanUrl(infectedId), { token: leasingToken, body: scanBody('INFECTED'), headers: scanIdem() })).status).toBe(200);
    const quarantinedAudits = await auditsOf(infectedId);
    const reverse = await req('POST', scanUrl(infectedId), { token: leasingToken, body: scanBody('CLEAN'), headers: scanIdem() });
    expect(reverse.status).toBe(409);
    expect(reverse.body.error?.code).toBe('CONFLICT');
    expect(await auditsOf(infectedId)).toEqual(quarantinedAudits);
  });

  it('未认证 401、未知 fileId 404 FILE_NOT_FOUND，均零写入', async () => {
    const fileId = await uploadForScan();
    const unauth = await req('POST', scanUrl(fileId), { body: scanBody('CLEAN') });
    expect(unauth.status).toBe(401);
    expect(unauth.body.error?.code).toBe('AUTH_UNAUTHORIZED');
    const unknown = await req('POST', scanUrl(randomUUID()), { token: leasingToken, body: scanBody('CLEAN'), headers: scanIdem() });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error?.code).toBe('FILE_NOT_FOUND');
    expect((await prisma.fileAsset.findUniqueOrThrow({ where: { id: fileId } })).scanStatus).toBe('PENDING_SCAN');
    expect(await prisma.auditLog.count({ where: { actionCode: { not: 'file:upload' } } })).toBe(0);
  });

  it('审计写入失败时扫描结果整体回滚，返回 500 AUDIT_WRITE_FAILED 且保持 PENDING_SCAN', async () => {
    const fileId = await uploadForScan();
    await migrator.$executeRawUnsafe(`ALTER TABLE "${SCHEMA_NAME}"."audit_logs" RENAME TO "audit_logs_off"`);
    try {
      const res = await req('POST', scanUrl(fileId), { token: leasingToken, body: scanBody('CLEAN'), headers: scanIdem() });
      expect(res.status).toBe(500);
      expect(res.body.error?.code).toBe('AUDIT_WRITE_FAILED');
      expect(res.body.data).toBeUndefined();
      expect((await prisma.fileAsset.findUniqueOrThrow({ where: { id: fileId } })).scanStatus).toBe('PENDING_SCAN');
    } finally {
      await migrator.$executeRawUnsafe(`ALTER TABLE "${SCHEMA_NAME}"."audit_logs_off" RENAME TO "audit_logs"`);
    }
  });
});

describe('文件详情与下载链接鉴权链（真 PG 集成，P-02 AC-03/AC-04/AC-06）', () => {
  const fileUrl = (projectId: string, fileId: string) => `/api/v1/projects/${projectId}/files/${fileId}`;
  const downloadUrlPath = (projectId: string, fileId: string) => `${fileUrl(projectId, fileId)}/download-url`;
  const scanPath = (fileId: string) => `/api/v1/files/${fileId}/scan-result`;
  async function uploadAs(token: string, projectId: string, overrides: Record<string, unknown> = {}): Promise<string> {
    const res = await req('POST', projectFilesUrl(projectId), { token, headers: idemKey('dl'), body: uploadBody(overrides) });
    expect(res.status).toBe(201);
    return (res.body.data as { fileId: string }).fileId;
  }
  async function uploadCleanFile(overrides: Record<string, unknown> = {}): Promise<string> {
    const fileId = await uploadAs(leasingToken, projectAId, overrides);
    const scan = await req('POST', scanPath(fileId), { token: leasingToken, headers: idemKey('dl-scan'), body: { status: 'CLEAN', engine: '测试-勿用-扫描引擎' } });
    expect(scan.status).toBe(200);
    return fileId;
  }
  const readAuditsOf = (fileId: string) =>
    prisma.auditLog.findMany({ where: { resourceId: fileId, actionCode: { in: ['file:download', 'document:view_original'] } } });

  it('CLEAN 普通附件签发 300 秒签名链接并同步写 file:download 读审计', async () => {
    const fileId = await uploadCleanFile();
    expect(await readAuditsOf(fileId)).toHaveLength(0);
    const res = await req('GET', downloadUrlPath(projectAId, fileId), { token: leasingToken });
    expect(res.status).toBe(200);
    const data = DownloadUrlResponseSchema.parse(res.body.data);
    expect(data).toMatchObject({ fileId, accessMode: 'SIGNED_URL', expiresAt: new Date(clock.now().getTime() + 300_000).toISOString() });
    expect(data.downloadUrl.startsWith('https://')).toBe(true);
    const audits = await readAuditsOf(fileId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actionCode: 'file:download', resourceType: 'FILE_ASSET', resourceId: fileId, projectId: projectAId, actorType: 'INTERNAL_STAFF', outcome: 'SUCCESS' });
  });

  it('元数据详情仅返回 12 个脱敏字段（无 objectKey/文件名）且不写读审计', async () => {
    const fileId = await uploadCleanFile();
    const res = await req('GET', fileUrl(projectAId, fileId), { token: leasingToken });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.data ?? {}).sort()).toEqual(['bizType', 'fileId', 'lifecycleStatus', 'mimeType', 'projectId', 'roomId', 'scanStatus', 'sensitivity', 'sha256', 'sizeBytes', 'uploadedAt', 'version']);
    expect(res.body.data).not.toHaveProperty('objectKey');
    expect(res.body.data).not.toHaveProperty('safeDisplayName');
    expect(res.body.data).not.toHaveProperty('originalFilenameCipher');
    expect(await readAuditsOf(fileId)).toHaveLength(0);
  });

  it('未授权项目 B 的 EXISTING/MISSING 同构 403；授权项目 A 内跨项目或已软删 fileId 统一 404 无侧信道', async () => {
    const leasingTokenB = await createStaffToken(['LEASING'], [projectBId]);
    const fileB = await uploadAs(leasingTokenB, projectBId);
    const existing = await req('GET', downloadUrlPath(projectBId, fileB), { token: leasingToken });
    const missing = await req('GET', downloadUrlPath(projectBId, randomUUID()), { token: leasingToken });
    expect(existing.status).toBe(403);
    expect(missing.status).toBe(403);
    expect(existing.body.error).toEqual(missing.body.error);
    expect(existing.body.data).toBeUndefined();
    expect(missing.body.data).toBeUndefined();
    expect(await readAuditsOf(fileB)).toHaveLength(0);

    const crossProject = await req('GET', downloadUrlPath(projectAId, fileB), { token: leasingToken });
    expect(crossProject.status).toBe(404);
    expect(crossProject.body.error?.code).toBe('FILE_NOT_FOUND');
    const missingInA = await req('GET', downloadUrlPath(projectAId, randomUUID()), { token: leasingToken });
    expect(missingInA.status).toBe(404);
    expect(missingInA.body.error?.code).toBe('FILE_NOT_FOUND');
    expect(await readAuditsOf(fileB)).toHaveLength(0);

    const softDeleted = await uploadCleanFile();
    await prisma.fileAsset.update({ where: { id: softDeleted }, data: { lifecycleStatus: 'SOFT_DELETED' } });
    const soft = await req('GET', downloadUrlPath(projectAId, softDeleted), { token: leasingToken });
    expect(soft.status).toBe(404);
    expect(soft.body.error?.code).toBe('FILE_NOT_FOUND');
  });

  it('PENDING_SCAN 禁止下载，INFECTED/QUARANTINED 返回 FILE_INFECTED_QUARANTINED 且零读审计', async () => {
    const pending = await uploadAs(leasingToken, projectAId);
    const pendingRes = await req('GET', downloadUrlPath(projectAId, pending), { token: leasingToken });
    expect(pendingRes.status).toBe(403);
    expect(pendingRes.body.error?.code).toBe('FILE_SCAN_PENDING');
    const infected = await uploadAs(leasingToken, projectAId);
    const scan = await req('POST', scanPath(infected), { token: leasingToken, headers: idemKey('dl-scan'), body: { status: 'INFECTED', engine: '测试-勿用-扫描引擎' } });
    expect(scan.status).toBe(200);
    const infectedRes = await req('GET', downloadUrlPath(projectAId, infected), { token: leasingToken });
    expect(infectedRes.status).toBe(403);
    expect(infectedRes.body.error?.code).toBe('FILE_INFECTED_QUARANTINED');
    expect(await readAuditsOf(pending)).toHaveLength(0);
    expect(await readAuditsOf(infected)).toHaveLength(0);
  });

  it('FINANCE/CLIENT_READONLY 越权 403、未认证 401，均不写读审计', async () => {
    const fileId = await uploadCleanFile();
    const finance = await req('GET', downloadUrlPath(projectAId, fileId), { token: financeToken });
    expect(finance.status).toBe(403);
    expect(finance.body.error?.code).toBe('AUTH_FORBIDDEN');
    const clientToken = await createClientToken();
    const client = await req('GET', downloadUrlPath(projectAId, fileId), { token: clientToken });
    expect(client.status).toBe(403);
    expect(client.body.error?.code).toBe('AUTH_FORBIDDEN');
    const anonymous = await req('GET', downloadUrlPath(projectAId, fileId));
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.error?.code).toBe('AUTH_UNAUTHORIZED');
    expect(await readAuditsOf(fileId)).toHaveLength(0);
  });

  it('证件原件禁止普通 file:download 通道，document:view_original 未签字前一律 403', async () => {
    const fileId = await uploadCleanFile({ bizType: 'TENANT_ID_ORIGINAL' });
    const download = await req('GET', downloadUrlPath(projectAId, fileId), { token: leasingToken });
    expect(download.status).toBe(403);
    expect(download.body.error?.code).toBe('AUTH_FORBIDDEN');
    const metadata = await req('GET', fileUrl(projectAId, fileId), { token: leasingToken });
    expect(metadata.status).toBe(403);
    expect(metadata.body.error?.code).toBe('AUTH_FORBIDDEN');
    expect(await readAuditsOf(fileId)).toHaveLength(0);
  });

  it('读审计写入失败时阻断下载链接签发并返回 500 AUDIT_WRITE_FAILED', async () => {
    const fileId = await uploadCleanFile();
    await migrator.$executeRawUnsafe(`ALTER TABLE "${SCHEMA_NAME}"."audit_logs" RENAME TO "audit_logs_off"`);
    try {
      const res = await req('GET', downloadUrlPath(projectAId, fileId), { token: leasingToken });
      expect(res.status).toBe(500);
      expect(res.body.error?.code).toBe('AUDIT_WRITE_FAILED');
      expect(res.body.data).toBeUndefined();
    } finally {
      await migrator.$executeRawUnsafe(`ALTER TABLE "${SCHEMA_NAME}"."audit_logs_off" RENAME TO "audit_logs"`);
    }
  });
});

describe('受控流下载令牌与 /stream 端点（真 PG 集成，P-02 AC-03/AC-06）', () => {
  const streamIdem = () => ({ 'Idempotency-Key': `idem-stream-${randomUUID()}` });
  const streamModePath = (fileId: string) => `/api/v1/projects/${projectAId}/files/${fileId}/download-url?mode=CONTROLLED_STREAM`;
  async function uploadStreamFile(): Promise<string> {
    const res = await req('POST', projectFilesUrl(projectAId), { token: leasingToken, headers: streamIdem(), body: uploadBody() });
    expect(res.status).toBe(201);
    const fileId = (res.body.data as { fileId: string }).fileId;
    const scan = await req('POST', `/api/v1/files/${fileId}/scan-result`, { token: leasingToken, headers: streamIdem(), body: { status: 'CLEAN', engine: '测试-勿用-扫描引擎' } });
    expect(scan.status).toBe(200);
    return fileId;
  }
  async function rawGet(url: string) {
    const res = await app.getHttpAdapter().getInstance().inject({ method: 'GET', url });
    return { status: res.statusCode, headers: res.headers, body: Buffer.from(res.rawPayload ?? res.payload ?? '') };
  }
  const streamAuditsOf = (fileId: string) => prisma.auditLog.findMany({ where: { resourceId: fileId, actionCode: 'file:download' } });

  it('stream 模式签发 CONTROLLED_STREAM 令牌，/stream 无需登录交付对象流并写读审计', async () => {
    const fileId = await uploadStreamFile();
    const issued = await req('GET', streamModePath(fileId), { token: leasingToken });
    expect(issued.status).toBe(200);
    const issuedData = issued.body.data as { downloadUrl: string; expiresAt: string; accessMode: string };
    expect(issuedData.accessMode).toBe('CONTROLLED_STREAM');
    expect(issuedData.downloadUrl.startsWith('/api/v1/files/stream/')).toBe(true);
    expect(issuedData.expiresAt).toBe(new Date(clock.now().getTime() + 300_000).toISOString());
    expect(await streamAuditsOf(fileId)).toHaveLength(0);

    const delivered = await rawGet(issuedData.downloadUrl);
    expect(delivered.status).toBe(200);
    expect(delivered.headers['cache-control']).toBe('no-store');
    expect(String(delivered.headers['content-disposition'])).toContain('attachment;');
    expect(delivered.body.equals(VALID_CONTENT)).toBe(true);
    expect(await streamAuditsOf(fileId)).toHaveLength(1);
  });

  it('篡改或格式非法的令牌一律 403 AUTH_FORBIDDEN（禁 404，零审计）', async () => {
    const fileId = await uploadStreamFile();
    const issued = await req('GET', streamModePath(fileId), { token: leasingToken });
    const token = (issued.body.data as { downloadUrl: string }).downloadUrl.split('/').pop() ?? '';
    const tampered = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
    for (const badToken of [tampered, 'not-a-token']) {
      const res = await rawGet(`/api/v1/files/stream/${badToken}`);
      expect(res.status).toBe(403);
      expect(JSON.parse(res.body.toString()).error?.code).toBe('AUTH_FORBIDDEN');
    }
    expect(await streamAuditsOf(fileId)).toHaveLength(0);
  });

  it('令牌过期后 /stream 返回 403 FILE_URL_EXPIRED 且不写读审计', async () => {
    const fileId = await uploadStreamFile();
    const issued = await req('GET', streamModePath(fileId), { token: leasingToken });
    const streamPath = (issued.body.data as { downloadUrl: string }).downloadUrl;
    clock.advanceMs(300_000);
    const expired = await rawGet(streamPath);
    expect(expired.status).toBe(403);
    expect(JSON.parse(expired.body.toString()).error?.code).toBe('FILE_URL_EXPIRED');
    expect(await streamAuditsOf(fileId)).toHaveLength(0);
  });

  it('签发后文件转非 ACTIVE 或非 CLEAN 时 /stream 实时拒绝且禁 404', async () => {
    const pendingFileId = await uploadStreamFile();
    const pendingUrl = (await req('GET', streamModePath(pendingFileId), { token: leasingToken })).body.data as { downloadUrl: string };
    await prisma.fileAsset.update({ where: { id: pendingFileId }, data: { scanStatus: 'PENDING_SCAN' } });
    const pending = await rawGet(pendingUrl.downloadUrl);
    expect(pending.status).toBe(403);
    expect(JSON.parse(pending.body.toString()).error?.code).toBe('FILE_SCAN_PENDING');

    const deletedFileId = await uploadStreamFile();
    const deletedUrl = (await req('GET', streamModePath(deletedFileId), { token: leasingToken })).body.data as { downloadUrl: string };
    await prisma.fileAsset.update({ where: { id: deletedFileId }, data: { lifecycleStatus: 'SOFT_DELETED' } });
    const deleted = await rawGet(deletedUrl.downloadUrl);
    expect(deleted.status).toBe(403);
    expect(JSON.parse(deleted.body.toString()).error?.code).toBe('AUTH_FORBIDDEN');
    expect(await streamAuditsOf(deletedFileId)).toHaveLength(0);
  });

  it('读审计写入失败时 /stream 阻断返回 500 AUDIT_WRITE_FAILED', async () => {
    const fileId = await uploadStreamFile();
    const url = (await req('GET', streamModePath(fileId), { token: leasingToken })).body.data as { downloadUrl: string };
    await migrator.$executeRawUnsafe(`ALTER TABLE "${SCHEMA_NAME}"."audit_logs" RENAME TO "audit_logs_off"`);
    try {
      const res = await rawGet(url.downloadUrl);
      expect(res.status).toBe(500);
      expect(JSON.parse(res.body.toString()).error?.code).toBe('AUDIT_WRITE_FAILED');
    } finally {
      await migrator.$executeRawUnsafe(`ALTER TABLE "${SCHEMA_NAME}"."audit_logs_off" RENAME TO "audit_logs"`);
    }
  });
});
