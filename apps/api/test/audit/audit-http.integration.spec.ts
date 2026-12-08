import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditModule } from '../../src/audit/audit.module';
import { encryptPii, hashPassword } from '../../src/auth/auth-crypto';
import { AuthModule } from '../../src/auth/auth.module';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { ExternalAuthModule } from '../../src/external-auth/external-auth.module';
import { HealthController } from '../../src/health.controller';

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = `sgx_test_audit_api_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const u = new URL(rawUrl);
  u.searchParams.set('schema', schema);
  return u.toString();
};
const TEST_DB_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
const MIGRATOR_DB_URL = withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME);
const clock = createFixedClock('2026-12-08');
const PASSWORD = 'SgxTestPass!2026';
const AUDIT_URL = '/api/v1/audit-logs';
const IDEMPOTENCY_HEADERS = { 'Idempotency-Key': 'test-do-not-use-idem-audit-api-0001' };

@Module({
  imports: [AuditModule.forRoot({ clock, exportEnabled: true }), AuthModule.forRoot(clock), ExternalAuthModule.forRoot({ clock })],
  controllers: [HealthController],
  providers: [
    PrismaService,
    { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
    { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter },
  ],
})
class TestAuditApiModule {}

let app: NestFastifyApplication, prisma: PrismaService, migratorPrisma: PrismaService;
let staffToken: string, tenantToken: string, entrustToken: string;

async function req(method: 'GET' | 'POST', url: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string> }) {
  const headers: Record<string, string> = { ...(opts?.headers ?? {}) };
  if (opts?.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts?.body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.getHttpAdapter().getInstance().inject({
    method,
    url,
    headers,
    payload: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.statusCode, body: res.json() };
}

async function loginExternal(subjectType: 'TENANT' | 'CLIENT_READONLY', staffTokenOf: string, suffix: string): Promise<string> {
  const username = `测试-勿用-${subjectType.toLowerCase()}-${suffix}`;
  // 手机号按主体类型与随机后缀派生，避免 @@unique([subjectType, phoneBlindIndex]) 跨用例冲突
  const phone = `1${subjectType === 'TENANT' ? '38' : '39'}${String(parseInt(suffix.slice(0, 6), 16)).padStart(8, '0').slice(0, 8)}`;
  const created = await req('POST', '/api/v1/external-subjects', {
    token: staffTokenOf,
    headers: { 'Idempotency-Key': `test-do-not-use-idem-subject-${subjectType}-${suffix}` },
    body: {
      subjectType,
      username,
      password: PASSWORD,
      displayName: '测试-勿用-审计接口主体',
      phone,
      ...(subjectType === 'TENANT' ? { tenantProfileId: randomUUID() } : {}),
    },
  });
  expect(created.status).toBe(201);
  const login = await req('POST', '/api/v1/external/auth/login', {
    body: { credentialType: 'PASSWORD', identifier: username, secretOrCode: PASSWORD },
  });
  expect(login.status).toBe(200);
  return (login.body as { data: { accessToken: string } }).data.accessToken;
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
  await migratorPrisma.$executeRawUnsafe(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  process.env.DATABASE_URL = TEST_DB_URL;
  app = await NestFactory.create<NestFastifyApplication>(TestAuditApiModule, new FastifyAdapter({ logger: false }), { logger: false });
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
  const suffix = randomUUID().slice(0, 8);
  const staff = await prisma.staffAccount.create({
    data: {
      username: `测试-勿用-audit-staff-${suffix}`,
      passwordHash: hashPassword(PASSWORD),
      nameCipher: encryptPii('测试-勿用-审计员工'),
      nameBlindIndex: `bi-audit-sn-${suffix}`,
      phoneCipher: encryptPii('13800002272'),
      phoneBlindIndex: `bi-audit-sp-${suffix}`,
      roleBindings: { create: { roleCode: 'BUSINESS_MANAGER', createdBy: '测试-勿用-seed' } },
    },
  });
  const login = await req('POST', '/api/v1/auth/login', { body: { username: staff.username, password: PASSWORD } });
  expect(login.status).toBe(200);
  staffToken = (login.body as { data: { accessToken: string } }).data.accessToken;

  const party = await prisma.entrustParty.create({
    data: { oralName: `测试-勿用-委托方-${suffix}`, agreementPartyName: `测试-勿用-委托方协议主体-${suffix}` },
  });
  expect(party.id).toBeTruthy();
  tenantToken = await loginExternal('TENANT', staffToken, suffix);
  entrustToken = await loginExternal('CLIENT_READONLY', staffToken, suffix);
});

describe('审计日志查询/导出/校验 HTTP 接口鉴权与跨端隔离（真 PG 集成）', () => {
  it('未携带 token、无效 token 一律 401 AUTH_UNAUTHORIZED', async () => {
    for (const token of [undefined, 'not-a-valid-token']) {
      const res = await req('GET', AUDIT_URL, { token });
      expect(res.status).toBe(401);
      expect((res.body as { error: { code: string } }).error.code).toBe('AUTH_UNAUTHORIZED');
    }
  });

  it('租客 TENANT token 访问审计接口 401，共享守卫仅放行委托方只读主体', async () => {
    const res = await req('GET', AUDIT_URL, { token: tenantToken });
    expect(res.status).toBe(401);
    expect((res.body as { error: { code: string } }).error.code).toBe('AUTH_UNAUTHORIZED');
  });

  it('委托方 CLIENT_READONLY token 对列表、详情、导出、校验一律 403 AUTH_FORBIDDEN', async () => {
    const detail = await req('GET', `${AUDIT_URL}/${randomUUID()}`, { token: entrustToken });
    const list = await req('GET', AUDIT_URL, { token: entrustToken });
    const exportRes = await req('POST', `${AUDIT_URL}/export`, { token: entrustToken, body: {}, headers: IDEMPOTENCY_HEADERS });
    const verifyRes = await req('POST', `${AUDIT_URL}/verify`, { token: entrustToken, body: {}, headers: IDEMPOTENCY_HEADERS });
    for (const res of [list, detail, exportRes, verifyRes]) {
      expect(res.status).toBe(403);
      expect((res.body as { error: { code: string } }).error.code).toBe('AUTH_FORBIDDEN');
    }
  });

  it('内部员工 token 因 audit:* 权限矩阵 PENDING 被 403 fail-closed，证明路由与守卫已装配', async () => {
    const cases = [
      await req('GET', AUDIT_URL, { token: staffToken }),
      await req('GET', `${AUDIT_URL}/${randomUUID()}`, { token: staffToken }),
      await req('POST', `${AUDIT_URL}/export`, { token: staffToken, body: {}, headers: IDEMPOTENCY_HEADERS }),
      await req('POST', `${AUDIT_URL}/verify`, { token: staffToken, body: {}, headers: IDEMPOTENCY_HEADERS }),
    ];
    for (const res of cases) {
      expect(res.status).toBe(403);
      expect((res.body as { error: { code: string } }).error.code).toBe('AUTH_FORBIDDEN');
    }
  });
});
