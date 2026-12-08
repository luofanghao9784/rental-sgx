import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { isMaskedPlaceholder } from '@sgx/domain-rules/masked-placeholder';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuthModule } from '../../src/auth/auth.module';
import { encryptPii, hashPassword } from '../../src/auth/auth-crypto';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { HealthController } from '../../src/health.controller';

type StaffRole = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER';
type ReqMethod = 'GET' | 'POST' | 'PUT' | 'PATCH';
interface ApiResponse {
  success?: boolean;
  data?: Record<string, unknown> & { items?: Record<string, unknown>[] };
  error?: { code: string; message: string; details?: { field?: string; violations?: string[] }[] };
  meta?: { pagination?: { page: number; pageSize: number; total: number } };
}

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = `sgx_test_staff_admin_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const u = new URL(rawUrl);
  u.searchParams.set('schema', schema);
  return u.toString();
};
const TEST_DB_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
const MIGRATOR_DB_URL = withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME);
const clock = createFixedClock('2026-12-08');
const TEST_PASSWORD = 'SgxTestPass!2026';

@Module({ imports: [AuthModule.forRoot(clock)], controllers: [HealthController], providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }] })
class TestStaffAdminAppModule {}

let app: NestFastifyApplication, prisma: PrismaService, migratorPrisma: PrismaService;
let adminId: string, adminUsername: string, leasingUsername: string, projectId: string;
let phoneSeq = 0;

const idemKey = (scope: string) => `测试-勿用-idem-${scope}-${randomUUID()}`;
const nextUsername = () => `sgx_test_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const nextPhone = () => `138${String(++phoneSeq).padStart(8, '0')}`;

interface CreateStaffBody {
  username: string;
  name: string;
  phone: string;
  initialPassword: string;
  roleCodes: StaffRole[];
  dataScopeMode?: 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS';
  projectIds?: string[];
}

function createStaffBody(overrides: Partial<CreateStaffBody> = {}): CreateStaffBody {
  return { username: nextUsername(), name: '测试-勿用-员工', phone: nextPhone(), initialPassword: 'Sgx-Staff-Pass!2026', roleCodes: ['LEASING'], dataScopeMode: 'ASSIGNED_PROJECTS', projectIds: [projectId], ...overrides };
}

async function req(method: ReqMethod, url: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string> }) {
  const headers: Record<string, string> = { ...(opts?.headers ?? {}) };
  if (opts?.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts?.body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined });
  return { status: res.statusCode, body: res.json() as ApiResponse, raw: res.body };
}

async function createStaff(roleCodes: StaffRole[]) {
  const s = randomUUID().slice(0, 8);
  return prisma.staffAccount.create({
    data: {
      username: `测试-勿用-admin-${s}`,
      passwordHash: hashPassword(TEST_PASSWORD),
      nameCipher: encryptPii('测试-勿用-管理员'),
      nameBlindIndex: `bi-an-${s}`,
      phoneCipher: encryptPii(`139${s.slice(0, 8).replace(/\D/g, '0').padEnd(8, '0')}`),
      phoneBlindIndex: `bi-ap-${s}`,
      roleBindings: { create: roleCodes.map((roleCode) => ({ roleCode, createdBy: '测试-勿用-seed' })) },
    },
  });
}

async function login(username: string, password = TEST_PASSWORD) {
  const res = await req('POST', '/api/v1/auth/login', { body: { username, password } });
  expect(res.status).toBe(200);
  return res.body.data as unknown as { accessToken: string; refreshToken: string; sessionId: string; profile: { roles: string[]; displayName: string; permissions: string[] } };
}

beforeAll(async () => {
  migratorPrisma = new PrismaService({ datasources: { db: { url: BASE_MIGRATOR_DB_URL } } });
  await migratorPrisma.$connect();
  await migratorPrisma.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${SCHEMA_NAME}"`);
  await migratorPrisma.$executeRawUnsafe(`GRANT ALL ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: path.resolve(__dirname, '../..'), env: { ...process.env, DATABASE_URL: MIGRATOR_DB_URL }, stdio: 'pipe' });
  await migratorPrisma.$executeRawUnsafe(`GRANT USAGE ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  await migratorPrisma.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  process.env.DATABASE_URL = TEST_DB_URL;
  app = await NestFactory.create<NestFastifyApplication>(TestStaffAdminAppModule, new FastifyAdapter({ logger: false }), { logger: false });
  await app.init();
  prisma = app.get(PrismaService);
});
afterAll(async () => {
  if (app) await app.close();
  if (migratorPrisma) {
    await migratorPrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA_NAME}" CASCADE`);
    await migratorPrisma.$disconnect();
  }
});
beforeEach(async () => {
  clock.reset();
  await prisma.staffAccount.deleteMany({ where: { OR: [{ username: { startsWith: '测试-勿用-' } }, { username: { startsWith: 'sgx_test_' } }] } });
  await prisma.project.deleteMany({ where: { code: { startsWith: '测试-勿用-' } } });
  const s = randomUUID().slice(0, 8);
  projectId = (await prisma.project.create({ data: { code: `测试-勿用-WS-${s}`, name: '测试-勿用-项目', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } })).id;
  const admin = await createStaff(['REGIONAL_MANAGER']);
  adminId = admin.id;
  adminUsername = admin.username;
  leasingUsername = (await createStaff(['LEASING'])).username;
});

describe('员工建档/列表/管理员重置密码（真 PG 集成，P-01 §6.2 / AC-7）', () => {
  it('REGIONAL_MANAGER 建档：201 脱敏摘要、PII 加密落库、角色与项目范围、同事务 staff:create 审计', async () => {
    const adminToken = (await login(adminUsername)).accessToken;
    const body = createStaffBody();
    const key = idemKey('create');
    const res = await req('POST', '/api/v1/staff', { token: adminToken, headers: { 'idempotency-key': key }, body });
    expect(res.status).toBe(201);
    const data = res.body.data as unknown as { staffId: string; username: string; displayName: string; phone: string; accountStatus: string; roles: string[]; projectScope: { mode: string; projectIds: string[] }; version: number };
    expect(data).toMatchObject({ username: body.username, accountStatus: 'ACTIVE', roles: ['LEASING'], projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [projectId] }, version: 0 });
    expect(isMaskedPlaceholder(data.displayName)).toBe(true);
    expect(data.phone).not.toBe(body.phone);
    expect(JSON.stringify(data).includes('scrypt$')).toBe(false);
    expect(JSON.stringify(data).includes(body.phone)).toBe(false);
    expect(JSON.stringify(data).includes('gcm:')).toBe(false);

    const row = await prisma.staffAccount.findUniqueOrThrow({ where: { id: data.staffId } });
    expect(row.passwordHash.startsWith('scrypt$')).toBe(true);
    expect(row.passwordHash.includes(body.initialPassword)).toBe(false);
    expect(row.nameCipher.startsWith('gcm:')).toBe(true);
    expect(row.nameCipher.includes(body.name)).toBe(false);
    expect(row.phoneCipher.startsWith('gcm:')).toBe(true);
    expect(row.phoneCipher.includes(body.phone)).toBe(false);
    expect(row.nameBlindIndex).toHaveLength(64);
    expect(row.phoneBlindIndex).toHaveLength(64);
    expect(row.phoneBlindIndex).not.toBe(body.phone);
    expect(await prisma.staffRoleBinding.findMany({ where: { staffId: data.staffId }, select: { roleCode: true } })).toEqual([{ roleCode: 'LEASING' }]);
    expect(await prisma.staffProjectScope.findMany({ where: { staffId: data.staffId }, select: { projectId: true } })).toEqual([{ projectId }]);

    const audit = await prisma.auditLog.findFirst({ where: { actionCode: 'staff:create', resourceId: data.staffId } });
    expect(audit).toMatchObject({ resourceType: 'STAFF_ACCOUNT', projectId: null, outcome: 'SUCCESS', actorId: adminId, actorType: 'INTERNAL_STAFF', chainScopeKey: 'GLOBAL' });
    expect(audit?.idempotencyKey).toBe(key);
    expect(JSON.stringify(audit?.afterSnapshot).includes(body.phone)).toBe(false);
    expect(JSON.stringify(audit?.afterSnapshot).includes('scrypt$')).toBe(false);

    const newLogin = await req('POST', '/api/v1/auth/login', { body: { username: body.username, password: body.initialPassword } });
    expect(newLogin.status).toBe(200);
    const profile = (newLogin.body.data as unknown as { profile: { roles: string[]; displayName: string } }).profile;
    expect(profile.roles).toEqual(['LEASING']);
    expect(isMaskedPlaceholder(profile.displayName)).toBe(true);
  });

  it('同一幂等键重放建档返回首次结果且仅落一条记录与一条审计', async () => {
    const adminToken = (await login(adminUsername)).accessToken;
    const body = createStaffBody();
    const key = idemKey('replay');
    const first = await req('POST', '/api/v1/staff', { token: adminToken, headers: { 'idempotency-key': key }, body });
    expect(first.status).toBe(201);
    const replay = await req('POST', '/api/v1/staff', { token: adminToken, headers: { 'idempotency-key': key }, body: { ...body, roleCodes: ['FINANCE'], projectIds: [] } });
    expect(replay.status).toBe(201);
    const staffId = (first.body.data as unknown as { staffId: string }).staffId;
    expect((replay.body.data as unknown as { staffId: string }).staffId).toBe(staffId);
    expect(await prisma.staffAccount.count({ where: { username: body.username } })).toBe(1);
    expect(await prisma.staffRoleBinding.count({ where: { staffId } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { actionCode: 'staff:create', resourceId: staffId } })).toBe(1);
  });

  it('唯一冲突与校验错误：重复用户名/手机号 409，密码与入参 400，失败请求零写入', async () => {
    const adminToken = (await login(adminUsername)).accessToken;
    const first = createStaffBody();
    expect((await req('POST', '/api/v1/staff', { token: adminToken, headers: { 'idempotency-key': idemKey('first') }, body: first })).status).toBe(201);

    const dupUser = await req('POST', '/api/v1/staff', { token: adminToken, headers: { 'idempotency-key': idemKey('dup-user') }, body: createStaffBody({ username: first.username }) });
    expect(dupUser.status).toBe(409);
    expect(dupUser.body.error?.code).toBe('CONFLICT');
    const dupPhone = await req('POST', '/api/v1/staff', { token: adminToken, headers: { 'idempotency-key': idemKey('dup-phone') }, body: createStaffBody({ phone: first.phone }) });
    expect(dupPhone.status).toBe(409);
    expect(dupPhone.body.error?.code).toBe('CONFLICT');

    const weakBody = createStaffBody({ initialPassword: 'short' });
    const weak = await req('POST', '/api/v1/staff', { token: adminToken, headers: { 'idempotency-key': idemKey('weak') }, body: weakBody });
    expect(weak.status).toBe(400);
    expect(weak.body.error?.code).toBe('VALIDATION_ERROR');
    expect(weak.body.error?.details?.[0]).toMatchObject({ field: 'password' });

    const badPhoneBody = createStaffBody({ phone: '12345' });
    const badPhone = await req('POST', '/api/v1/staff', { token: adminToken, headers: { 'idempotency-key': idemKey('bad-phone') }, body: badPhoneBody });
    expect(badPhone.status).toBe(400);
    expect(badPhone.body.error?.code).toBe('VALIDATION_ERROR');

    const unknownProjectBody = createStaffBody({ projectIds: [randomUUID()] });
    const unknownProject = await req('POST', '/api/v1/staff', { token: adminToken, headers: { 'idempotency-key': idemKey('bad-project') }, body: unknownProjectBody });
    expect(unknownProject.status).toBe(400);
    expect(unknownProject.body.error?.code).toBe('VALIDATION_ERROR');

    const missingKey = await req('POST', '/api/v1/staff', { token: adminToken, body: createStaffBody() });
    expect(missingKey.status).toBe(400);
    expect(missingKey.body.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const shortKey = await req('POST', '/api/v1/staff', { token: adminToken, headers: { 'idempotency-key': '测试-勿用-短' }, body: createStaffBody() });
    expect(shortKey.status).toBe(400);
    expect(shortKey.body.error?.code).toBe('IDEMPOTENCY_KEY_TOO_SHORT');

    expect(await prisma.staffAccount.count({ where: { username: { in: [weakBody.username, badPhoneBody.username, unknownProjectBody.username] } } })).toBe(0);
  });

  it('GET /api/v1/staff：分页信封、createdAt 倒序、脱敏且不含密文/盲索引/密码哈希', async () => {
    const adminToken = (await login(adminUsername)).accessToken;
    const created = createStaffBody();
    expect((await req('POST', '/api/v1/staff', { token: adminToken, headers: { 'idempotency-key': idemKey('list-create') }, body: created })).status).toBe(201);

    const list = await req('GET', '/api/v1/staff?page=1&pageSize=2', { token: adminToken });
    expect(list.status).toBe(200);
    const items = (list.body.data as unknown as Record<string, unknown>[]) ?? (list.body.data?.items as Record<string, unknown>[]);
    expect(Array.isArray(items)).toBe(true);
    expect(items).toHaveLength(2);
    expect(list.body.meta?.pagination).toEqual({ page: 1, pageSize: 2, total: await prisma.staffAccount.count() });
    expect(items.some((item) => item.username === created.username)).toBe(true);
    for (const item of items) {
      expect(isMaskedPlaceholder(String(item.displayName))).toBe(true);
      expect(String(item.phone)).not.toBe(created.phone);
      expect(Object.keys(item).sort()).toEqual(['accountStatus', 'displayName', 'phone', 'projectScope', 'roles', 'staffId', 'username', 'version']);
    }
    expect(list.raw.includes('scrypt$')).toBe(false);
    expect(list.raw.includes('gcm:')).toBe(false);
    expect(list.raw.includes('BlindIndex')).toBe(false);
    expect(list.raw.includes('passwordHash')).toBe(false);

    const disabled = await req('GET', '/api/v1/staff?status=DISABLED', { token: adminToken });
    expect(disabled.status).toBe(200);
    expect(disabled.body.data).toEqual([]);
    const paged = await req('GET', '/api/v1/staff?page=0', { token: adminToken });
    expect(paged.status).toBe(400);
    expect(paged.body.error?.code).toBe('VALIDATION_ERROR');
  });

  it('LEASING/FINANCE/BUSINESS_MANAGER 调用建档/列表/重置/状态变更统一 403 且零写入', async () => {
    const deniedUsernames: Record<string, string> = {
      LEASING: leasingUsername,
      FINANCE: (await createStaff(['FINANCE'])).username,
      BUSINESS_MANAGER: (await createStaff(['BUSINESS_MANAGER'])).username,
    };
    const auditCountBefore = await prisma.auditLog.count();
    for (const [role, username] of Object.entries(deniedUsernames)) {
      const token = (await login(username)).accessToken;
      const create = await req('POST', '/api/v1/staff', { token, headers: { 'idempotency-key': idemKey(`403-create-${role}`) }, body: createStaffBody() });
      expect(create.status).toBe(403);
      expect(create.body.error?.code).toBe('AUTH_FORBIDDEN');
      expect((await req('GET', '/api/v1/staff', { token })).body.error?.code).toBe('AUTH_FORBIDDEN');
      expect((await req('POST', `/api/v1/staff/${adminId}/reset-password`, { token, headers: { 'idempotency-key': idemKey(`403-reset-${role}`) }, body: { newPassword: 'Sgx-New-Pass!2026', expectedVersion: 0 } })).body.error?.code).toBe('AUTH_FORBIDDEN');
      expect((await req('PATCH', `/api/v1/staff/${adminId}/status`, { token, headers: { 'idempotency-key': idemKey(`403-status-${role}`) }, body: { status: 'DISABLED', reason: '测试-勿用-越权', expectedVersion: 0 } })).body.error?.code).toBe('AUTH_FORBIDDEN');
    }
    expect(await prisma.staffAccount.count({ where: { username: { startsWith: 'sgx_test_' } } })).toBe(0);
    const admin = await prisma.staffAccount.findUniqueOrThrow({ where: { id: adminId } });
    expect(admin.version).toBe(0);
    expect(admin.status).toBe('ACTIVE');
    expect(await prisma.auditLog.count()).toBe(auditCountBefore);
    expect(await prisma.auditLog.count({ where: { actionCode: 'staff:create', resourceId: adminId } })).toBe(0);
  });

  it('重置密码：同事务 tokenVersion+1、撤销全部会话、旧令牌/旧密码失效、新密码可登录、写审计', async () => {
    const adminToken = (await login(adminUsername)).accessToken;
    const body = createStaffBody();
    const created = await req('POST', '/api/v1/staff', { token: adminToken, headers: { 'idempotency-key': idemKey('reset-create') }, body });
    const staffId = (created.body.data as unknown as { staffId: string }).staffId;
    const targetLogin = await login(body.username, body.initialPassword);
    const key = idemKey('reset');
    const reset = await req('POST', `/api/v1/staff/${staffId}/reset-password`, { token: adminToken, headers: { 'idempotency-key': key }, body: { newPassword: 'Sgx-New-Pass!2026', expectedVersion: 0 } });
    expect(reset.status).toBe(200);
    expect(reset.body.data).toMatchObject({ staffId, version: 1, revokedSessionCount: 1 });

    const me = await req('GET', '/api/v1/auth/me', { token: targetLogin.accessToken });
    expect(me.status).toBe(401);
    expect(me.body.error?.code).toBe('AUTH_SESSION_REVOKED');
    const refresh = await req('POST', '/api/v1/auth/refresh', { body: { refreshToken: targetLogin.refreshToken } });
    expect(refresh.status).toBe(401);
    expect(refresh.body.error?.code).toBe('AUTH_SESSION_REVOKED');
    const oldPassword = await req('POST', '/api/v1/auth/login', { body: { username: body.username, password: body.initialPassword } });
    expect(oldPassword.status).toBe(401);
    expect(oldPassword.body.error?.code).toBe('AUTH_INVALID_CREDENTIALS');
    expect((await req('POST', '/api/v1/auth/login', { body: { username: body.username, password: 'Sgx-New-Pass!2026' } })).status).toBe(200);

    const row = await prisma.staffAccount.findUniqueOrThrow({ where: { id: staffId } });
    expect(row.tokenVersion).toBe(1);
    expect(row.version).toBe(1);
    expect(row.passwordHash.startsWith('scrypt$')).toBe(true);
    const session = await prisma.staffSession.findFirst({ where: { staffId, status: 'REVOKED' } });
    expect(session?.revokeReason).toBe('PASSWORD_RESET');
    const audit = await prisma.auditLog.findFirst({ where: { actionCode: 'staff:password_reset', resourceId: staffId } });
    expect(audit).toMatchObject({ resourceType: 'STAFF_ACCOUNT', projectId: null, outcome: 'SUCCESS' });
    expect(audit?.idempotencyKey).toBe(key);
    expect(JSON.stringify(audit?.afterSnapshot).includes('Sgx-New-Pass!2026')).toBe(false);
    expect(JSON.stringify(audit?.afterSnapshot).includes('passwordHash')).toBe(false);
  });

  it('重置密码边界：未知员工 404、弱密码 400、版本冲突 409、幂等重放、离职终态 409', async () => {
    const adminToken = (await login(adminUsername)).accessToken;
    const created = await req('POST', '/api/v1/staff', { token: adminToken, headers: { 'idempotency-key': idemKey('boundary-create') }, body: createStaffBody() });
    const staffId = (created.body.data as unknown as { staffId: string }).staffId;
    const before = await prisma.staffAccount.findUniqueOrThrow({ where: { id: staffId } });

    const missing = await req('POST', `/api/v1/staff/${randomUUID()}/reset-password`, { token: adminToken, headers: { 'idempotency-key': idemKey('missing') }, body: { newPassword: 'Sgx-New-Pass!2026', expectedVersion: 0 } });
    expect(missing.status).toBe(404);
    expect(missing.body.error?.code).toBe('NOT_FOUND');
    const weak = await req('POST', `/api/v1/staff/${staffId}/reset-password`, { token: adminToken, headers: { 'idempotency-key': idemKey('weak-reset') }, body: { newPassword: 'short', expectedVersion: 0 } });
    expect(weak.status).toBe(400);
    expect(weak.body.error?.code).toBe('VALIDATION_ERROR');
    const stale = await req('POST', `/api/v1/staff/${staffId}/reset-password`, { token: adminToken, headers: { 'idempotency-key': idemKey('stale-reset') }, body: { newPassword: 'Sgx-New-Pass!2026', expectedVersion: 5 } });
    expect(stale.status).toBe(409);
    expect(stale.body.error?.code).toBe('CONFLICT');
    const unchanged = await prisma.staffAccount.findUniqueOrThrow({ where: { id: staffId } });
    expect(unchanged.passwordHash).toBe(before.passwordHash);
    expect(unchanged.version).toBe(0);
    expect(unchanged.tokenVersion).toBe(0);

    const key = idemKey('replay-reset');
    const firstReset = await req('POST', `/api/v1/staff/${staffId}/reset-password`, { token: adminToken, headers: { 'idempotency-key': key }, body: { newPassword: 'Sgx-New-Pass!2026', expectedVersion: 0 } });
    expect(firstReset.status).toBe(200);
    const replay = await req('POST', `/api/v1/staff/${staffId}/reset-password`, { token: adminToken, headers: { 'idempotency-key': key }, body: { newPassword: 'Sgx-Other-Pass!2026', expectedVersion: 0 } });
    expect(replay.status).toBe(200);
    expect(replay.body.data).toEqual(firstReset.body.data);
    const afterReplay = await prisma.staffAccount.findUniqueOrThrow({ where: { id: staffId } });
    expect(afterReplay.version).toBe(1);
    expect(afterReplay.tokenVersion).toBe(1);
    expect(await prisma.auditLog.count({ where: { actionCode: 'staff:password_reset', resourceId: staffId } })).toBe(1);

    await prisma.staffAccount.update({ where: { id: staffId }, data: { status: 'RESIGNED' } });
    const resigned = await req('POST', `/api/v1/staff/${staffId}/reset-password`, { token: adminToken, headers: { 'idempotency-key': idemKey('resigned-reset') }, body: { newPassword: 'Sgx-New-Pass!2026', expectedVersion: 1 } });
    expect(resigned.status).toBe(409);
    expect(resigned.body.error?.code).toBe('CONFLICT');
  });
});