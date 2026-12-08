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
import { HealthController } from '../../src/health.controller';
import { PricingModule } from '../../src/pricing/pricing.module';

type StaffRole = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER';
type DataScopeMode = 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS';

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || 'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = `sgx_test_pricing_http_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const url = new URL(rawUrl);
  url.searchParams.set('schema', schema);
  return url.toString();
};
const clock = createFixedClock('2026-12-08');
const RULE_BODY = { scopeType: 'PROJECT', scopeId: 'PLACEHOLDER', unitPriceMin: '16.00', unitPriceMax: '18.00', expectedVersion: null, reason: '测试-勿用-规则变更' };

@Module({
  imports: [AuthModule.forRoot(clock), PricingModule.forRoot({ clock })],
  controllers: [HealthController],
  providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }],
})
class PricingHttpAppModule {}

let app: NestFastifyApplication;
let prisma: PrismaService;
let migratorPrisma: PrismaService;
let projectAId: string;
let projectBId: string;
let roomAId: string;
let roomBId: string;

async function req(method: 'GET' | 'POST' | 'PUT', url: string, opts?: { token?: string; body?: unknown; idempotencyKey?: string }) {
  const headers: Record<string, string> = {};
  if (opts?.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts?.body !== undefined) headers['content-type'] = 'application/json';
  if (opts?.idempotencyKey !== undefined) headers['idempotency-key'] = opts.idempotencyKey;
  const res = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts?.body === undefined ? undefined : JSON.stringify(opts.body) });
  return { status: res.statusCode, body: res.json() as { data?: Record<string, unknown>; error?: { code: string; message: string } } };
}

async function createAndLogin(roleCodes: StaffRole[], projectIds: string[], dataScopeMode: DataScopeMode) {
  const suffix = randomUUID().slice(0, 8);
  const staff = await prisma.staffAccount.create({
    data: {
      username: `测试-勿用-pricing-http-${suffix}`,
      passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-档案'),
      nameBlindIndex: `bi-ph-n-${suffix}`,
      phoneCipher: encryptPii('13800138000'),
      phoneBlindIndex: `bi-ph-p-${suffix}`,
      dataScopeMode,
      roleBindings: { create: roleCodes.map((roleCode) => ({ roleCode, createdBy: '测试-勿用-seed' })) },
      projectScopes: { create: projectIds.map((projectId) => ({ projectId, createdBy: '测试-勿用-seed' })) },
    },
  });
  const login = await req('POST', '/api/v1/auth/login', { body: { username: staff.username, password: 'SgxTestPass!2026' } });
  expect(login.status).toBe(200);
  return (login.body.data as { accessToken: string }).accessToken;
}

async function createProjectFixture(code: string) {
  const suffix = randomUUID().slice(0, 8);
  const project = await prisma.project.create({ data: { code: `测试-勿用-${code}-${suffix}`, name: `测试-勿用-项目${code}`, contractedAreaSqm: '32015.20', handoverDate: new Date('2026-12-31') } });
  const building = await prisma.building.create({ data: { projectId: project.id, code: `测试-勿用-${code}-楼`, name: `测试-勿用-${code}-楼`, floorCount: 3, roomsPerFloor: 10 } });
  const room = await prisma.room.create({
    data: { projectId: project.id, buildingId: building.id, roomNumber: `测试-勿用-${code}-房`, floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '60.00', isFurnishedDecoration: false, readiness: true },
  });
  return { projectId: project.id, roomId: room.id };
}

beforeAll(async () => {
  migratorPrisma = new PrismaService({ datasources: { db: { url: BASE_MIGRATOR_DB_URL } } });
  await migratorPrisma.$connect();
  await migratorPrisma.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${SCHEMA_NAME}"`);
  await migratorPrisma.$executeRawUnsafe(`GRANT ALL ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: path.resolve(__dirname, '../..'), env: { ...process.env, DATABASE_URL: withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME) }, stdio: 'pipe' });
  await migratorPrisma.$executeRawUnsafe(`GRANT USAGE ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  await migratorPrisma.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  process.env.DATABASE_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
  app = await NestFactory.create<NestFastifyApplication>(PricingHttpAppModule, new FastifyAdapter({ logger: false }), { logger: false });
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
  await prisma.project.deleteMany({ where: { code: { startsWith: '测试-勿用-' } } });
  const a = await createProjectFixture('PA');
  const b = await createProjectFixture('PB');
  projectAId = a.projectId;
  roomAId = a.roomId;
  projectBId = b.projectId;
  roomBId = b.roomId;
});

describe('RQ-003 定价接口 HTTP 契约与权限 fail-closed（真 PG）', () => {
  it('未认证访问定价读写端点一律 401 AUTH_*', async () => {
    const rules = await req('GET', `/api/v1/projects/${projectAId}/pricing-rules`);
    expect(rules.status).toBe(401);
    expect(rules.body.error?.code).toMatch(/^AUTH_/);
    const ruleWrite = await req('PUT', `/api/v1/projects/${projectAId}/pricing-rules`, { body: { ...RULE_BODY, scopeId: projectAId }, idempotencyKey: 'test-key-179-http-0001' });
    expect(ruleWrite.status).toBe(401);
    const roomWrite = await req('PUT', `/api/v1/rooms/${roomAId}/pricing`, { body: { unitPrice: '16.55', expectedVersion: null, reason: '测试-勿用-未认证' }, idempotencyKey: 'test-key-179-http-0002' });
    expect(roomWrite.status).toBe(401);
  });

  it('pricing:write 四个内部角色均为 PENDING 单元格：写接口 403 fail-closed 且零写入', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId], 'ALL_PROJECTS');
    const ruleWrite = await req('PUT', `/api/v1/projects/${projectAId}/pricing-rules`, { token, body: { ...RULE_BODY, scopeId: projectAId }, idempotencyKey: 'test-key-179-http-0003' });
    expect(ruleWrite.status).toBe(403);
    expect(ruleWrite.body.error?.code).toBe('AUTH_FORBIDDEN');
    const roomWrite = await req('PUT', `/api/v1/rooms/${roomAId}/pricing`, { token, body: { unitPrice: '16.55', expectedVersion: null, reason: '测试-勿用-权限待确认' }, idempotencyKey: 'test-key-179-http-0004' });
    expect(roomWrite.status).toBe(403);
    expect(roomWrite.body.error?.code).toBe('AUTH_FORBIDDEN');
    expect(await prisma.pricingRule.count({ where: { projectId: projectAId } })).toBe(0);
    expect(await prisma.roomPricing.count({ where: { projectId: projectAId } })).toBe(0);
  });

  it('ASSIGNED_PROJECTS 账号跨项目访问 EXISTING 与 MISSING 目标同构 403', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId], 'ASSIGNED_PROJECTS');
    const roomExisting = await req('GET', `/api/v1/rooms/${roomBId}/pricing`, { token });
    expect(roomExisting.status).toBe(403);
    expect(roomExisting.body.error?.code).toBe('AUTH_FORBIDDEN');
    const roomMissing = await req('GET', `/api/v1/rooms/${randomUUID()}/pricing`, { token });
    expect(roomMissing.status).toBe(403);
    expect(roomMissing.body.error?.code).toBe('AUTH_FORBIDDEN');
    const projectExisting = await req('GET', `/api/v1/projects/${projectBId}/pricing-rules`, { token });
    expect(projectExisting.status).toBe(403);
    const ownRoom = await req('GET', `/api/v1/rooms/${roomAId}/pricing`, { token });
    expect(ownRoom.status).toBe(200);
  });

  it('只读定价接口返回未定价详情与三级有效策略（默认 16.00/18.00）', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId], 'ALL_PROJECTS');
    const rules = await req('GET', `/api/v1/projects/${projectAId}/pricing-rules`, { token });
    expect(rules.status).toBe(200);
    const rulesData = rules.body.data as { projectId: string; total: number; items: unknown[]; effectivePolicy: { unitPriceMin: string; unitPriceMax: string; keySources: Record<string, unknown> } };
    expect(rulesData.projectId).toBe(projectAId);
    expect(rulesData.total).toBe(0);
    expect(rulesData.items).toEqual([]);
    expect(rulesData.effectivePolicy).toMatchObject({ unitPriceMin: '16.00', unitPriceMax: '18.00', publicUnitPrice: null, assessedRent: null, refinedRentCapRatio: '0.8000' });
    const detail = await req('GET', `/api/v1/rooms/${roomAId}/pricing`, { token });
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({ roomId: roomAId, areaSqm: '60.00', readiness: true, unitPrice: null, monthlyRent: null, pricingStatus: 'UNPRICED', version: null });
  });

  it('preview 金额 JSON number 拒收 400，字符串按 Decimal 计价 200 且零写入', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId], 'ALL_PROJECTS');
    const numberBody = await req('POST', `/api/v1/rooms/${roomAId}/pricing/preview`, { token, body: { unitPrice: 16.55 } });
    expect(numberBody.status).toBe(400);
    expect(numberBody.body.error?.code).toBe('VALIDATION_ERROR');
    const stringBody = await req('POST', `/api/v1/rooms/${roomAId}/pricing/preview`, { token, body: { unitPrice: '16.55' } });
    expect(stringBody.status).toBe(200);
    expect(stringBody.body.data).toMatchObject({ areaSqm: '60.00', unitPrice: '16.55', monthlyRent: '993.00', passed: true, violations: [] });
    const outOfRange = await req('POST', `/api/v1/rooms/${roomAId}/pricing/preview`, { token, body: { unitPrice: '18.01' } });
    expect(outOfRange.status).toBe(200);
    expect(outOfRange.body.data).toMatchObject({ passed: false });
    expect((outOfRange.body.data?.violations as { code: string }[])[0]?.code).toBe('PRICING_UNIT_PRICE_OUT_OF_RANGE');
    const shortKey = await req('POST', `/api/v1/rooms/${roomAId}/pricing/preview`, { token, body: { unitPrice: '16.55' }, idempotencyKey: 'short' });
    expect(shortKey.status).toBe(400);
    expect(shortKey.body.error?.code).toBe('IDEMPOTENCY_KEY_TOO_SHORT');
    expect(await prisma.roomPricing.count({ where: { projectId: projectAId } })).toBe(0);
    expect(await prisma.pricingRule.count({ where: { projectId: projectAId } })).toBe(0);
  });
});
