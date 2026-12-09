import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuthModule } from '../../src/auth/auth.module';
import { encryptPii, hashPassword } from '../../src/auth/auth-crypto';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { HealthController } from '../../src/health.controller';
import { ChangePasswordResponseDataSchema, LoginResponseWithMustChangePasswordDataSchema as LoginResponseDataSchema } from './auth-contract.spec';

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
const SCHEMA_NAME = `sgx_test_password_change_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const u = new URL(rawUrl);
  u.searchParams.set('schema', schema);
  return u.toString();
};
const TEST_DB_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
const MIGRATOR_DB_URL = withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME);
const clock = createFixedClock('2026-12-08');

const ADMIN_PASSWORD = 'SgxTestPass!2026';
const INITIAL_PASSWORD = 'Sgx-Staff-Pass!2026';
const NEW_PASSWORD = 'Sgx-New-Pass!2026';
const RESET_PASSWORD = 'Sgx-Reset-Pass!2026';
const SECOND_NEW_PASSWORD = 'Sgx-Second-Pass!2026';

@Module({ imports: [AuthModule.forRoot(clock)], controllers: [HealthController], providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }] })
class TestPasswordChangeAppModule {}

let app: NestFastifyApplication, prisma: PrismaService, migratorPrisma: PrismaService;
let adminUsername: string, projectId: string;
let phoneSeq = 0;

const idemKey = (scope: string) => `测试-勿用-idem-${scope}-${randomUUID()}`;
const nextUsername = () => `sgx_test_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const nextPhone = () => `137${String(++phoneSeq).padStart(8, '0')}`;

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
  return { username: nextUsername(), name: '测试-勿用-员工', phone: nextPhone(), initialPassword: INITIAL_PASSWORD, roleCodes: ['LEASING'], dataScopeMode: 'ASSIGNED_PROJECTS', projectIds: [projectId], ...overrides };
}

async function req(method: ReqMethod, url: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string> }) {
  const headers: Record<string, string> = { ...(opts?.headers ?? {}) };
  if (opts?.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts?.body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined });
  return { status: res.statusCode, body: res.json() as ApiResponse, raw: res.body };
}

async function createStaffViaApi(adminToken: string, overrides: Partial<CreateStaffBody> = {}) {
  const body = createStaffBody(overrides);
  const res = await req('POST', '/api/v1/staff', { token: adminToken, headers: { 'idempotency-key': idemKey('create') }, body });
  expect(res.status).toBe(201);
  return { body, data: res.body.data as unknown as { staffId: string; username: string } };
}

async function loginRaw(username: string, password: string) {
  return req('POST', '/api/v1/auth/login', { body: { username, password } });
}

async function loginParsed(username: string, password: string) {
  const res = await loginRaw(username, password);
  expect(res.status).toBe(200);
  return LoginResponseDataSchema.parse(res.body.data);
}

async function createDirectStaff(roleCodes: StaffRole[]) {
  const s = randomUUID().slice(0, 8);
  return prisma.staffAccount.create({
    data: {
      username: `测试-勿用-admin-${s}`,
      passwordHash: hashPassword(ADMIN_PASSWORD),
      nameCipher: encryptPii('测试-勿用-管理员'),
      nameBlindIndex: `bi-pc-an-${s}`,
      phoneCipher: encryptPii(`139${s.slice(0, 8).replace(/\D/g, '0').padEnd(8, '0')}`),
      phoneBlindIndex: `bi-pc-ap-${s}`,
      roleBindings: { create: roleCodes.map((roleCode) => ({ roleCode, createdBy: '测试-勿用-seed' })) },
    },
  });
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
  app = await NestFactory.create<NestFastifyApplication>(TestPasswordChangeAppModule, new FastifyAdapter({ logger: false }), { logger: false });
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
  projectId = (await prisma.project.create({ data: { code: `测试-勿用-PC-${s}`, name: '测试-勿用-项目', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } })).id;
  adminUsername = (await createDirectStaff(['REGIONAL_MANAGER'])).username;
});

describe('首次登录强制改密与自助改密（真 PG 集成，P-01 §4/§6.2/AC-8）', () => {
  it('建档后强制改密：仅 me/logout 可用、/staff 403；改密成功后旧令牌零宽限失效、新令牌放行且审计落库', async () => {
    const adminToken = (await loginParsed(adminUsername, ADMIN_PASSWORD)).accessToken;
    const created = await createStaffViaApi(adminToken, { roleCodes: ['REGIONAL_MANAGER'] });

    const initial = await loginParsed(created.body.username, INITIAL_PASSWORD);
    expect(initial.mustChangePassword).toBe(true);
    expect(initial.profile.mustChangePassword).toBe(true);

    const me = await req('GET', '/api/v1/auth/me', { token: initial.accessToken });
    expect(me.status).toBe(200);
    expect(me.body.data).toMatchObject({ memberId: created.data.staffId, mustChangePassword: true });
    expect((me.body.data as unknown as { mustChangePassword: boolean }).mustChangePassword).toBe(true);

    const blocked = await req('GET', '/api/v1/staff', { token: initial.accessToken });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error?.code).toBe('AUTH_PASSWORD_CHANGE_REQUIRED');
    expect(blocked.body.data).toBeUndefined();

    // 强制改密期间 logout 仍可用（@AllowRevokedSession 豁免逻辑不得被新拦截吞掉）
    const second = await loginParsed(created.body.username, INITIAL_PASSWORD);
    const logout = await req('POST', '/api/v1/auth/logout', { token: second.accessToken, body: { refreshToken: second.refreshToken } });
    expect(logout.status).toBe(200);
    expect(logout.body.data).toEqual({ revoked: true, sessionId: second.sessionId });

    const wrongCurrent = await req('POST', '/api/v1/auth/change-password', { token: initial.accessToken, body: { currentPassword: 'Sgx-Wrong-Pass!2026', newPassword: NEW_PASSWORD } });
    expect(wrongCurrent.status).toBe(400);
    expect(wrongCurrent.body.error?.code).toBe('AUTH_CURRENT_PASSWORD_INVALID');
    expect(wrongCurrent.body.error?.message).toBe('当前密码不正确');
    const sameAsCurrent = await req('POST', '/api/v1/auth/change-password', { token: initial.accessToken, body: { currentPassword: INITIAL_PASSWORD, newPassword: INITIAL_PASSWORD } });
    expect(sameAsCurrent.status).toBe(400);
    expect(sameAsCurrent.body.error?.code).toBe('VALIDATION_ERROR');
    const weak = await req('POST', '/api/v1/auth/change-password', { token: initial.accessToken, body: { currentPassword: INITIAL_PASSWORD, newPassword: 'short' } });
    expect(weak.status).toBe(400);
    expect(weak.body.error?.code).toBe('VALIDATION_ERROR');

    const changed = await req('POST', '/api/v1/auth/change-password', { token: initial.accessToken, body: { currentPassword: INITIAL_PASSWORD, newPassword: NEW_PASSWORD } });
    expect(changed.status).toBe(200);
    const changedData = ChangePasswordResponseDataSchema.parse(changed.body.data);
    expect(changedData.mustChangePassword).toBe(false);
    expect(changedData.profile.mustChangePassword).toBe(false);
    expect(changedData.profile.memberId).toBe(created.data.staffId);
    expect(changedData.sessionId).not.toBe(initial.sessionId);

    const oldAccess = await req('GET', '/api/v1/auth/me', { token: initial.accessToken });
    expect(oldAccess.status).toBe(401);
    expect(oldAccess.body.error?.code).toBe('AUTH_SESSION_REVOKED');
    const oldRefresh = await req('POST', '/api/v1/auth/refresh', { body: { refreshToken: initial.refreshToken } });
    expect(oldRefresh.status).toBe(401);
    expect(oldRefresh.body.error?.code).toBe('AUTH_SESSION_REVOKED');

    const newMe = await req('GET', '/api/v1/auth/me', { token: changedData.accessToken });
    expect(newMe.status).toBe(200);
    expect(newMe.body.data).toMatchObject({ memberId: created.data.staffId, mustChangePassword: false });
    expect((newMe.body.data as unknown as { mustChangePassword: boolean }).mustChangePassword).toBe(false);
    const afterChangeList = await req('GET', '/api/v1/staff', { token: changedData.accessToken });
    expect(afterChangeList.status).toBe(200);

    const row = await prisma.staffAccount.findUniqueOrThrow({ where: { id: created.data.staffId } });
    expect(row.mustChangePassword).toBe(false);
    expect(row.tokenVersion).toBe(1);
    expect(row.version).toBe(1);
    expect(row.passwordHash.startsWith('scrypt$')).toBe(true);
    expect(row.passwordHash.includes(NEW_PASSWORD)).toBe(false);
    const oldSession = await prisma.staffSession.findUniqueOrThrow({ where: { id: initial.sessionId } });
    expect(oldSession.status).toBe('REVOKED');
    expect(oldSession.revokeReason).toBe('PASSWORD_CHANGED');
    const newSession = await prisma.staffSession.findUniqueOrThrow({ where: { id: changedData.sessionId } });
    expect(newSession.status).toBe('ACTIVE');

    const oldPasswordLogin = await loginRaw(created.body.username, INITIAL_PASSWORD);
    expect(oldPasswordLogin.status).toBe(401);
    expect(oldPasswordLogin.body.error?.code).toBe('AUTH_INVALID_CREDENTIALS');
    const newPasswordLogin = await loginParsed(created.body.username, NEW_PASSWORD);
    expect(newPasswordLogin.mustChangePassword).toBe(false);

    const audit = await prisma.auditLog.findFirst({ where: { actionCode: 'auth:password_change', resourceId: created.data.staffId } });
    expect(audit).toMatchObject({ resourceType: 'STAFF_ACCOUNT', projectId: null, outcome: 'SUCCESS', actorType: 'INTERNAL_STAFF', actorId: created.data.staffId });
    expect(audit?.beforeSnapshot).toMatchObject({ version: 0, tokenVersion: 0, mustChangePending: true });
    expect(audit?.afterSnapshot).toMatchObject({ version: 1, tokenVersion: 1, mustChangePending: false, revokedSessionCount: 1 });
    // 审计脱敏按 `password` 后缀剥离凭据类键，快照不得出现该字段名本身。
    expect(audit?.beforeSnapshot).not.toHaveProperty('mustChangePassword');
    expect(audit?.afterSnapshot).not.toHaveProperty('mustChangePassword');
    // audit_logs.seq_no/chain_seq 为 BigInt，序列化时转字符串，仅用于断言不含敏感明文。
    const auditRaw = JSON.stringify(audit, (_key, value) => (typeof value === 'bigint' ? value.toString() : value));
    expect(auditRaw.includes(INITIAL_PASSWORD)).toBe(false);
    expect(auditRaw.includes(NEW_PASSWORD)).toBe(false);
    expect(auditRaw.includes('passwordHash')).toBe(false);
    expect(auditRaw.includes('scrypt$')).toBe(false);
    expect(await prisma.auditLog.count({ where: { actionCode: 'auth:password_change', resourceId: created.data.staffId } })).toBe(1);
  });

  it('当前密码错误：400 AUTH_CURRENT_PASSWORD_INVALID 且零写入、不落改密审计', async () => {
    const adminToken = (await loginParsed(adminUsername, ADMIN_PASSWORD)).accessToken;
    const created = await createStaffViaApi(adminToken);
    const initial = await loginParsed(created.body.username, INITIAL_PASSWORD);
    const before = await prisma.staffAccount.findUniqueOrThrow({ where: { id: created.data.staffId } });

    const res = await req('POST', '/api/v1/auth/change-password', { token: initial.accessToken, body: { currentPassword: 'Sgx-Wrong-Pass!2026', newPassword: NEW_PASSWORD } });
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe('AUTH_CURRENT_PASSWORD_INVALID');
    expect(res.raw.includes('Sgx-Wrong-Pass!2026')).toBe(false);

    const after = await prisma.staffAccount.findUniqueOrThrow({ where: { id: created.data.staffId } });
    expect(after.passwordHash).toBe(before.passwordHash);
    expect(after.mustChangePassword).toBe(true);
    expect(after.version).toBe(0);
    expect(after.tokenVersion).toBe(0);
    expect(await prisma.auditLog.count({ where: { actionCode: 'auth:password_change', resourceId: created.data.staffId } })).toBe(0);
  });

  it('管理员重置密码后再次强制改密：旧改密令牌被撤销，重置密码登录仍须先改密', async () => {
    const adminToken = (await loginParsed(adminUsername, ADMIN_PASSWORD)).accessToken;
    const created = await createStaffViaApi(adminToken);
    const initial = await loginParsed(created.body.username, INITIAL_PASSWORD);
    const firstChange = await req('POST', '/api/v1/auth/change-password', { token: initial.accessToken, body: { currentPassword: INITIAL_PASSWORD, newPassword: NEW_PASSWORD } });
    expect(firstChange.status).toBe(200);
    const firstChanged = ChangePasswordResponseDataSchema.parse(firstChange.body.data);

    const reset = await req('POST', `/api/v1/staff/${created.data.staffId}/reset-password`, { token: adminToken, headers: { 'idempotency-key': idemKey('reset') }, body: { newPassword: RESET_PASSWORD, expectedVersion: 1 } });
    expect(reset.status).toBe(200);
    expect(reset.body.data).toMatchObject({ staffId: created.data.staffId, version: 2, revokedSessionCount: 1 });

    const revokedAfterReset = await req('GET', '/api/v1/auth/me', { token: firstChanged.accessToken });
    expect(revokedAfterReset.status).toBe(401);
    expect(revokedAfterReset.body.error?.code).toBe('AUTH_SESSION_REVOKED');
    // 已撤销会话不能借改密接口绕过撤销校验
    const changeWithRevokedSession = await req('POST', '/api/v1/auth/change-password', { token: firstChanged.accessToken, body: { currentPassword: NEW_PASSWORD, newPassword: SECOND_NEW_PASSWORD } });
    expect(changeWithRevokedSession.status).toBe(401);
    expect(changeWithRevokedSession.body.error?.code).toBe('AUTH_SESSION_REVOKED');

    const relogin = await loginParsed(created.body.username, RESET_PASSWORD);
    expect(relogin.mustChangePassword).toBe(true);
    expect(relogin.profile.mustChangePassword).toBe(true);
    expect((await req('GET', '/api/v1/auth/me', { token: relogin.accessToken })).body.data).toMatchObject({ mustChangePassword: true });
    const blocked = await req('GET', '/api/v1/staff', { token: relogin.accessToken });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error?.code).toBe('AUTH_PASSWORD_CHANGE_REQUIRED');

    const secondChange = await req('POST', '/api/v1/auth/change-password', { token: relogin.accessToken, body: { currentPassword: RESET_PASSWORD, newPassword: SECOND_NEW_PASSWORD } });
    expect(secondChange.status).toBe(200);
    expect(ChangePasswordResponseDataSchema.parse(secondChange.body.data).mustChangePassword).toBe(false);
    expect((await prisma.staffAccount.findUniqueOrThrow({ where: { id: created.data.staffId } })).mustChangePassword).toBe(false);
  });

  it('强制改密拦截优先于 RBAC 越权判定：无 staff:manage 的强制改密账号返回 403 AUTH_PASSWORD_CHANGE_REQUIRED', async () => {
    const adminToken = (await loginParsed(adminUsername, ADMIN_PASSWORD)).accessToken;
    const created = await createStaffViaApi(adminToken, { roleCodes: ['LEASING'] });
    const initial = await loginParsed(created.body.username, INITIAL_PASSWORD);
    expect(initial.mustChangePassword).toBe(true);

    const blocked = await req('GET', '/api/v1/staff', { token: initial.accessToken });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error?.code).toBe('AUTH_PASSWORD_CHANGE_REQUIRED');

    // 改密完成后同一账号恢复常规定价：LEASING 无 staff:manage → 403 AUTH_FORBIDDEN
    const changed = await req('POST', '/api/v1/auth/change-password', { token: initial.accessToken, body: { currentPassword: INITIAL_PASSWORD, newPassword: NEW_PASSWORD } });
    expect(changed.status).toBe(200);
    const changedData = ChangePasswordResponseDataSchema.parse(changed.body.data);
    const forbidden = await req('GET', '/api/v1/staff', { token: changedData.accessToken });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error?.code).toBe('AUTH_FORBIDDEN');
  });

  it('未认证调用改密接口返回 401 AUTH_UNAUTHORIZED，不泄露任何账号信息', async () => {
    const res = await req('POST', '/api/v1/auth/change-password', { body: { currentPassword: INITIAL_PASSWORD, newPassword: NEW_PASSWORD } });
    expect(res.status).toBe(401);
    expect(res.body.error?.code).toBe('AUTH_UNAUTHORIZED');
    expect(res.body.data).toBeUndefined();
  });
});