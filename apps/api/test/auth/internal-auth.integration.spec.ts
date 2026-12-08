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
import { encryptPii, hashPassword, signAuthJwt } from '../../src/auth/auth-crypto';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { HealthController } from '../../src/health.controller';

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = `sgx_test_auth_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const u = new URL(rawUrl);
  u.searchParams.set('schema', schema);
  return u.toString();
};
const TEST_DB_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
const MIGRATOR_DB_URL = withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME);
const clock = createFixedClock('2026-12-08');

@Module({ imports: [AuthModule.forRoot(clock)], controllers: [HealthController], providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }] })
class TestAuthAppModule {}

let app: NestFastifyApplication, prisma: PrismaService, migratorPrisma: PrismaService, staffId: string, staffUsername: string, opUsername: string;

async function req(method: 'GET' | 'POST' | 'PATCH', url: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string> }) {
  const headers: Record<string, string> = { ...(opts?.headers ?? {}) };
  if (opts?.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts?.body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined });
  return { status: res.statusCode, body: res.json() };
}

beforeAll(async () => {
  migratorPrisma = new PrismaService({ datasources: { db: { url: BASE_MIGRATOR_DB_URL } } });
  await migratorPrisma.$connect();
  await migratorPrisma.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${SCHEMA_NAME}"`);
  await migratorPrisma.$executeRawUnsafe(`GRANT ALL ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: path.resolve(__dirname, '../..'),
    env: { ...process.env, DATABASE_URL: MIGRATOR_DB_URL },
    stdio: 'pipe',
  });
  await migratorPrisma.$executeRawUnsafe(`GRANT USAGE ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  await migratorPrisma.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  process.env.DATABASE_URL = TEST_DB_URL;
  app = await NestFactory.create<NestFastifyApplication>(TestAuthAppModule, new FastifyAdapter({ logger: false }), { logger: false });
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
  await prisma.staffAccount.deleteMany({ where: { username: { startsWith: '测试-勿用-' } } });
  const s = randomUUID().slice(0, 8);
  staffUsername = `测试-勿用-staff-${s}`;
  opUsername = `测试-勿用-op-${s}`;
  staffId = (await prisma.staffAccount.create({ data: { username: staffUsername, passwordHash: hashPassword('SgxTestPass!2026'), nameCipher: encryptPii('测试-勿用-张三'), nameBlindIndex: `bi-n-${s}`, phoneCipher: encryptPii('13800138000'), phoneBlindIndex: `bi-p-${s}`, roleBindings: { create: { roleCode: 'LEASING', createdBy: '测试-勿用-seed' } } } })).id;
  await prisma.staffAccount.create({ data: { username: opUsername, passwordHash: hashPassword('SgxTestPass!2026'), nameCipher: encryptPii('测试-勿用-管理员'), nameBlindIndex: `bi-on-${s}`, phoneCipher: encryptPii('13900139000'), phoneBlindIndex: `bi-op-${s}`, roleBindings: { create: { roleCode: 'REGIONAL_MANAGER', createdBy: '测试-勿用-seed' } } } });
});

describe('内部认证与停用离职即时失效（真 PG 集成）', () => {
  it('登录、获取 /me（脱敏）、刷新轮换与旧令牌重放撤销', async () => {
    const bad = await req('POST', '/api/v1/auth/login', { body: { username: staffUsername, password: 'wrong' } });
    expect(bad.status).toBe(401);
    expect(bad.body.error.code).toBe('AUTH_INVALID_CREDENTIALS');
    expect((await req('GET', '/api/v1/auth/me')).body.error.code).toBe('AUTH_UNAUTHORIZED');
    const login = await req('POST', '/api/v1/auth/login', { body: { username: staffUsername, password: 'SgxTestPass!2026' } });
    expect(login.status).toBe(200);
    expect(isMaskedPlaceholder(login.body.data.profile.displayName)).toBe(true);
    const me = await req('GET', '/api/v1/auth/me', { token: login.body.data.accessToken });
    expect(me.status).toBe(200);
    expect(me.body.data.memberId).toBe(staffId);
    const ref = await req('POST', '/api/v1/auth/refresh', { body: { refreshToken: login.body.data.refreshToken } });
    expect(ref.status).toBe(200);
    expect(ref.body.data.refreshToken).not.toBe(login.body.data.refreshToken);
    const replay = await req('POST', '/api/v1/auth/refresh', { body: { refreshToken: login.body.data.refreshToken } });
    expect(replay.status).toBe(401);
    expect(replay.body.error.code).toBe('AUTH_SESSION_REVOKED');
    expect((await req('GET', '/api/v1/auth/me', { token: ref.body.data.accessToken })).body.error.code).toBe('AUTH_SESSION_REVOKED');
  });

  it('登出幂等（@AllowRevokedSession）且拒绝外部主体令牌与过期令牌', async () => {
    const login = await req('POST', '/api/v1/auth/login', { body: { username: staffUsername, password: 'SgxTestPass!2026' } });
    const { accessToken, refreshToken, sessionId } = login.body.data;
    expect((await req('POST', '/api/v1/auth/logout', { token: accessToken, body: { refreshToken } })).status).toBe(200);
    const l2 = await req('POST', '/api/v1/auth/logout', { token: accessToken, body: {} });
    expect(l2.status).toBe(200);
    expect(l2.body.data).toEqual({ revoked: true, sessionId });
    expect((await req('GET', '/api/v1/auth/me', { token: accessToken })).body.error.code).toBe('AUTH_SESSION_REVOKED');
    const extToken = signAuthJwt({ sub: staffId, sid: sessionId, actorType: 'EXTERNAL_SUBJECT', tv: 0, aud: 'sgx-internal-api' }, Math.floor(clock.now().getTime() / 1000), 900);
    expect((await req('GET', '/api/v1/auth/me', { token: extToken })).body.error.code).toBe('AUTH_UNAUTHORIZED');
    clock.advanceMs(900 * 1000);
    expect((await req('GET', '/api/v1/auth/me', { token: accessToken })).body.error.code).toBe('AUTH_TOKEN_EXPIRED');
  });

  it('停用与离职同事务 tokenVersion+1 与零宽限失效，离职终态不可逆', async () => {
    const tLogin = await req('POST', '/api/v1/auth/login', { body: { username: staffUsername, password: 'SgxTestPass!2026' } });
    const oLogin = await req('POST', '/api/v1/auth/login', { body: { username: opUsername, password: 'SgxTestPass!2026' } });
    const opToken = oLogin.body.data.accessToken;
    expect((await req('PATCH', `/api/v1/staff/${staffId}/status`, { token: opToken, body: { status: 'DISABLED', reason: '测试-勿用-停用', expectedVersion: 0 } })).body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const dis = await req('PATCH', `/api/v1/staff/${staffId}/status`, { token: opToken, headers: { 'idempotency-key': `测试-勿用-dis-${randomUUID()}` }, body: { status: 'DISABLED', reason: '测试-勿用-停用', expectedVersion: 0 } });
    expect(dis.status).toBe(200);
    expect(dis.body.data).toMatchObject({ staffId, status: 'DISABLED', revokedSessionCount: 1, version: 1 });
    expect((await req('GET', '/api/v1/auth/me', { token: tLogin.body.data.accessToken })).body.error.code).toBe('AUTH_SESSION_REVOKED');
    expect((await req('POST', '/api/v1/auth/refresh', { body: { refreshToken: tLogin.body.data.refreshToken } })).body.error.code).toBe('AUTH_SESSION_REVOKED');
    expect((await req('POST', '/api/v1/auth/login', { body: { username: staffUsername, password: 'SgxTestPass!2026' } })).body.error.code).toBe('AUTH_ACCOUNT_INACTIVE');
    expect((await req('PATCH', `/api/v1/staff/${staffId}/status`, { token: opToken, headers: { 'idempotency-key': `测试-勿用-cas-${randomUUID()}` }, body: { status: 'RESIGNED', reason: '测试-勿用-离职', expectedVersion: 0 } })).body.error.code).toBe('CONFLICT');
    expect((await req('PATCH', `/api/v1/staff/${staffId}/status`, { token: opToken, headers: { 'idempotency-key': `测试-勿用-res-${randomUUID()}` }, body: { status: 'RESIGNED', reason: '测试-勿用-离职', expectedVersion: 1 } })).status).toBe(200);
    expect((await req('PATCH', `/api/v1/staff/${staffId}/status`, { token: opToken, headers: { 'idempotency-key': `测试-勿用-rev-${randomUUID()}` }, body: { status: 'ACTIVE', reason: '测试-勿用-误操作', expectedVersion: 2 } })).body.error.code).toBe('CONFLICT');
  });

  it('员工状态变更受 staff:manage 保护：非管理员 403 AUTH_FORBIDDEN 且零写入', async () => {
    const tLogin = await req('POST', '/api/v1/auth/login', { body: { username: staffUsername, password: 'SgxTestPass!2026' } });
    const forbidden = await req('PATCH', `/api/v1/staff/${staffId}/status`, { token: tLogin.body.data.accessToken, headers: { 'idempotency-key': `测试-勿用-forbid-${randomUUID()}` }, body: { status: 'DISABLED', reason: '测试-勿用-越权', expectedVersion: 0 } });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body).toMatchObject({ success: false, error: { code: 'AUTH_FORBIDDEN' } });
    const staff = await prisma.staffAccount.findUniqueOrThrow({ where: { id: staffId } });
    expect(staff.status).toBe('ACTIVE');
    expect(staff.version).toBe(0);
    expect(await prisma.staffSession.count({ where: { staffId, status: 'REVOKED' } })).toBe(0);
  });
});
