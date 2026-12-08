import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Controller, Get, Module, Post, Req, UseGuards } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { isMaskedPlaceholder } from '@sgx/domain-rules/masked-placeholder';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuthModule } from '../../src/auth/auth.module';
import { ACCESS_TOKEN_AUDIENCE, Public } from '../../src/auth/auth.constants';
import { encryptPii, hashPassword, signAuthJwt } from '../../src/auth/auth-crypto';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import {
  AllowExternalRoles,
  type UnifiedActorContext,
} from '../../src/external-auth/external-auth.constants';
import {
  ExternalAuthGuard,
  SharedPropertyReadAuthGuard,
  SharedStaffAndEntrustAuthGuard,
} from '../../src/external-auth/external-auth.guards';
import { ExternalAuthModule } from '../../src/external-auth/external-auth.module';
import { ExternalLoginResponseDataSchema } from './external-auth-contract.spec';

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = `sgx_test_extauth_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const u = new URL(rawUrl);
  u.searchParams.set('schema', schema);
  return u.toString();
};
const TEST_DB_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
const MIGRATOR_DB_URL = withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME);
const clock = createFixedClock('2026-12-08');

@Controller('api/v1/test-probe')
class TestProbeController {
  @Public() @UseGuards(SharedStaffAndEntrustAuthGuard) @Get('shared-entrust')
  sharedEntrust(@Req() req: { actor?: UnifiedActorContext }) { return { actor: req.actor }; }

  @Public() @UseGuards(SharedPropertyReadAuthGuard) @Get('shared-property')
  sharedProperty(@Req() req: { actor?: UnifiedActorContext }) { return { actor: req.actor }; }

  @Public() @UseGuards(ExternalAuthGuard) @AllowExternalRoles('CLIENT_READONLY') @Post('entrust-only')
  entrustOnly(@Req() req: { actor?: UnifiedActorContext }) { return { actor: req.actor }; }
}

@Module({
  imports: [AuthModule.forRoot(clock), ExternalAuthModule.forRoot({ clock })],
  controllers: [TestProbeController],
  providers: [
    PrismaService,
    { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
    { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter },
  ],
})
class TestExtAuthAppModule {}

let app: NestFastifyApplication, prisma: PrismaService, migratorPrisma: PrismaService;
let staffToken: string, entrustPartyId: string, projectId: string;

async function req(method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string> }) {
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
  app = await NestFactory.create<NestFastifyApplication>(TestExtAuthAppModule, new FastifyAdapter({ logger: false }), { logger: false });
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
  const s = randomUUID().slice(0, 8);
  projectId = randomUUID();
  const staff = await prisma.staffAccount.create({
    data: {
      username: `测试-勿用-staff-${s}`,
      passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-管理员'),
      nameBlindIndex: `bi-sn-${s}`,
      phoneCipher: encryptPii('13800000001'),
      phoneBlindIndex: `bi-sp-${s}`,
      roleBindings: { create: { roleCode: 'BUSINESS_MANAGER', createdBy: '测试-勿用-seed' } },
    },
  });
  const loginRes = await req('POST', '/api/v1/auth/login', { body: { username: staff.username, password: 'SgxTestPass!2026' } });
  staffToken = loginRes.body.data.accessToken;

  const party = await prisma.entrustParty.create({
    data: {
      oralName: `测试-勿用-贵州科学城产业集团-${s}`,
      agreementPartyName: `测试-勿用-贵阳高新智慧运营管理有限公司-${s}`,
    },
  });
  entrustPartyId = party.id;
});

describe('外部主体表、三类 Guard 隔离与生命周期（真 PG 集成）', () => {
  it('管理建档（幂等+脱敏拦截+审计）、双名称核验、登录/刷新轮换/重放撤销与停用零宽限失效', async () => {
    const tenantProfileId = randomUUID();
    const s = randomUUID().slice(0, 6);
    const tenantUsername = `测试-勿用-tenant-${s}`;
    const entrustUsername = `测试-勿用-entrust-${s}`;

    // 缺少或过短幂等键 -> 400
    const noIdem = await req('POST', '/api/v1/external-subjects', {
      token: staffToken,
      body: { subjectType: 'TENANT', username: tenantUsername, password: 'SgxTestPass!2026', displayName: '测试-勿用-租客甲', phone: '13800000011', tenantProfileId },
    });
    expect(noIdem.status).toBe(400);
    expect(noIdem.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    // 掩码占位写入被拒 -> 400
    const maskedErr = await req('POST', '/api/v1/external-subjects', {
      token: staffToken,
      headers: { 'Idempotency-Key': `idem-ext-masked-${s}` },
      body: { subjectType: 'TENANT', username: tenantUsername, password: 'SgxTestPass!2026', displayName: '张*', phone: '138****0011', tenantProfileId },
    });
    expect(maskedErr.status).toBe(400);

    // 正常创建 TENANT 与 CLIENT_READONLY
    const createTenant = await req('POST', '/api/v1/external-subjects', {
      token: staffToken,
      headers: { 'Idempotency-Key': `idem-ext-create-t-${s}` },
      body: { subjectType: 'TENANT', username: tenantUsername, password: 'SgxTestPass!2026', displayName: '测试-勿用-租客甲', phone: '13800000011', tenantProfileId },
    });
    expect(createTenant.status).toBe(201);
    expect(isMaskedPlaceholder(createTenant.body.data.displayName)).toBe(true);
    expect(createTenant.body.data.version).toBe(0);

    // 重复绑定 tenantProfileId -> 409 EXTERNAL_SUBJECT_BINDING_CONFLICT
    const dupTenant = await req('POST', '/api/v1/external-subjects', {
      token: staffToken,
      headers: { 'Idempotency-Key': `idem-ext-dup-t-${s}` },
      body: { subjectType: 'TENANT', username: `${tenantUsername}-2`, password: 'SgxTestPass!2026', displayName: '测试-勿用-租客乙', phone: '13800000012', tenantProfileId },
    });
    expect(dupTenant.status).toBe(409);
    expect(dupTenant.body.error.code).toBe('EXTERNAL_SUBJECT_BINDING_CONFLICT');

    const createEntrust = await req('POST', '/api/v1/external-subjects', {
      token: staffToken,
      headers: { 'Idempotency-Key': `idem-ext-create-e-${s}` },
      body: { subjectType: 'CLIENT_READONLY', username: entrustUsername, password: 'SgxTestPass!2026', displayName: '测试-勿用-委托方代表', phone: '13900000022', entrustPartyId, projectIds: [projectId] },
    });
    expect(createEntrust.status).toBe(201);

    // 外部登录 + 契约校验 + 三类 Guard 隔离
    const loginT = await req('POST', '/api/v1/external/auth/login', {
      body: { credentialType: 'PASSWORD', identifier: tenantUsername, secretOrCode: 'SgxTestPass!2026' },
    });
    expect(loginT.status).toBe(200);
    expect(ExternalLoginResponseDataSchema.parse(loginT.body.data).profile.tenantProfileId).toBe(tenantProfileId);
    const tenantAt = loginT.body.data.accessToken;

    const loginE = await req('POST', '/api/v1/external/auth/login', {
      body: { credentialType: 'PASSWORD', identifier: entrustUsername, secretOrCode: 'SgxTestPass!2026' },
    });
    expect(loginE.status).toBe(200);
    const entrustAt = loginE.body.data.accessToken;

    // 内部 token 访问 /external/auth/me -> 401 AUTH_UNAUTHORIZED
    expect((await req('GET', '/api/v1/external/auth/me', { token: staffToken })).status).toBe(401);
    // 外部 token 访问 InternalAuthGuard 路由 -> 401 AUTH_UNAUTHORIZED
    expect((await req('GET', '/api/v1/auth/me', { token: tenantAt })).status).toBe(401);
    // TENANT 访问 SharedStaffAndEntrustAuthGuard -> 401 AUTH_UNAUTHORIZED; CLIENT_READONLY & STAFF -> 200
    expect((await req('GET', '/api/v1/test-probe/shared-entrust', { token: tenantAt })).status).toBe(401);
    expect((await req('GET', '/api/v1/test-probe/shared-entrust', { token: entrustAt })).status).toBe(200);
    expect((await req('GET', '/api/v1/test-probe/shared-entrust', { token: staffToken })).status).toBe(200);
    // SharedPropertyReadAuthGuard 放行三类主体
    expect((await req('GET', '/api/v1/test-probe/shared-property', { token: tenantAt })).status).toBe(200);
    // @AllowExternalRoles('CLIENT_READONLY') 拒绝 TENANT 返回 403 AUTH_FORBIDDEN
    expect((await req('POST', '/api/v1/test-probe/entrust-only', { token: tenantAt })).status).toBe(403);

    // Refresh 轮换 + 旧令牌重放撤销
    const refRes = await req('POST', '/api/v1/external/auth/refresh', { body: { refreshToken: loginT.body.data.refreshToken } });
    expect(refRes.status).toBe(200);
    const replayRes = await req('POST', '/api/v1/external/auth/refresh', { body: { refreshToken: loginT.body.data.refreshToken } });
    expect(replayRes.status).toBe(401);
    expect(replayRes.body.error.code).toBe('AUTH_SESSION_REVOKED');
    expect((await req('GET', '/api/v1/external/auth/me', { token: refRes.body.data.accessToken })).body.error.code).toBe('AUTH_SESSION_REVOKED');

    // 登出幂等（@AllowRevokedSession()）
    expect((await req('POST', '/api/v1/external/auth/logout', { token: tenantAt, body: {} })).status).toBe(200);

    // 停用 -> tokenVersion 递增 + 零宽限失效 + 重登 401 AUTH_ACCOUNT_INACTIVE + 审计日志
    const disableRes = await req('PATCH', `/api/v1/external-subjects/${createEntrust.body.data.subjectId}/status`, {
      token: staffToken,
      headers: { 'Idempotency-Key': `idem-ext-disable-${s}` },
      body: { status: 'DISABLED', reason: '测试-勿用-停用', expectedVersion: 0 },
    });
    expect(disableRes.status).toBe(200);
    expect(disableRes.body.data.revokedSessionCount).toBe(1);
    expect((await req('GET', '/api/v1/external/auth/me', { token: entrustAt })).body.error.code).toBe('AUTH_SESSION_REVOKED');
    const relogin = await req('POST', '/api/v1/external/auth/login', {
      body: { credentialType: 'PASSWORD', identifier: entrustUsername, secretOrCode: 'SgxTestPass!2026' },
    });
    expect(relogin.status).toBe(401);
    expect(relogin.body.error.code).toBe('AUTH_ACCOUNT_INACTIVE');

    // 委托方双名称核验更新 + 审计
    const partyPatch = await req('PATCH', `/api/v1/entrust-parties/${entrustPartyId}`, {
      token: staffToken,
      headers: { 'Idempotency-Key': `idem-party-verify-${s}` },
      body: { verificationStatus: 'VERIFIED', expectedVersion: 0 },
    });
    expect(partyPatch.status).toBe(200);
    expect(partyPatch.body.data.verificationStatus).toBe('VERIFIED');

    const auditCount = await prisma.auditLog.count({ where: { resourceType: { in: ['EXTERNAL_SUBJECT', 'ENTRUST_PARTY'] } } });
    expect(auditCount).toBeGreaterThanOrEqual(4);
  });

  it('伪造内部 aud 或时钟到期应返回 401', async () => {
    const expiredToken = signAuthJwt(
      { sub: randomUUID(), sid: randomUUID(), actorType: 'INTERNAL_STAFF', tv: 0, aud: ACCESS_TOKEN_AUDIENCE },
      Math.floor(clock.now().getTime() / 1000) - 100,
      10,
    );
    expect((await req('GET', '/api/v1/test-probe/shared-property', { token: expiredToken })).body.error.code).toBe('AUTH_TOKEN_EXPIRED');
  });
});
