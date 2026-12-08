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
import { DomainHttpException, GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { HealthController } from '../../src/health.controller';
import { PropertyModule } from '../../src/property/property.module';
import { assertNoVacantDays, projectCreateSchema } from '../../src/property/property-write.schemas';

type StaffRole = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER';
type DataScopeMode = 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS';

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = `sgx_test_property_write_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const url = new URL(rawUrl);
  url.searchParams.set('schema', schema);
  return url.toString();
};
const clock = createFixedClock('2026-12-08');
const buildingBody = (overrides: Record<string, unknown> = {}) => ({ code: '测试-勿用-新楼', name: '测试-勿用-新楼', floorCount: 28, roomsPerFloor: 8, ...overrides });
const VALID_PROJECT_BODY = {
  code: '测试-勿用-NEW-PROJECT',
  name: '测试-勿用-新建项目',
  contractedAreaSqm: '32015.20',
  handoverDate: '2026-12-31',
};

@Module({
  imports: [AuthModule.forRoot(clock), PropertyModule.forRoot({ clock })],
  controllers: [HealthController],
  providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }],
})
class PropertyWriteAppModule {}

let app: NestFastifyApplication;
let prisma: PrismaService;
let migratorPrisma: PrismaService;
let projectAId: string;

async function req(method: 'GET' | 'POST', url: string, opts?: { token?: string; body?: unknown; idempotencyKey?: string }) {
  const headers: Record<string, string> = {};
  if (opts?.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts?.body !== undefined) headers['content-type'] = 'application/json';
  if (opts?.idempotencyKey !== undefined) headers['idempotency-key'] = opts.idempotencyKey;
  const res = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts?.body === undefined ? undefined : JSON.stringify(opts.body) });
  return { status: res.statusCode, body: res.json() as { data?: unknown; error?: { code: string; message: string } } };
}

async function createAndLogin(roleCodes: StaffRole[], projectIds: string[], dataScopeMode: DataScopeMode) {
  const suffix = randomUUID().slice(0, 8);
  const staff = await prisma.staffAccount.create({
    data: {
      username: `测试-勿用-property-write-${suffix}`,
      passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-档案'),
      nameBlindIndex: `bi-pw-n-${suffix}`,
      phoneCipher: encryptPii('13800138000'),
      phoneBlindIndex: `bi-pw-p-${suffix}`,
      dataScopeMode,
      roleBindings: { create: roleCodes.map((roleCode) => ({ roleCode, createdBy: '测试-勿用-seed' })) },
      projectScopes: { create: projectIds.map((projectId) => ({ projectId, createdBy: '测试-勿用-seed' })) },
    },
  });
  const login = await req('POST', '/api/v1/auth/login', { body: { username: staff.username, password: 'SgxTestPass!2026' } });
  expect(login.status).toBe(200);
  return (login.body.data as { accessToken: string }).accessToken;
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
  app = await NestFactory.create<NestFastifyApplication>(PropertyWriteAppModule, new FastifyAdapter({ logger: false }), { logger: false });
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
  const suffix = randomUUID().slice(0, 8);
  const projectA = await prisma.project.create({ data: { code: `测试-勿用-PA-${suffix}`, name: '测试-勿用-项目A', contractedAreaSqm: '32015.20', handoverDate: new Date('2026-12-31') } });
  projectAId = projectA.id;
  await prisma.building.create({ data: { projectId: projectA.id, code: '15栋', name: '测试-勿用-15栋', floorCount: 28, roomsPerFloor: 8 } });
});

describe('RQ-002 建项目：project:create 为待确认单元格（PENDING fail-closed），强制 ALL_PROJECTS', () => {
  it('POST /projects：四类内部角色均 403 AUTH_FORBIDDEN（含 ALL_PROJECTS），ASSIGNED_PROJECTS 亦 403，且项目表零写入', async () => {
    const countsBefore = await prisma.project.count();
    for (const role of ['LEASING', 'FINANCE', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER'] as const) {
      const token = await createAndLogin([role], [], 'ALL_PROJECTS');
      const res = await req('POST', '/api/v1/projects', { token, body: VALID_PROJECT_BODY, idempotencyKey: randomUUID() });
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe('AUTH_FORBIDDEN');
      expect(res.body.data).toBeUndefined();
    }
    const assignedToken = await createAndLogin(['LEASING'], [projectAId], 'ASSIGNED_PROJECTS');
    const assigned = await req('POST', '/api/v1/projects', { token: assignedToken, body: VALID_PROJECT_BODY, idempotencyKey: randomUUID() });
    expect(assigned.status).toBe(403);
    expect(assigned.body.error?.code).toBe('AUTH_FORBIDDEN');
    expect(await prisma.project.count()).toBe(countsBefore);
    expect(await prisma.project.findFirst({ where: { code: VALID_PROJECT_BODY.code } })).toBeNull();
  });

  it('未认证访问 POST /projects 返回 401 AUTH_UNAUTHORIZED', async () => {
    const res = await req('POST', '/api/v1/projects', { body: VALID_PROJECT_BODY, idempotencyKey: randomUUID() });
    expect(res.status).toBe(401);
    expect(res.body.error?.code).toBe('AUTH_UNAUTHORIZED');
  });

  it('契约：projectCreateSchema 拒绝 JSON number/非法日期/未知字段，接受十进制字符串；assertNoVacantDays 递归拦截', () => {
    const parsed = projectCreateSchema.parse(VALID_PROJECT_BODY);
    expect(parsed.contractedAreaSqm).toBe('32015.20');
    expect(() => projectCreateSchema.parse({ ...VALID_PROJECT_BODY, contractedAreaSqm: 32015.2 })).toThrow();
    expect(() => projectCreateSchema.parse({ ...VALID_PROJECT_BODY, handoverDate: '2026-02-30' })).toThrow();
    expect(() => projectCreateSchema.parse({ ...VALID_PROJECT_BODY, unknownField: 'x' })).toThrow();
    for (const payload of [{ vacantDays: 1 }, { vacant_days: 1 }, { nested: [{ VacantDays: 1 }] }]) {
      let errorCode: string | null = null;
      try {
        assertNoVacantDays(payload);
      } catch (error) {
        expect(error).toBeInstanceOf(DomainHttpException);
        errorCode = (error as DomainHttpException).errorCode;
      }
      expect(errorCode).toBe('VACANT_DAYS_READONLY');
    }
    assertNoVacantDays(VALID_PROJECT_BODY);
  });
});
describe('RQ-002 建楼栋：POST /projects/:projectId/buildings（room:write + 项目范围 + 幂等）', () => {
  it('幂等键缺失/过短分别 400 IDEMPOTENCY_KEY_REQUIRED / IDEMPOTENCY_KEY_TOO_SHORT 且零写入', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const missing = await req('POST', `/api/v1/projects/${projectAId}/buildings`, { token, body: buildingBody() });
    expect(missing.status).toBe(400);
    expect(missing.body.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const tooShort = await req('POST', `/api/v1/projects/${projectAId}/buildings`, { token, body: buildingBody(), idempotencyKey: 'short-key' });
    expect(tooShort.status).toBe(400);
    expect(tooShort.body.error?.code).toBe('IDEMPOTENCY_KEY_TOO_SHORT');
    expect(await prisma.building.count({ where: { projectId: projectAId } })).toBe(1);
  });

  it('201 返回 version=0；同幂等键重放返回同一楼栋；同键异载荷 409 IDEMPOTENCY_KEY_CONFLICT', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const key = randomUUID();
    const first = await req('POST', `/api/v1/projects/${projectAId}/buildings`, { token, body: buildingBody(), idempotencyKey: key });
    expect(first.status).toBe(201);
    const firstData = first.body.data as { id: string; projectId: string; code: string; floorCount: number; roomsPerFloor: number; version: number };
    expect(firstData.projectId).toBe(projectAId);
    expect(firstData.code).toBe('测试-勿用-新楼');
    expect(firstData.version).toBe(0);
    const replay = await req('POST', `/api/v1/projects/${projectAId}/buildings`, { token, body: buildingBody(), idempotencyKey: key });
    expect(replay.status).toBe(201);
    expect((replay.body.data as { id: string }).id).toBe(firstData.id);
    expect(await prisma.building.count({ where: { projectId: projectAId } })).toBe(2);
    const conflict = await req('POST', `/api/v1/projects/${projectAId}/buildings`, { token, body: buildingBody({ floorCount: 29 }), idempotencyKey: key });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error?.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });

  it('重复楼栋号 409 BUILDING_CODE_DUPLICATED；跨项目（存在/不存在）统一 403 AUTH_FORBIDDEN 且零写入', async () => {
    const allToken = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const duplicated = await req('POST', `/api/v1/projects/${projectAId}/buildings`, { token: allToken, body: buildingBody({ code: '15栋' }), idempotencyKey: randomUUID() });
    expect(duplicated.status).toBe(409);
    expect(duplicated.body.error?.code).toBe('BUILDING_CODE_DUPLICATED');
    const projectB = await prisma.project.create({ data: { code: `测试-勿用-PB-${randomUUID().slice(0, 8)}`, name: '测试-勿用-项目B', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } });
    const assignedToken = await createAndLogin(['LEASING'], [projectAId], 'ASSIGNED_PROJECTS');
    for (const targetProjectId of [projectB.id, randomUUID()]) {
      const res = await req('POST', `/api/v1/projects/${targetProjectId}/buildings`, { token: assignedToken, body: buildingBody(), idempotencyKey: randomUUID() });
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe('AUTH_FORBIDDEN');
      expect(res.body.data).toBeUndefined();
    }
    expect(await prisma.building.count({ where: { projectId: projectAId } })).toBe(1);
    expect(await prisma.building.count({ where: { projectId: projectB.id } })).toBe(0);
  });

  it('vacantDays/vacant_days 载荷 400 VACANT_DAYS_READONLY；非法字段 400 VALIDATION_ERROR', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    for (const payload of [buildingBody({ vacantDays: 3 }), buildingBody({ meta: { vacant_days: 3 } })]) {
      const res = await req('POST', `/api/v1/projects/${projectAId}/buildings`, { token, body: payload, idempotencyKey: randomUUID() });
      expect(res.status).toBe(400);
      expect(res.body.error?.code).toBe('VACANT_DAYS_READONLY');
    }
    for (const payload of [buildingBody({ floorCount: 0 }), buildingBody({ roomsPerFloor: 100 }), buildingBody({ code: 123 })]) {
      const res = await req('POST', `/api/v1/projects/${projectAId}/buildings`, { token, body: payload, idempotencyKey: randomUUID() });
      expect(res.status).toBe(400);
      expect(res.body.error?.code).toBe('VALIDATION_ERROR');
    }
    expect(await prisma.building.count({ where: { projectId: projectAId } })).toBe(1);
  });

  it('并发提交同楼栋号：advisory lock 串行化，一成一败（409 BUILDING_CODE_DUPLICATED）且仅落一条', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const body = buildingBody({ code: '测试-勿用-并发楼' });
    const [first, second] = await Promise.all([
      req('POST', `/api/v1/projects/${projectAId}/buildings`, { token, body, idempotencyKey: randomUUID() }),
      req('POST', `/api/v1/projects/${projectAId}/buildings`, { token, body, idempotencyKey: randomUUID() }),
    ]);
    expect([first.status, second.status].sort((left, right) => left - right)).toEqual([201, 409]);
    const failed = first.status === 409 ? first : second;
    expect(failed.body.error?.code).toBe('BUILDING_CODE_DUPLICATED');
    expect(await prisma.building.count({ where: { projectId: projectAId, code: '测试-勿用-并发楼' } })).toBe(1);
  });

  it('FINANCE 角色（room:write=DENY）创建楼栋 403 AUTH_FORBIDDEN 且零写入', async () => {
    const financeToken = await createAndLogin(['FINANCE'], [], 'ALL_PROJECTS');
    const res = await req('POST', `/api/v1/projects/${projectAId}/buildings`, { token: financeToken, body: buildingBody({ code: '测试-勿用-财务楼' }), idempotencyKey: randomUUID() });
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe('AUTH_FORBIDDEN');
    expect(await prisma.building.count({ where: { projectId: projectAId, code: '测试-勿用-财务楼' } })).toBe(0);
  });
});
