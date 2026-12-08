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
import { encryptPii, hashPassword } from '../../src/auth/auth-crypto';
import { AuthModule } from '../../src/auth/auth.module';
import { AuthService } from '../../src/auth/auth.service';
import { DomainHttpException, GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { HealthController } from '../../src/health.controller';

type StaffRole = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER';
type ReqMethod = 'GET' | 'POST' | 'PUT';

const LEASING_ALLOWED_OPERATIONS = ['room:read', 'room:write', 'tenant:write', 'tenant:initial_review', 'contract:write', 'billing:generate', 'checkout:inspect', 'checkout:approve:node1', 'repair:handle'];
const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = `sgx_test_staff_access_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const u = new URL(rawUrl);
  u.searchParams.set('schema', schema);
  return u.toString();
};
const TEST_DB_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
const MIGRATOR_DB_URL = withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME);
const clock = createFixedClock('2026-12-08');

@Module({ imports: [AuthModule.forRoot(clock)], controllers: [HealthController], providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }] })
class TestStaffAccessAppModule {}

let app: NestFastifyApplication, prisma: PrismaService, migratorPrisma: PrismaService, service: AuthService;
let operatorId: string, operatorUsername: string, targetStaffId: string, targetUsername: string, projectAId: string, projectBId: string;

const idemKey = (scope: string) => `测试-勿用-idem-${scope}-${randomUUID()}`;

async function req(method: ReqMethod, url: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string> }) {
  const headers: Record<string, string> = { ...(opts?.headers ?? {}) };
  if (opts?.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts?.body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined });
  return { status: res.statusCode, body: res.json() as { success?: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } } };
}

async function expectDomainError(promise: Promise<unknown>, status: number, errorCode: string) {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(DomainHttpException);
  expect((error as DomainHttpException).getStatus()).toBe(status);
  expect((error as DomainHttpException).errorCode).toBe(errorCode);
}

async function createStaff(roleCodes: StaffRole[]) {
  const s = randomUUID().slice(0, 8);
  return prisma.staffAccount.create({
    data: {
      username: `测试-勿用-access-${s}`,
      passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-员工'),
      nameBlindIndex: `bi-an-${s}`,
      phoneCipher: encryptPii('13800138000'),
      phoneBlindIndex: `bi-ap-${s}`,
      roleBindings: { create: roleCodes.map((roleCode) => ({ roleCode, createdBy: '测试-勿用-seed' })) },
    },
  });
}

async function login(username: string) {
  const res = await req('POST', '/api/v1/auth/login', { body: { username, password: 'SgxTestPass!2026' } });
  expect(res.status).toBe(200);
  return res.body.data as { accessToken: string; profile: { roles: string[]; permissions: string[] } };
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
  app = await NestFactory.create<NestFastifyApplication>(TestStaffAccessAppModule, new FastifyAdapter({ logger: false }), { logger: false });
  await app.init();
  prisma = app.get(PrismaService);
  service = app.get(AuthService);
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
  await prisma.staffAccount.deleteMany({ where: { username: { startsWith: '测试-勿用-' } } });
  await prisma.project.deleteMany({ where: { code: { startsWith: '测试-勿用-' } } });
  const s = randomUUID().slice(0, 8);
  projectAId = (await prisma.project.create({ data: { code: `测试-勿用-PA-${s}`, name: '测试-勿用-项目A', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } })).id;
  projectBId = (await prisma.project.create({ data: { code: `测试-勿用-PB-${s}`, name: '测试-勿用-项目B', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } })).id;
  const operator = await createStaff(['REGIONAL_MANAGER']);
  const target = await createStaff(['LEASING']);
  operatorId = operator.id;
  operatorUsername = operator.username;
  targetStaffId = target.id;
  targetUsername = target.username;
});

describe('员工角色与项目范围分配（真 PG 集成）', () => {
  it('角色分配替换绑定并升版本，返回脱敏摘要且角色去重', async () => {
    const result = await service.updateStaffRoles(targetStaffId, { roleCodes: ['FINANCE', 'BUSINESS_MANAGER', 'FINANCE'], expectedVersion: 0 }, { 'idempotency-key': idemKey('roles') }, operatorId);
    expect(result).toMatchObject({ staffId: targetStaffId, accountStatus: 'ACTIVE', roles: ['FINANCE', 'BUSINESS_MANAGER'], version: 1 });
    expect(isMaskedPlaceholder(result.displayName)).toBe(true);
    expect(result.projectScope).toEqual({ mode: 'ASSIGNED_PROJECTS', projectIds: [] });
    const bindings = await prisma.staffRoleBinding.findMany({ where: { staffId: targetStaffId }, select: { roleCode: true } });
    expect(bindings.map((b) => b.roleCode).sort()).toEqual(['BUSINESS_MANAGER', 'FINANCE']);
    expect((await prisma.staffAccount.findUniqueOrThrow({ where: { id: targetStaffId } })).version).toBe(1);
  });

  it('项目范围分配更新模式与项目集合，空集合即最小权限', async () => {
    const all = await service.updateStaffProjectScopes(targetStaffId, { mode: 'ALL_PROJECTS', projectIds: [], expectedVersion: 0 }, { 'idempotency-key': idemKey('scopes-all') }, operatorId);
    expect(all.projectScope).toEqual({ mode: 'ALL_PROJECTS', projectIds: [] });
    expect(all.version).toBe(1);
    const assigned = await service.updateStaffProjectScopes(targetStaffId, { mode: 'ASSIGNED_PROJECTS', projectIds: [projectAId, projectBId, projectAId], expectedVersion: 1 }, { 'idempotency-key': idemKey('scopes-assigned') }, operatorId);
    expect(assigned.projectScope).toEqual({ mode: 'ASSIGNED_PROJECTS', projectIds: [projectAId, projectBId] });
    expect(assigned.version).toBe(2);
    const staff = await prisma.staffAccount.findUniqueOrThrow({ where: { id: targetStaffId } });
    expect(staff.dataScopeMode).toBe('ASSIGNED_PROJECTS');
    expect((await prisma.staffProjectScope.findMany({ where: { staffId: targetStaffId } })).length).toBe(2);
  });

  it('同幂等键重放返回首次结果且不重复升版本，旧版本号返回 409', async () => {
    const headers = { 'idempotency-key': idemKey('idem') };
    const first = await service.updateStaffRoles(targetStaffId, { roleCodes: ['FINANCE'], expectedVersion: 0 }, headers, operatorId);
    const replay = await service.updateStaffRoles(targetStaffId, { roleCodes: ['REGIONAL_MANAGER'], expectedVersion: 0 }, headers, operatorId);
    expect(replay).toEqual(first);
    expect(replay.version).toBe(1);
    await expectDomainError(service.updateStaffRoles(targetStaffId, { roleCodes: ['LEASING'], expectedVersion: 0 }, { 'idempotency-key': idemKey('stale') }, operatorId), 409, 'CONFLICT');
  });

  it('并发同版本写请求经 advisory lock 串行化：一成功一 409 冲突', async () => {
    const outcomes = await Promise.allSettled([
      service.updateStaffRoles(targetStaffId, { roleCodes: ['FINANCE'], expectedVersion: 0 }, { 'idempotency-key': idemKey('race-roles') }, operatorId),
      service.updateStaffProjectScopes(targetStaffId, { mode: 'ALL_PROJECTS', projectIds: [], expectedVersion: 0 }, { 'idempotency-key': idemKey('race-scopes') }, operatorId),
    ]);
    expect(outcomes.filter((o) => o.status === 'fulfilled').length).toBe(1);
    const rejected = outcomes.filter((o): o is PromiseRejectedResult => o.status === 'rejected');
    expect(rejected.length).toBe(1);
    expect((rejected[0].reason as DomainHttpException).getStatus()).toBe(409);
    expect((rejected[0].reason as DomainHttpException).errorCode).toBe('CONFLICT');
    expect((await prisma.staffAccount.findUniqueOrThrow({ where: { id: targetStaffId } })).version).toBe(1);
  });

  it('缺幂等键/过短键返回 400，未知员工 404，离职员工 409', async () => {
    await expectDomainError(service.updateStaffRoles(targetStaffId, { roleCodes: ['FINANCE'], expectedVersion: 0 }, {}, operatorId), 400, 'IDEMPOTENCY_KEY_REQUIRED');
    await expectDomainError(service.updateStaffRoles(targetStaffId, { roleCodes: ['FINANCE'], expectedVersion: 0 }, { 'idempotency-key': '测试-勿用-短' }, operatorId), 400, 'IDEMPOTENCY_KEY_TOO_SHORT');
    await expectDomainError(service.updateStaffRoles(randomUUID(), { roleCodes: ['FINANCE'], expectedVersion: 0 }, { 'idempotency-key': idemKey('missing') }, operatorId), 404, 'NOT_FOUND');
    await prisma.staffAccount.update({ where: { id: targetStaffId }, data: { status: 'RESIGNED' } });
    await expectDomainError(service.updateStaffProjectScopes(targetStaffId, { mode: 'ALL_PROJECTS', projectIds: [], expectedVersion: 0 }, { 'idempotency-key': idemKey('resigned') }, operatorId), 409, 'CONFLICT');
  });

  it('分配接口受 staff:manage 保护：非管理员 403 且零写入，REGIONAL_MANAGER 可写（P-01 §3.3 已固化 ALLOW）', async () => {
    const token = (await login(targetUsername)).accessToken;
    const roles = await req('PUT', `/api/v1/staff/${targetStaffId}/roles`, { token, headers: { 'idempotency-key': idemKey('http-roles') }, body: { roleCodes: ['FINANCE'], expectedVersion: 0 } });
    expect(roles.status).toBe(403);
    expect(roles.body).toMatchObject({ success: false, error: { code: 'AUTH_FORBIDDEN' } });
    const scopes = await req('PUT', `/api/v1/staff/${targetStaffId}/project-scopes`, { token, headers: { 'idempotency-key': idemKey('http-scopes') }, body: { mode: 'ASSIGNED_PROJECTS', projectIds: [projectAId], expectedVersion: 0 } });
    expect(scopes.status).toBe(403);
    expect(scopes.body.error?.code).toBe('AUTH_FORBIDDEN');
    expect((await prisma.staffAccount.findUniqueOrThrow({ where: { id: targetStaffId } })).version).toBe(0);

    // 新增：#288 拍板后 staff:manage 仅 REGIONAL_MANAGER 为 ALLOW，管理员侧全部放行。
    const operatorToken = (await login(operatorUsername)).accessToken;
    const allowedRoles = await req('PUT', `/api/v1/staff/${targetStaffId}/roles`, { token: operatorToken, headers: { 'idempotency-key': idemKey('http-roles-200') }, body: { roleCodes: ['FINANCE'], expectedVersion: 0 } });
    expect(allowedRoles.status).toBe(200);
    expect(allowedRoles.body.data).toMatchObject({ staffId: targetStaffId, roles: ['FINANCE'], version: 1 });
    const allowedScopes = await req('PUT', `/api/v1/staff/${targetStaffId}/project-scopes`, { token: operatorToken, headers: { 'idempotency-key': idemKey('http-scopes-200') }, body: { mode: 'ASSIGNED_PROJECTS', projectIds: [projectAId], expectedVersion: 1 } });
    expect(allowedScopes.status).toBe(200);
    expect(allowedScopes.body.data).toMatchObject({ staffId: targetStaffId, projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [projectAId] }, version: 2 });
  });

  it('登录与 /me 的 permissions 仅含已固化 ALLOW 操作码，多角色合并待确认期间为空', async () => {
    const leasing = await login(targetUsername);
    expect(leasing.profile.roles).toEqual(['LEASING']);
    expect(leasing.profile.permissions).toEqual(LEASING_ALLOWED_OPERATIONS);
    const me = await req('GET', '/api/v1/auth/me', { token: leasing.accessToken });
    expect(me.status).toBe(200);
    expect(me.body.data?.permissions).toEqual(LEASING_ALLOWED_OPERATIONS);
    const multi = await createStaff(['LEASING', 'FINANCE']);
    expect((await login(multi.username)).profile.permissions).toEqual([]);
  });
});
