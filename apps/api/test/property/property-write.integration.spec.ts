import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Prisma } from '@prisma/client';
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
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { StubDoorLockGateway } from '../../src/property/ports/door-lock-gateway.stub';
import { PropertyModule } from '../../src/property/property.module';
import { assertNoVacantDays, projectCreateSchema } from '../../src/property/property-write.schemas';
import { PropertyWriteService } from '../../src/property/property-write.service';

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
const stubDoorLockGateway = new StubDoorLockGateway();
const buildingBody = (overrides: Record<string, unknown> = {}) => ({ code: '测试-勿用-新楼', name: '测试-勿用-新楼', floorCount: 28, roomsPerFloor: 8, ...overrides });
const roomBody = (overrides: Record<string, unknown> = {}) => ({ buildingId: buildingAId, floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00', ...overrides });
const VALID_PROJECT_BODY = {
  code: '测试-勿用-NEW-PROJECT',
  name: '测试-勿用-新建项目',
  contractedAreaSqm: '32015.20',
  handoverDate: '2026-12-31',
};

@Module({
  imports: [AuthModule.forRoot(clock), PropertyModule.forRoot({ clock, doorLockGateway: stubDoorLockGateway })],
  controllers: [HealthController],
  providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }],
})
class PropertyWriteAppModule {}

let app: NestFastifyApplication;
let prisma: PrismaService;
let migratorPrisma: PrismaService;
let projectAId: string;
let buildingAId: string;

async function req(method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, opts?: { token?: string; body?: unknown; idempotencyKey?: string }) {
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
  const buildingA = await prisma.building.create({ data: { projectId: projectA.id, code: '15栋', name: '测试-勿用-15栋', floorCount: 28, roomsPerFloor: 8 } });
  buildingAId = buildingA.id;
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

describe('RQ-002 房间创建：POST /projects/:projectId/rooms（room:write + 项目范围 + 幂等）', () => {
  it('单房间 201：缺省房号按 楼栋-两位楼层-两位序号 生成，面积/在采/在租状态默认值正确', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const createdBuilding = await req('POST', `/api/v1/projects/${projectAId}/buildings`, { token, body: buildingBody({ code: '15', name: '测试-勿用-15栋' }), idempotencyKey: randomUUID() });
    expect(createdBuilding.status).toBe(201);
    const building15 = createdBuilding.body.data as { id: string };
    const res = await req('POST', `/api/v1/projects/${projectAId}/rooms`, { token, body: roomBody({ buildingId: building15.id, floor: 1, unitNo: 4, areaSqm: '30.00' }), idempotencyKey: randomUUID() });
    expect(res.status).toBe(201);
    const items = res.body.data as Array<{ roomNumber: string; projectId: string; buildingId: string; areaSqm: string; areaPending: boolean; isFurnishedDecoration: boolean; status: string; readiness: boolean; version: number; layoutType: string }>;
    expect(items).toHaveLength(1);
    const data = items[0];
    expect(data.roomNumber).toBe('15-01-04');
    expect(data).toMatchObject({
      projectId: projectAId, buildingId: building15.id, layoutType: 'TWO_BEDROOM', areaSqm: '30.00',
      areaPending: true, isFurnishedDecoration: true, status: 'UNCLEARED', readiness: false, version: 0,
    });
    expect(await prisma.room.count({ where: { projectId: projectAId } })).toBe(1);
  });

  it('批量信封 201：一次创建多间，显式 roomNumber 保留、其余按默认规则补零', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const body = {
      buildingId: buildingAId,
      rooms: [
        { floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' },
        { floor: 8, unitNo: 10, layoutType: 'THREE_BEDROOM', areaSqm: '40.50', roomNumber: '测试-勿用-A-810', areaPending: false, isFurnishedDecoration: false },
      ],
    };
    const res = await req('POST', `/api/v1/projects/${projectAId}/rooms`, { token, body, idempotencyKey: randomUUID() });
    expect(res.status).toBe(201);
    const items = res.body.data as Array<{ roomNumber: string; areaSqm: string; areaPending: boolean; isFurnishedDecoration: boolean }>;
    expect(items).toHaveLength(2);
    expect(items.map((item) => item.roomNumber)).toEqual(['15栋-01-01', '测试-勿用-A-810']);
    expect(items[1]).toMatchObject({ areaSqm: '40.50', areaPending: false, isFurnishedDecoration: false });
    expect(await prisma.room.count({ where: { buildingId: buildingAId } })).toBe(2);
  });

  it('幂等键缺失/过短 400 且零写入；同键重放返回同一批房间；同键异载荷 409 IDEMPOTENCY_KEY_CONFLICT', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const missing = await req('POST', `/api/v1/projects/${projectAId}/rooms`, { token, body: roomBody() });
    expect(missing.status).toBe(400);
    expect(missing.body.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const tooShort = await req('POST', `/api/v1/projects/${projectAId}/rooms`, { token, body: roomBody(), idempotencyKey: 'short-key' });
    expect(tooShort.status).toBe(400);
    expect(tooShort.body.error?.code).toBe('IDEMPOTENCY_KEY_TOO_SHORT');
    expect(await prisma.room.count({ where: { projectId: projectAId } })).toBe(0);
    const key = randomUUID();
    const first = await req('POST', `/api/v1/projects/${projectAId}/rooms`, { token, body: roomBody(), idempotencyKey: key });
    expect(first.status).toBe(201);
    const firstId = (first.body.data as Array<{ id: string }>)[0].id;
    const replay = await req('POST', `/api/v1/projects/${projectAId}/rooms`, { token, body: roomBody(), idempotencyKey: key });
    expect(replay.status).toBe(201);
    expect((replay.body.data as Array<{ id: string }>)[0].id).toBe(firstId);
    expect(await prisma.room.count({ where: { projectId: projectAId } })).toBe(1);
    const conflict = await req('POST', `/api/v1/projects/${projectAId}/rooms`, { token, body: roomBody({ areaSqm: '26.00' }), idempotencyKey: key });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error?.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });

  it('重复房号与重复楼层/序号 409 ROOM_NUMBER_DUPLICATED 且零新增；跨项目楼栋 403；不存在楼栋 404', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const first = await req('POST', `/api/v1/projects/${projectAId}/rooms`, { token, body: roomBody({ roomNumber: '测试-勿用-DUP-01' }), idempotencyKey: randomUUID() });
    expect(first.status).toBe(201);
    const duplicateNumber = await req('POST', `/api/v1/projects/${projectAId}/rooms`, { token, body: roomBody({ floor: 2, unitNo: 2, roomNumber: '测试-勿用-DUP-01' }), idempotencyKey: randomUUID() });
    expect(duplicateNumber.status).toBe(409);
    expect(duplicateNumber.body.error?.code).toBe('ROOM_NUMBER_DUPLICATED');
    const second = await req('POST', `/api/v1/projects/${projectAId}/rooms`, { token, body: roomBody({ floor: 3, unitNo: 3 }), idempotencyKey: randomUUID() });
    expect(second.status).toBe(201);
    const duplicateSlot = await req('POST', `/api/v1/projects/${projectAId}/rooms`, { token, body: roomBody({ floor: 3, unitNo: 3, roomNumber: '测试-勿用-OTHER' }), idempotencyKey: randomUUID() });
    expect(duplicateSlot.status).toBe(409);
    expect(duplicateSlot.body.error?.code).toBe('ROOM_NUMBER_DUPLICATED');
    expect(await prisma.room.count({ where: { projectId: projectAId } })).toBe(2);
    const projectB = await prisma.project.create({ data: { code: `测试-勿用-PB-${randomUUID().slice(0, 8)}`, name: '测试-勿用-项目B', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } });
    const buildingB = await prisma.building.create({ data: { projectId: projectB.id, code: '16栋', name: '测试-勿用-16栋', floorCount: 28, roomsPerFloor: 8 } });
    const crossProject = await req('POST', `/api/v1/projects/${projectAId}/rooms`, { token, body: roomBody({ buildingId: buildingB.id }), idempotencyKey: randomUUID() });
    expect(crossProject.status).toBe(403);
    expect(crossProject.body.error?.code).toBe('AUTH_FORBIDDEN');
    expect(crossProject.body.data).toBeUndefined();
    const missingBuilding = await req('POST', `/api/v1/projects/${projectAId}/rooms`, { token, body: roomBody({ buildingId: randomUUID() }), idempotencyKey: randomUUID() });
    expect(missingBuilding.status).toBe(404);
    expect(missingBuilding.body.error?.code).toBe('BUILDING_NOT_FOUND');
    expect(await prisma.room.count({ where: { projectId: projectB.id } })).toBe(0);
  });

  it('vacantDays/vacant_days 载荷 400 VACANT_DAYS_READONLY；非法布局/楼层/面积数字 400 VALIDATION_ERROR', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    for (const payload of [roomBody({ vacantDays: 3 }), { buildingId: buildingAId, rooms: [{ floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00', vacant_days: 3 }] }]) {
      const res = await req('POST', `/api/v1/projects/${projectAId}/rooms`, { token, body: payload, idempotencyKey: randomUUID() });
      expect(res.status).toBe(400);
      expect(res.body.error?.code).toBe('VACANT_DAYS_READONLY');
    }
    for (const payload of [roomBody({ layoutType: 'STUDIO' }), roomBody({ floor: 0 }), roomBody({ areaSqm: 25 })]) {
      const res = await req('POST', `/api/v1/projects/${projectAId}/rooms`, { token, body: payload, idempotencyKey: randomUUID() });
      expect(res.status).toBe(400);
      expect(res.body.error?.code).toBe('VALIDATION_ERROR');
    }
    expect(await prisma.room.count({ where: { projectId: projectAId } })).toBe(0);
  });

  it('FINANCE 角色（room:write=DENY）创建房间 403 AUTH_FORBIDDEN 且零写入', async () => {
    const financeToken = await createAndLogin(['FINANCE'], [], 'ALL_PROJECTS');
    const res = await req('POST', `/api/v1/projects/${projectAId}/rooms`, { token: financeToken, body: roomBody(), idempotencyKey: randomUUID() });
    expect(res.status).toBe(403);
    expect(res.body.error?.code).toBe('AUTH_FORBIDDEN');
    expect(await prisma.room.count({ where: { projectId: projectAId } })).toBe(0);
  });
});

describe('RQ-002 房间更新：PATCH /rooms/:roomId（room:write + 项目范围 + 幂等 + version CAS）', () => {
  let seedUnitNo = 0;
  const seedRoom = async () => {
    seedUnitNo = (seedUnitNo % 99) + 1;
    return prisma.room.create({
      data: {
        projectId: projectAId,
        buildingId: buildingAId,
        roomNumber: `测试-勿用-PATCH-${randomUUID().slice(0, 8)}`,
        floor: 1,
        unitNo: seedUnitNo,
        layoutType: 'TWO_BEDROOM',
        areaSqm: '25.00',
      },
    });
  };

  it('200 更新面积/在采/装修字段：version 0→1，房号与楼层序号保持不可变，只读 vacantDays 仍返回', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const room = await seedRoom();
    const res = await req('PATCH', `/api/v1/rooms/${room.id}`, {
      token,
      body: { expectedVersion: 0, areaSqm: '30.50', areaPending: false, isFurnishedDecoration: false },
      idempotencyKey: randomUUID(),
    });
    expect(res.status).toBe(200);
    const data = res.body.data as {
      id: string; roomNumber: string; floor: number; unitNo: number; areaSqm: string;
      areaPending: boolean; isFurnishedDecoration: boolean; version: number; vacantDays: number; today: string;
    };
    expect(data).toMatchObject({
      id: room.id,
      roomNumber: room.roomNumber,
      floor: 1,
      unitNo: room.unitNo,
      areaSqm: '30.50',
      areaPending: false,
      isFurnishedDecoration: false,
      version: 1,
      vacantDays: 0,
      today: '2026-12-08',
    });
    const stored = await prisma.room.findUniqueOrThrow({ where: { id: room.id } });
    expect(stored.version).toBe(1);
    expect(stored.areaSqm.toString()).toBe('30.5');
    expect(stored.roomNumber).toBe(room.roomNumber);
  });

  it('幂等键缺失/过短 400 且零写入；同键重放返回同一房间且版本不重复自增；同键异载荷 409 IDEMPOTENCY_KEY_CONFLICT', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const room = await seedRoom();
    const missing = await req('PATCH', `/api/v1/rooms/${room.id}`, { token, body: { expectedVersion: 0, areaSqm: '26.00' } });
    expect(missing.status).toBe(400);
    expect(missing.body.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const tooShort = await req('PATCH', `/api/v1/rooms/${room.id}`, { token, body: { expectedVersion: 0, areaSqm: '26.00' }, idempotencyKey: 'short-key' });
    expect(tooShort.status).toBe(400);
    expect(tooShort.body.error?.code).toBe('IDEMPOTENCY_KEY_TOO_SHORT');
    expect((await prisma.room.findUniqueOrThrow({ where: { id: room.id } })).version).toBe(0);
    const key = randomUUID();
    const first = await req('PATCH', `/api/v1/rooms/${room.id}`, { token, body: { expectedVersion: 0, areaSqm: '26.00' }, idempotencyKey: key });
    expect(first.status).toBe(200);
    const replay = await req('PATCH', `/api/v1/rooms/${room.id}`, { token, body: { expectedVersion: 0, areaSqm: '26.00' }, idempotencyKey: key });
    expect(replay.status).toBe(200);
    expect((replay.body.data as { id: string }).id).toBe(room.id);
    expect((await prisma.room.findUniqueOrThrow({ where: { id: room.id } })).version).toBe(1);
    const conflict = await req('PATCH', `/api/v1/rooms/${room.id}`, { token, body: { expectedVersion: 0, areaSqm: '27.00' }, idempotencyKey: key });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error?.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });

  it('expectedVersion 陈旧 409 VERSION_CONFLICT 且零变更', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const room = await seedRoom();
    const first = await req('PATCH', `/api/v1/rooms/${room.id}`, { token, body: { expectedVersion: 0, areaSqm: '31.00' }, idempotencyKey: randomUUID() });
    expect(first.status).toBe(200);
    const stale = await req('PATCH', `/api/v1/rooms/${room.id}`, { token, body: { expectedVersion: 0, areaSqm: '32.00' }, idempotencyKey: randomUUID() });
    expect(stale.status).toBe(409);
    expect(stale.body.error?.code).toBe('VERSION_CONFLICT');
    const stored = await prisma.room.findUniqueOrThrow({ where: { id: room.id } });
    expect(stored.version).toBe(1);
    expect(stored.areaSqm.toString()).toBe('31');
  });

  it('roomNumber 409 ROOM_NUMBER_IMMUTABLE；vacantDays 400 VACANT_DAYS_READONLY；缺 expectedVersion/空更新/非法面积 400 VALIDATION_ERROR', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const room = await seedRoom();
    const immutable = await req('PATCH', `/api/v1/rooms/${room.id}`, { token, body: { expectedVersion: 0, roomNumber: '测试-勿用-改号' }, idempotencyKey: randomUUID() });
    expect(immutable.status).toBe(409);
    expect(immutable.body.error?.code).toBe('ROOM_NUMBER_IMMUTABLE');
    for (const payload of [{ expectedVersion: 0, vacantDays: 3 }, { expectedVersion: 0, meta: { vacant_days: 3 } }]) {
      const res = await req('PATCH', `/api/v1/rooms/${room.id}`, { token, body: payload, idempotencyKey: randomUUID() });
      expect(res.status).toBe(400);
      expect(res.body.error?.code).toBe('VACANT_DAYS_READONLY');
    }
    for (const payload of [
      { areaSqm: '26.00' },
      { expectedVersion: 0 },
      { expectedVersion: 0, areaSqm: 26 },
      { expectedVersion: -1, areaSqm: '26.00' },
      { expectedVersion: 0, areaSqm: '26.00', unknownField: true },
    ]) {
      const res = await req('PATCH', `/api/v1/rooms/${room.id}`, { token, body: payload, idempotencyKey: randomUUID() });
      expect(res.status).toBe(400);
      expect(res.body.error?.code).toBe('VALIDATION_ERROR');
    }
    const stored = await prisma.room.findUniqueOrThrow({ where: { id: room.id } });
    expect(stored.version).toBe(0);
    expect(stored.roomNumber).toBe(room.roomNumber);
  });

  it('并发同 expectedVersion：advisory lock + CAS 串行化，一成一败（409 VERSION_CONFLICT）且版本只加一次', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const room = await seedRoom();
    const body = { expectedVersion: 0, areaSqm: '28.00' };
    const [first, second] = await Promise.all([
      req('PATCH', `/api/v1/rooms/${room.id}`, { token, body, idempotencyKey: randomUUID() }),
      req('PATCH', `/api/v1/rooms/${room.id}`, { token, body, idempotencyKey: randomUUID() }),
    ]);
    expect([first.status, second.status].sort((left, right) => left - right)).toEqual([200, 409]);
    const failed = first.status === 409 ? first : second;
    expect(failed.body.error?.code).toBe('VERSION_CONFLICT');
    expect((await prisma.room.findUniqueOrThrow({ where: { id: room.id } })).version).toBe(1);
  });

  it('跨项目房间与不存在房间统一 403 AUTH_FORBIDDEN；FINANCE（room:write=DENY）403 且零写入', async () => {
    const projectB = await prisma.project.create({ data: { code: `测试-勿用-PB-${randomUUID().slice(0, 8)}`, name: '测试-勿用-项目B', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } });
    const buildingB = await prisma.building.create({ data: { projectId: projectB.id, code: '16栋', name: '测试-勿用-16栋', floorCount: 28, roomsPerFloor: 8 } });
    const roomB = await prisma.room.create({ data: { projectId: projectB.id, buildingId: buildingB.id, roomNumber: '测试-勿用-B-01', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' } });
    const assignedToken = await createAndLogin(['LEASING'], [projectAId], 'ASSIGNED_PROJECTS');
    for (const roomId of [roomB.id, randomUUID()]) {
      const res = await req('PATCH', `/api/v1/rooms/${roomId}`, { token: assignedToken, body: { expectedVersion: 0, areaSqm: '26.00' }, idempotencyKey: randomUUID() });
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe('AUTH_FORBIDDEN');
      expect(res.body.data).toBeUndefined();
    }
    const financeToken = await createAndLogin(['FINANCE'], [], 'ALL_PROJECTS');
    const finance = await req('PATCH', `/api/v1/rooms/${roomB.id}`, { token: financeToken, body: { expectedVersion: 0, areaSqm: '26.00' }, idempotencyKey: randomUUID() });
    expect(finance.status).toBe(403);
    expect(finance.body.error?.code).toBe('AUTH_FORBIDDEN');
    const storedB = await prisma.room.findUniqueOrThrow({ where: { id: roomB.id } });
    expect(storedB.version).toBe(0);
    expect(storedB.areaSqm.toString()).toBe('25');
  });
});

describe('RQ-002 家具家电清单与配完准入（§4.3、§7 AC-2）', () => {
  let furnitureRoomId = '';

  const furnitureItems = (pendingCount: number) =>
    ['床', '衣柜', '书桌', '椅子', '沙发', '茶几', '电视', '冰箱', '洗衣机', '空调', '热水器', '油烟机', '燃气灶', '窗帘', '灯具'].map((label, index) => ({
      name: `测试-勿用-${label}`,
      category: index % 2 === 0 ? 'FURNITURE' : 'APPLIANCE',
      quantity: 1,
      status: index < pendingCount ? 'PENDING' : 'CONFIGURED',
      ...(index === 0 ? { brandModel: '测试-勿用-品牌', referenceValue: '1200.50', note: '测试-勿用-样稿' } : {}),
    }));

  const putFurniture = async (token: string, body: unknown, idempotencyKey: string | undefined = randomUUID()) =>
    req('PUT', `/api/v1/rooms/${furnitureRoomId}/furniture-items`, { token, body, idempotencyKey });

  beforeEach(async () => {
    const room = await prisma.room.create({
      data: { projectId: projectAId, buildingId: buildingAId, roomNumber: `测试-勿用-FURN-${randomUUID().slice(0, 8)}`, floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' },
    });
    furnitureRoomId = room.id;
  });

  it('空清单 400 FURNITURE_LIST_EMPTY 且零写入', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const empty = await putFurniture(token, { items: [], expectedVersion: 0 });
    expect(empty.status).toBe(400);
    expect(empty.body.error?.code).toBe('FURNITURE_LIST_EMPTY');
    expect(await prisma.roomFurnitureItem.count({ where: { roomId: furnitureRoomId } })).toBe(0);
    const stored = await prisma.room.findUniqueOrThrow({ where: { id: furnitureRoomId } });
    expect(stored.furnitureVersion).toBe(0);
    expect(stored.version).toBe(0);
  });

  it('15 项缺 3 项：readiness=false、missingCount=3，审计与保存同事务落库', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const put = await putFurniture(token, { items: furnitureItems(3), expectedVersion: 0 });
    expect(put.status).toBe(200);
    const payload = put.body.data as { status: string; readiness: boolean; missingCount: number; furnitureVersion: number; isDraftSample: boolean; items: unknown[]; version: number };
    expect(payload.status).toBe('UNCLEARED');
    expect(payload.readiness).toBe(false);
    expect(payload.missingCount).toBe(3);
    expect(payload.furnitureVersion).toBe(1);
    expect(payload.isDraftSample).toBe(true);
    expect(payload.items).toHaveLength(15);
    expect(payload.version).toBe(1);
    expect(await prisma.roomFurnitureItem.count({ where: { roomId: furnitureRoomId } })).toBe(15);
    const audits = await prisma.auditLog.findMany({ where: { resourceId: furnitureRoomId } });
    expect(audits).toHaveLength(1);
    expect(audits[0].actionCode).toBe('room:furniture_update');
    expect(audits[0].resourceType).toBe('ROOM');
    expect(audits[0].projectId).toBe(projectAId);
    expect(audits[0].amountBefore).toBeNull();
    const after = audits[0].afterSnapshot as { missingCount: number; itemCount: number };
    expect(after.missingCount).toBe(3);
    expect(after.itemCount).toBe(15);
  });

  it('全配完 readiness=true 即可放行；已就绪 AVAILABLE 房新增未配项回退 readiness 并联动房态 UNCLEARED（room:status_change 审计）', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    await prisma.room.update({ where: { id: furnitureRoomId }, data: { status: 'AVAILABLE', readiness: true } });
    const ready = await putFurniture(token, { items: furnitureItems(0), expectedVersion: 0 });
    expect(ready.status).toBe(200);
    const readyData = ready.body.data as { status: string; readiness: boolean; missingCount: number; version: number };
    expect(readyData.status).toBe('AVAILABLE');
    expect(readyData.readiness).toBe(true);
    expect(readyData.missingCount).toBe(0);
    expect(readyData.version).toBe(1);
    const rollback = await putFurniture(token, { items: furnitureItems(1), expectedVersion: 1 });
    expect(rollback.status).toBe(200);
    const rollbackData = rollback.body.data as { status: string; readiness: boolean; version: number };
    expect(rollbackData.status).toBe('UNCLEARED');
    expect(rollbackData.readiness).toBe(false);
    expect(rollbackData.version).toBe(2);
    const stored = await prisma.room.findUniqueOrThrow({ where: { id: furnitureRoomId } });
    expect(stored.status).toBe('UNCLEARED');
    expect(stored.readiness).toBe(false);
    expect(stored.version).toBe(2);
    const statusAudits = await prisma.auditLog.findMany({ where: { resourceId: furnitureRoomId, actionCode: 'room:status_change' } });
    expect(statusAudits).toHaveLength(1);
    const after = statusAudits[0].afterSnapshot as { status: string; reason: string };
    expect(after.status).toBe('UNCLEARED');
    expect(after.reason).toBe('FURNITURE_READINESS_ROLLBACK');
  });

  it('幂等键缺失/过短 400 零写入；同键重放不重复递增；同键异载荷 409 IDEMPOTENCY_KEY_CONFLICT', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const body = { items: furnitureItems(0), expectedVersion: 0 };
    const missing = await req('PUT', `/api/v1/rooms/${furnitureRoomId}/furniture-items`, { token, body });
    expect(missing.status).toBe(400);
    expect(missing.body.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const tooShort = await putFurniture(token, body, 'short-key');
    expect(tooShort.status).toBe(400);
    expect(tooShort.body.error?.code).toBe('IDEMPOTENCY_KEY_TOO_SHORT');
    expect(await prisma.roomFurnitureItem.count({ where: { roomId: furnitureRoomId } })).toBe(0);
    const key = randomUUID();
    const first = await putFurniture(token, body, key);
    expect(first.status).toBe(200);
    const replay = await putFurniture(token, body, key);
    expect(replay.status).toBe(200);
    const stored = await prisma.room.findUniqueOrThrow({ where: { id: furnitureRoomId } });
    expect(stored.furnitureVersion).toBe(1);
    expect(stored.version).toBe(1);
    const conflict = await putFurniture(token, { items: furnitureItems(1), expectedVersion: 0 }, key);
    expect(conflict.status).toBe(409);
    expect(conflict.body.error?.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });

  it('quantity=0 400、重名 409、OCCUPIED 房 409 锁定、陈旧 expectedVersion 409 VERSION_CONFLICT、非法载荷 400', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const quantity = await putFurniture(token, { items: [{ name: '测试-勿用-床', category: 'FURNITURE', quantity: 0, status: 'CONFIGURED' }], expectedVersion: 0 });
    expect(quantity.status).toBe(400);
    expect(quantity.body.error?.code).toBe('FURNITURE_QUANTITY_INVALID');
    const duplicated = await putFurniture(token, { items: [{ name: '测试-勿用-床', category: 'FURNITURE', quantity: 1, status: 'CONFIGURED' }, { name: '测试-勿用-床', category: 'APPLIANCE', quantity: 1, status: 'CONFIGURED' }], expectedVersion: 0 });
    expect(duplicated.status).toBe(409);
    expect(duplicated.body.error?.code).toBe('FURNITURE_ITEM_DUPLICATED');
    const first = await putFurniture(token, { items: furnitureItems(0), expectedVersion: 0 });
    expect(first.status).toBe(200);
    const stale = await putFurniture(token, { items: furnitureItems(1), expectedVersion: 0 });
    expect(stale.status).toBe(409);
    expect(stale.body.error?.code).toBe('VERSION_CONFLICT');
    await prisma.room.update({ where: { id: furnitureRoomId }, data: { status: 'OCCUPIED' } });
    const locked = await putFurniture(token, { items: furnitureItems(0), expectedVersion: 1 });
    expect(locked.status).toBe(409);
    expect(locked.body.error?.code).toBe('ROOM_OCCUPIED_FURNITURE_LOCKED');
    for (const payload of [
      { items: [{ name: '测试-勿用-床', category: 'FURNITURE', quantity: 1, status: 'CONFIGURED', referenceValue: 1200.5 }], expectedVersion: 1 },
      { items: furnitureItems(0), expectedVersion: 1, unknownField: true },
    ]) {
      const res = await putFurniture(token, payload);
      expect(res.status).toBe(400);
      expect(res.body.error?.code).toBe('VALIDATION_ERROR');
    }
  });

  it('跨项目/不存在房间统一 403 AUTH_FORBIDDEN；FINANCE 403；未认证 401；vacantDays 400 且零写入', async () => {
    const projectB = await prisma.project.create({ data: { code: `测试-勿用-PB-${randomUUID().slice(0, 8)}`, name: '测试-勿用-项目B', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } });
    const buildingB = await prisma.building.create({ data: { projectId: projectB.id, code: '16栋', name: '测试-勿用-16栋', floorCount: 28, roomsPerFloor: 8 } });
    const roomB = await prisma.room.create({ data: { projectId: projectB.id, buildingId: buildingB.id, roomNumber: '测试-勿用-B-01', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' } });
    const assignedToken = await createAndLogin(['LEASING'], [projectAId], 'ASSIGNED_PROJECTS');
    for (const roomId of [roomB.id, randomUUID()]) {
      const put = await req('PUT', `/api/v1/rooms/${roomId}/furniture-items`, { token: assignedToken, body: { items: furnitureItems(0), expectedVersion: 0 }, idempotencyKey: randomUUID() });
      expect(put.status).toBe(403);
      expect(put.body.error?.code).toBe('AUTH_FORBIDDEN');
      expect(put.body.data).toBeUndefined();
    }
    const financeToken = await createAndLogin(['FINANCE'], [], 'ALL_PROJECTS');
    const finance = await req('PUT', `/api/v1/rooms/${furnitureRoomId}/furniture-items`, { token: financeToken, body: { items: furnitureItems(0), expectedVersion: 0 }, idempotencyKey: randomUUID() });
    expect(finance.status).toBe(403);
    expect(finance.body.error?.code).toBe('AUTH_FORBIDDEN');
    const unauth = await req('PUT', `/api/v1/rooms/${furnitureRoomId}/furniture-items`, { body: { items: furnitureItems(0), expectedVersion: 0 }, idempotencyKey: randomUUID() });
    expect(unauth.status).toBe(401);
    expect(unauth.body.error?.code).toBe('AUTH_UNAUTHORIZED');
    const leasing = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    for (const payload of [{ items: furnitureItems(0), expectedVersion: 0, vacantDays: 3 }, { items: furnitureItems(0), expectedVersion: 0, meta: { vacant_days: 3 } }]) {
      const res = await req('PUT', `/api/v1/rooms/${furnitureRoomId}/furniture-items`, { token: leasing, body: payload, idempotencyKey: randomUUID() });
      expect(res.status).toBe(400);
      expect(res.body.error?.code).toBe('VACANT_DAYS_READONLY');
    }
    expect(await prisma.roomFurnitureItem.count({ where: { roomId: roomB.id } })).toBe(0);
    expect(await prisma.roomFurnitureItem.count({ where: { roomId: furnitureRoomId } })).toBe(0);
    const storedB = await prisma.room.findUniqueOrThrow({ where: { id: roomB.id } });
    expect(storedB.version).toBe(0);
  });
});

describe('RQ-002 房间配完准入只读查询（§6.2 GET /rooms/:roomId/readiness）', () => {
  let readinessRoomId = '';

  const readinessItems = (pendingCount: number) =>
    ['床', '衣柜', '书桌', '椅子', '沙发', '茶几', '电视', '冰箱', '洗衣机', '空调', '热水器', '油烟机', '燃气灶', '窗帘', '灯具'].map((label, index) => ({
      name: `测试-勿用-${label}`,
      category: index % 2 === 0 ? ('FURNITURE' as const) : ('APPLIANCE' as const),
      quantity: 1,
      status: index < pendingCount ? ('PENDING' as const) : ('CONFIGURED' as const),
    }));

  const seedFurniture = async (pendingCount: number) => {
    await prisma.roomFurnitureItem.createMany({
      data: readinessItems(pendingCount).map((item) => ({ ...item, projectId: projectAId, roomId: readinessRoomId })),
    });
  };

  const getReadiness = async (roomId: string, token?: string) => req('GET', `/api/v1/rooms/${roomId}/readiness`, { token });

  beforeEach(async () => {
    const room = await prisma.room.create({
      data: { projectId: projectAId, buildingId: buildingAId, roomNumber: `测试-勿用-READY-${randomUUID().slice(0, 8)}`, floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' },
    });
    readinessRoomId = room.id;
  });

  it('空清单返回 readiness=false 且 blockReason=FURNITURE_LIST_EMPTY', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const res = await getReadiness(readinessRoomId, token);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ roomId: readinessRoomId, readiness: false, missingCount: 0, blockReason: 'FURNITURE_LIST_EMPTY' });
  });

  it('缺 3 项返回 ROOM_NOT_READY/missingCount=3；全部配完返回 readiness=true 且 blockReason=null', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    await seedFurniture(3);
    const missing = await getReadiness(readinessRoomId, token);
    expect(missing.status).toBe(200);
    expect(missing.body.data).toEqual({ roomId: readinessRoomId, readiness: false, missingCount: 3, blockReason: 'ROOM_NOT_READY' });
    await prisma.roomFurnitureItem.updateMany({ where: { roomId: readinessRoomId }, data: { status: 'CONFIGURED' } });
    const ready = await getReadiness(readinessRoomId, token);
    expect(ready.body.data).toEqual({ roomId: readinessRoomId, readiness: true, missingCount: 0, blockReason: null });
  });

  it('只读查询不改变房态/版本/清单', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    await seedFurniture(1);
    const before = await prisma.room.findUniqueOrThrow({ where: { id: readinessRoomId } });
    await getReadiness(readinessRoomId, token);
    const after = await prisma.room.findUniqueOrThrow({ where: { id: readinessRoomId } });
    expect(after.status).toBe(before.status);
    expect(after.version).toBe(before.version);
    expect(after.furnitureVersion).toBe(before.furnitureVersion);
    expect(await prisma.roomFurnitureItem.count({ where: { roomId: readinessRoomId } })).toBe(15);
  });

  it('跨项目/不存在房间 403 AUTH_FORBIDDEN；未认证 401；FINANCE（room:read ALLOW）可读', async () => {
    const projectB = await prisma.project.create({ data: { code: `测试-勿用-PBR-${randomUUID().slice(0, 8)}`, name: '测试-勿用-项目B', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } });
    const buildingB = await prisma.building.create({ data: { projectId: projectB.id, code: '16栋', name: '测试-勿用-16栋', floorCount: 28, roomsPerFloor: 8 } });
    const roomB = await prisma.room.create({ data: { projectId: projectB.id, buildingId: buildingB.id, roomNumber: '测试-勿用-BR-01', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' } });
    const assignedToken = await createAndLogin(['LEASING'], [projectAId], 'ASSIGNED_PROJECTS');
    for (const roomId of [roomB.id, randomUUID()]) {
      const res = await getReadiness(roomId, assignedToken);
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe('AUTH_FORBIDDEN');
      expect(res.body.data).toBeUndefined();
    }
    const unauth = await getReadiness(readinessRoomId);
    expect(unauth.status).toBe(401);
    expect(unauth.body.error?.code).toBe('AUTH_UNAUTHORIZED');
    const financeToken = await createAndLogin(['FINANCE'], [], 'ALL_PROJECTS');
    const finance = await getReadiness(readinessRoomId, financeToken);
    expect(finance.status).toBe(200);
    expect(finance.body.data).toEqual({ roomId: readinessRoomId, readiness: false, missingCount: 0, blockReason: 'FURNITURE_LIST_EMPTY' });
  });
});

describe('RQ-002 宽带缴费方式与开通/停用/注销（§4.4、§6.2、§7 AC-3）', () => {
  let broadbandRoomId = '';

  const broadbandAction = async (token: string | undefined, body: unknown, idempotencyKey: string | undefined = randomUUID()) =>
    req('POST', `/api/v1/rooms/${broadbandRoomId}/broadband/actions`, { token, body, idempotencyKey });

  beforeEach(async () => {
    const room = await prisma.room.create({
      data: { projectId: projectAId, buildingId: buildingAId, roomNumber: `测试-勿用-BB-${randomUUID().slice(0, 8)}`, floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' },
    });
    broadbandRoomId = room.id;
  });

  it('OPEN 缺缴费方式 400 BROADBAND_PAYMENT_METHOD_REQUIRED 且零写入', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const res = await broadbandAction(token, { action: 'OPEN', expectedVersion: 0 });
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe('BROADBAND_PAYMENT_METHOD_REQUIRED');
    expect(await prisma.roomBroadbandEvent.count({ where: { roomId: broadbandRoomId } })).toBe(0);
    const stored = await prisma.room.findUniqueOrThrow({ where: { id: broadbandRoomId } });
    expect(stored.broadbandStatus).toBe('NOT_OPENED');
    expect(stored.version).toBe(0);
  });

  it('OPEN/SUSPEND/OPEN/CANCEL/OPEN 全链路：状态与缴费方式正确、事件与审计同事务留痕、版本递增', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const open = await broadbandAction(token, { action: 'OPEN', paymentMethod: 'UNIFIED', accountNo: '测试-勿用-宽带-01', remark: '测试-勿用-开通', expectedVersion: 0 });
    expect(open.status).toBe(200);
    expect(open.body.data).toMatchObject({ roomId: broadbandRoomId, broadbandStatus: 'ACTIVE', paymentMethod: 'UNIFIED', version: 1 });
    const suspend = await broadbandAction(token, { action: 'SUSPEND', expectedVersion: 1 });
    expect(suspend.body.data).toMatchObject({ broadbandStatus: 'SUSPENDED', paymentMethod: 'UNIFIED', version: 2 });
    const resume = await broadbandAction(token, { action: 'OPEN', paymentMethod: 'TENANT_SELF', expectedVersion: 2 });
    expect(resume.body.data).toMatchObject({ broadbandStatus: 'ACTIVE', paymentMethod: 'TENANT_SELF', version: 3 });
    const cancel = await broadbandAction(token, { action: 'CANCEL', expectedVersion: 3 });
    expect(cancel.body.data).toMatchObject({ broadbandStatus: 'CANCELLED', paymentMethod: 'TENANT_SELF', version: 4 });
    const reopen = await broadbandAction(token, { action: 'OPEN', paymentMethod: 'UNIFIED', expectedVersion: 4 });
    expect(reopen.body.data).toMatchObject({ broadbandStatus: 'ACTIVE', paymentMethod: 'UNIFIED', version: 5 });
    const stored = await prisma.room.findUniqueOrThrow({ where: { id: broadbandRoomId } });
    expect(stored.broadbandStatus).toBe('ACTIVE');
    expect(stored.broadbandPaymentMethod).toBe('UNIFIED');
    expect(stored.version).toBe(5);
    const events = await prisma.roomBroadbandEvent.findMany({ where: { roomId: broadbandRoomId }, orderBy: { operatedAt: 'asc' } });
    expect(events).toHaveLength(5);
    expect(events.map((event) => event.action)).toEqual(['OPEN', 'SUSPEND', 'OPEN', 'CANCEL', 'OPEN']);
    expect(events[0].paymentMethod).toBe('UNIFIED');
    expect(events[0].accountNo).toBe('测试-勿用-宽带-01');
    expect(events[0].remark).toBe('测试-勿用-开通');
    expect(events[0].operatedAt).toBeInstanceOf(Date);
    const audits = await prisma.auditLog.findMany({ where: { resourceId: broadbandRoomId, actionCode: 'room:broadband_update' } });
    expect(audits).toHaveLength(5);
    expect(audits[0].resourceType).toBe('ROOM');
    expect(audits[0].projectId).toBe(projectAId);
    expect(audits[0].amountBefore).toBeNull();
    const after = audits[0].afterSnapshot as { broadbandStatus: string; paymentMethod: string };
    expect(after).toEqual({ broadbandStatus: 'ACTIVE', paymentMethod: 'UNIFIED' });
  });

  it('ACTIVE 重复 OPEN 409 BROADBAND_ALREADY_ACTIVE；NOT_OPENED 停用/注销、SUSPENDED 重复停用均 409 TRANSITION_INVALID', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    for (const body of [{ action: 'SUSPEND', expectedVersion: 0 }, { action: 'CANCEL', expectedVersion: 0 }]) {
      const res = await broadbandAction(token, body);
      expect(res.status).toBe(409);
      expect(res.body.error?.code).toBe('BROADBAND_STATUS_TRANSITION_INVALID');
    }
    const open = await broadbandAction(token, { action: 'OPEN', paymentMethod: 'UNIFIED', expectedVersion: 0 });
    expect(open.status).toBe(200);
    const duplicateOpen = await broadbandAction(token, { action: 'OPEN', paymentMethod: 'TENANT_SELF', expectedVersion: 1 });
    expect(duplicateOpen.status).toBe(409);
    expect(duplicateOpen.body.error?.code).toBe('BROADBAND_ALREADY_ACTIVE');
    const suspend = await broadbandAction(token, { action: 'SUSPEND', expectedVersion: 1 });
    expect(suspend.status).toBe(200);
    const duplicateSuspend = await broadbandAction(token, { action: 'SUSPEND', expectedVersion: 2 });
    expect(duplicateSuspend.status).toBe(409);
    expect(duplicateSuspend.body.error?.code).toBe('BROADBAND_STATUS_TRANSITION_INVALID');
    expect(await prisma.roomBroadbandEvent.count({ where: { roomId: broadbandRoomId } })).toBe(2);
    const stored = await prisma.room.findUniqueOrThrow({ where: { id: broadbandRoomId } });
    expect(stored.broadbandStatus).toBe('SUSPENDED');
    expect(stored.version).toBe(2);
  });

  it('幂等键缺失/过短 400 零写入；同键重放同 eventId 不重复递增；同键异载荷 409 IDEMPOTENCY_KEY_CONFLICT', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const body = { action: 'OPEN', paymentMethod: 'UNIFIED', expectedVersion: 0 };
    const missing = await req('POST', `/api/v1/rooms/${broadbandRoomId}/broadband/actions`, { token, body });
    expect(missing.status).toBe(400);
    expect(missing.body.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const tooShort = await broadbandAction(token, body, 'short-key');
    expect(tooShort.status).toBe(400);
    expect(tooShort.body.error?.code).toBe('IDEMPOTENCY_KEY_TOO_SHORT');
    expect(await prisma.roomBroadbandEvent.count({ where: { roomId: broadbandRoomId } })).toBe(0);
    const key = randomUUID();
    const first = await broadbandAction(token, body, key);
    expect(first.status).toBe(200);
    const replay = await broadbandAction(token, body, key);
    expect(replay.status).toBe(200);
    expect(replay.body.data).toEqual(first.body.data);
    expect(await prisma.roomBroadbandEvent.count({ where: { roomId: broadbandRoomId } })).toBe(1);
    const stored = await prisma.room.findUniqueOrThrow({ where: { id: broadbandRoomId } });
    expect(stored.version).toBe(1);
    const conflict = await broadbandAction(token, { action: 'SUSPEND', expectedVersion: 1 }, key);
    expect(conflict.status).toBe(409);
    expect(conflict.body.error?.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });

  it('陈旧 expectedVersion 409 VERSION_CONFLICT；跨项目/不存在房间 403；FINANCE 403；未认证 401；vacantDays 400', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const open = await broadbandAction(token, { action: 'OPEN', paymentMethod: 'UNIFIED', expectedVersion: 0 });
    expect(open.status).toBe(200);
    const stale = await broadbandAction(token, { action: 'SUSPEND', expectedVersion: 0 });
    expect(stale.status).toBe(409);
    expect(stale.body.error?.code).toBe('VERSION_CONFLICT');
    const projectB = await prisma.project.create({ data: { code: `测试-勿用-PBB-${randomUUID().slice(0, 8)}`, name: '测试-勿用-项目B', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } });
    const buildingB = await prisma.building.create({ data: { projectId: projectB.id, code: '16栋', name: '测试-勿用-16栋', floorCount: 28, roomsPerFloor: 8 } });
    const roomB = await prisma.room.create({ data: { projectId: projectB.id, buildingId: buildingB.id, roomNumber: '测试-勿用-BB-B01', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' } });
    const assignedToken = await createAndLogin(['LEASING'], [projectAId], 'ASSIGNED_PROJECTS');
    for (const roomId of [roomB.id, randomUUID()]) {
      const res = await req('POST', `/api/v1/rooms/${roomId}/broadband/actions`, { token: assignedToken, body: { action: 'OPEN', paymentMethod: 'UNIFIED', expectedVersion: 0 }, idempotencyKey: randomUUID() });
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe('AUTH_FORBIDDEN');
      expect(res.body.data).toBeUndefined();
    }
    const financeToken = await createAndLogin(['FINANCE'], [], 'ALL_PROJECTS');
    const finance = await req('POST', `/api/v1/rooms/${broadbandRoomId}/broadband/actions`, { token: financeToken, body: { action: 'SUSPEND', expectedVersion: 1 }, idempotencyKey: randomUUID() });
    expect(finance.status).toBe(403);
    expect(finance.body.error?.code).toBe('AUTH_FORBIDDEN');
    const unauth = await req('POST', `/api/v1/rooms/${broadbandRoomId}/broadband/actions`, { body: { action: 'SUSPEND', expectedVersion: 1 }, idempotencyKey: randomUUID() });
    expect(unauth.status).toBe(401);
    expect(unauth.body.error?.code).toBe('AUTH_UNAUTHORIZED');
    for (const payload of [{ action: 'SUSPEND', expectedVersion: 1, vacantDays: 3 }, { action: 'SUSPEND', expectedVersion: 1, meta: { vacant_days: 3 } }]) {
      const res = await req('POST', `/api/v1/rooms/${broadbandRoomId}/broadband/actions`, { token, body: payload, idempotencyKey: randomUUID() });
      expect(res.status).toBe(400);
      expect(res.body.error?.code).toBe('VACANT_DAYS_READONLY');
    }
    expect(await prisma.roomBroadbandEvent.count({ where: { roomId: roomB.id } })).toBe(0);
    const storedB = await prisma.room.findUniqueOrThrow({ where: { id: roomB.id } });
    expect(storedB.version).toBe(0);
  });
});

describe('RQ-002 智能门锁开通/收回（§4.4、§6.2、§7 AC-3）', () => {
  let lockRoomId = '';
  let lockStaffId = '';
  const doorLockPayload = (overrides: Record<string, unknown> = {}) => ({ expectedVersion: 0, ...overrides });
  const doorLockRequest = (action: 'grant' | 'revoke', token: string, body: unknown, idempotencyKey: string = randomUUID()) =>
    req('POST', `/api/v1/rooms/${lockRoomId}/door-lock/${action}`, { token, body, idempotencyKey });
  const doorLockService = () => app.get(PropertyWriteService);
  const serviceActor = (): InternalActorContext => ({
    actorType: 'INTERNAL_STAFF',
    staffId: lockStaffId,
    sessionId: '测试-勿用-门锁会话',
    roles: ['LEASING'],
    projectScope: { mode: 'ALL_PROJECTS', projectIds: [] },
    permissions: [],
  });

  beforeEach(async () => {
    const room = await prisma.room.create({
      data: { projectId: projectAId, buildingId: buildingAId, roomNumber: `测试-勿用-LOCK-${randomUUID().slice(0, 8)}`, floor: 2, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' },
    });
    lockRoomId = room.id;
    const suffix = randomUUID().slice(0, 8);
    const staff = await prisma.staffAccount.create({
      data: {
        username: `测试-勿用-door-lock-${suffix}`,
        passwordHash: hashPassword('SgxTestPass!2026'),
        nameCipher: encryptPii('测试-勿用-门锁'),
        nameBlindIndex: `bi-lock-n-${suffix}`,
        phoneCipher: encryptPii('13800138000'),
        phoneBlindIndex: `bi-lock-p-${suffix}`,
        dataScopeMode: 'ALL_PROJECTS',
      },
    });
    lockStaffId = staff.id;
  });

  it('HTTP 入口 fail-closed：四类内部角色与 ASSIGNED 均 403 AUTH_FORBIDDEN，未认证 401，且零写入', async () => {
    for (const role of ['LEASING', 'FINANCE', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER'] as const) {
      const token = await createAndLogin([role], [], 'ALL_PROJECTS');
      for (const action of ['grant', 'revoke'] as const) {
        const res = await doorLockRequest(action, token, doorLockPayload());
        expect(res.status).toBe(403);
        expect(res.body.error?.code).toBe('AUTH_FORBIDDEN');
        expect(res.body.data).toBeUndefined();
      }
    }
    const assignedToken = await createAndLogin(['LEASING'], [projectAId], 'ASSIGNED_PROJECTS');
    const assigned = await doorLockRequest('grant', assignedToken, doorLockPayload());
    expect(assigned.status).toBe(403);
    expect(assigned.body.error?.code).toBe('AUTH_FORBIDDEN');
    const anonymous = await req('POST', `/api/v1/rooms/${lockRoomId}/door-lock/grant`, { body: doorLockPayload(), idempotencyKey: randomUUID() });
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.error?.code).toBe('AUTH_UNAUTHORIZED');
    const stored = await prisma.room.findUniqueOrThrow({ where: { id: lockRoomId }, select: { doorLockStatus: true, version: true } });
    expect(stored.doorLockStatus).toBe('NOT_PROVISIONED');
    expect(stored.version).toBe(0);
    expect(await prisma.roomDoorLockEvent.count({ where: { roomId: lockRoomId } })).toBe(0);
  });

  it('service 直连 GRANT：门锁开通落事件与审计，重复开通 409 LOCK_ALREADY_ACTIVE 零变更', async () => {
    const produced = await doorLockService().doorLockAction(lockRoomId, 'GRANT', doorLockPayload(), randomUUID(), serviceActor(), '测试-勿用-request-lock-grant');
    expect(produced.doorLockStatus).toBe('ACTIVE');
    expect(produced.version).toBe(1);
    const producedGatewayRefId = produced.gatewayRefId as string;
    expect(producedGatewayRefId.startsWith('stub-lock-')).toBe(true);
    const stored = await prisma.room.findUniqueOrThrow({ where: { id: lockRoomId }, select: { doorLockStatus: true, version: true } });
    expect(stored.doorLockStatus).toBe('ACTIVE');
    expect(stored.version).toBe(1);
    const events = await prisma.roomDoorLockEvent.findMany({ where: { roomId: lockRoomId } });
    expect(events).toHaveLength(1);
    expect(events[0].action).toBe('GRANT');
    expect(events[0].gatewayResult).toBe('SUCCESS');
    expect(events[0].gatewayRefId).toBe(produced.gatewayRefId);
    expect(events[0].operatorId).toBe(lockStaffId);
    const audits = await prisma.auditLog.findMany({ where: { resourceId: lockRoomId, actionCode: 'room:lock_grant' } });
    expect(audits).toHaveLength(1);
    expect(audits[0].outcome).toBe('SUCCESS');
    expect(audits[0].projectId).toBe(projectAId);
    await expect(
      doorLockService().doorLockAction(lockRoomId, 'GRANT', doorLockPayload({ expectedVersion: 1 }), randomUUID(), serviceActor(), '测试-勿用-request-lock-grant-2'),
    ).rejects.toMatchObject({ errorCode: 'LOCK_ALREADY_ACTIVE' });
    expect(await prisma.roomDoorLockEvent.count({ where: { roomId: lockRoomId } })).toBe(1);
  });

  it('service 直连 REVOKE：未开通与重复收回均 409 LOCK_ALREADY_REVOKED，收回成功后可重新开通', async () => {
    await expect(
      doorLockService().doorLockAction(lockRoomId, 'REVOKE', doorLockPayload(), randomUUID(), serviceActor(), '测试-勿用-request-lock-revoke-empty'),
    ).rejects.toMatchObject({ errorCode: 'LOCK_ALREADY_REVOKED' });
    await doorLockService().doorLockAction(lockRoomId, 'GRANT', doorLockPayload(), randomUUID(), serviceActor(), '测试-勿用-request-lock-grant-revoke');
    const revoked = await doorLockService().doorLockAction(lockRoomId, 'REVOKE', doorLockPayload({ expectedVersion: 1 }), randomUUID(), serviceActor(), '测试-勿用-request-lock-revoke');
    expect(revoked.doorLockStatus).toBe('REVOKED');
    expect(revoked.version).toBe(2);
    const revokeEvents = await prisma.roomDoorLockEvent.findMany({ where: { roomId: lockRoomId, action: 'REVOKE' } });
    expect(revokeEvents).toHaveLength(1);
    expect(revokeEvents[0].gatewayResult).toBe('SUCCESS');
    await expect(
      doorLockService().doorLockAction(lockRoomId, 'REVOKE', doorLockPayload({ expectedVersion: 2 }), randomUUID(), serviceActor(), '测试-勿用-request-lock-revoke-2'),
    ).rejects.toMatchObject({ errorCode: 'LOCK_ALREADY_REVOKED' });
    const regranted = await doorLockService().doorLockAction(lockRoomId, 'GRANT', doorLockPayload({ expectedVersion: 2 }), randomUUID(), serviceActor(), '测试-勿用-request-lock-grant-3');
    expect(regranted.doorLockStatus).toBe('ACTIVE');
    expect(regranted.version).toBe(3);
  });

  it('网关超时/失败：504 LOCK_GATEWAY_TIMEOUT 与 502 LOCK_GATEWAY_FAILED 均不推进房态与版本，失败事件/审计独立事务落库，同键重试可成功', async () => {
    const retryKey = randomUUID();
    for (const item of [{ outcome: 'TIMEOUT' as const, errorCode: 'LOCK_GATEWAY_TIMEOUT', status: 504 }, { outcome: 'FAILED' as const, errorCode: 'LOCK_GATEWAY_FAILED', status: 502 }]) {
      stubDoorLockGateway.scriptOutcomes(item.outcome);
      let gatewayError: DomainHttpException | null = null;
      try {
        await doorLockService().doorLockAction(lockRoomId, 'GRANT', doorLockPayload(), `${retryKey}-${item.outcome}`, serviceActor(), `测试-勿用-request-lock-gateway-${item.outcome}`);
      } catch (error) {
        expect(error).toBeInstanceOf(DomainHttpException);
        gatewayError = error as DomainHttpException;
      }
      expect(gatewayError?.errorCode).toBe(item.errorCode);
      expect(gatewayError?.getStatus()).toBe(item.status);
      const stored = await prisma.room.findUniqueOrThrow({ where: { id: lockRoomId }, select: { doorLockStatus: true, version: true } });
      expect(stored.doorLockStatus).toBe('NOT_PROVISIONED');
      expect(stored.version).toBe(0);
      const failureEvents = await prisma.roomDoorLockEvent.findMany({ where: { roomId: lockRoomId, gatewayResult: item.outcome } });
      expect(failureEvents).toHaveLength(1);
      expect(failureEvents[0].gatewayRefId).toBeNull();
      expect(failureEvents[0].credentialDigest).toBeNull();
      const failureAudits = await prisma.auditLog.findMany({ where: { resourceId: lockRoomId, actionCode: 'room:lock_grant', reason: item.outcome } });
      expect(failureAudits).toHaveLength(1);
      expect(failureAudits[0].outcome).toBe('FAILURE');
    }
    const retried = await doorLockService().doorLockAction(lockRoomId, 'GRANT', doorLockPayload(), retryKey, serviceActor(), '测试-勿用-request-lock-gateway-retry');
    expect(retried.doorLockStatus).toBe('ACTIVE');
    expect(retried.version).toBe(1);
  });

  it('幂等与 CAS：同键重放同 eventId，同键异载荷 409 IDEMPOTENCY_KEY_CONFLICT，陈旧版本 409 VERSION_CONFLICT，空键 400', async () => {
    const replayKey = randomUUID();
    const first = await doorLockService().doorLockAction(lockRoomId, 'GRANT', doorLockPayload(), replayKey, serviceActor(), '测试-勿用-request-lock-idem-1');
    const replay = await doorLockService().doorLockAction(lockRoomId, 'GRANT', doorLockPayload(), replayKey, serviceActor(), '测试-勿用-request-lock-idem-2');
    expect(replay.eventId).toBe(first.eventId);
    expect(replay.version).toBe(1);
    expect(await prisma.roomDoorLockEvent.count({ where: { roomId: lockRoomId } })).toBe(1);
    await expect(
      doorLockService().doorLockAction(lockRoomId, 'GRANT', doorLockPayload({ remark: '测试-勿用-异载荷' }), replayKey, serviceActor(), '测试-勿用-request-lock-idem-3'),
    ).rejects.toMatchObject({ errorCode: 'IDEMPOTENCY_KEY_CONFLICT' });
    await expect(
      doorLockService().doorLockAction(lockRoomId, 'REVOKE', doorLockPayload({ expectedVersion: 0 }), randomUUID(), serviceActor(), '测试-勿用-request-lock-cas-1'),
    ).rejects.toMatchObject({ errorCode: 'VERSION_CONFLICT' });
    await expect(
      doorLockService().doorLockAction(lockRoomId, 'REVOKE', doorLockPayload({ expectedVersion: 1 }), '', serviceActor(), '测试-勿用-request-lock-cas-2'),
    ).rejects.toMatchObject({ errorCode: 'IDEMPOTENCY_KEY_REQUIRED' });
    await expect(
      doorLockService().doorLockAction(lockRoomId, 'REVOKE', doorLockPayload({ expectedVersion: 1 }), 'short-key', serviceActor(), '测试-勿用-request-lock-cas-3'),
    ).rejects.toMatchObject({ errorCode: 'IDEMPOTENCY_KEY_TOO_SHORT' });
    expect(await prisma.roomDoorLockEvent.count({ where: { roomId: lockRoomId } })).toBe(1);
  });
});

describe('RQ-002 累计移交建筑面积台账（§4.6、§6.2、§7 AC-5）', () => {
  const handoverBody = (overrides: Record<string, unknown> = {}) => ({
    batchNo: `测试-勿用-批次-${randomUUID().slice(0, 8)}`,
    handoverDate: '2026-12-31',
    areaSqm: '32015.20',
    remark: '测试-勿用-首批移交',
    expectedVersion: 0,
    ...overrides,
  });
  const postHandover = (token: string, body: unknown, idempotencyKey: string = randomUUID()) =>
    req('POST', `/api/v1/projects/${projectAId}/handover-batches`, { token, body, idempotencyKey });
  const getHandover = (token: string) => req('GET', `/api/v1/projects/${projectAId}/handover-batches`, { token });
  const projectRow = () => prisma.project.findUniqueOrThrow({ where: { id: projectAId } });

  it('首批 32015.20 ㎡ 登记：累计面积=批次累计=协议面积且三字段独立，同事务写 project:handover_area_update 审计', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const res = await postHandover(token, handoverBody());
    expect(res.status).toBe(201);
    const data = res.body.data as { batch: Record<string, unknown>; cumulativeHandoverAreaSqm: string; projectVersion: number };
    expect(data.cumulativeHandoverAreaSqm).toBe('32015.20');
    expect(data.projectVersion).toBe(1);
    expect(data.batch).toMatchObject({
      projectId: projectAId,
      handoverDate: '2026-12-31',
      areaSqm: '32015.20',
      cumulativeAreaSqm: '32015.20',
      attachmentFileId: null,
      remark: '测试-勿用-首批移交',
    });
    const project = await projectRow();
    expect(project.cumulativeHandoverAreaSqm.toFixed(2)).toBe('32015.20');
    expect(project.version).toBe(1);
    const audits = await prisma.auditLog.findMany({ where: { actionCode: 'project:handover_area_update', resourceId: projectAId } });
    expect(audits).toHaveLength(1);
    expect(audits[0].resourceType).toBe('PROJECT');
    expect(audits[0].projectId).toBe(projectAId);
    expect(audits[0].amountBefore).toBeNull();
    expect(audits[0].amountAfter).toBeNull();
    expect(audits[0].afterSnapshot).toMatchObject({ cumulativeHandoverAreaSqm: '32015.20', batchAreaSqm: '32015.20', projectVersion: 1 });
    expect(audits[0].beforeSnapshot).toMatchObject({ cumulativeHandoverAreaSqm: '0.00', projectVersion: 0 });
    const detail = await req('GET', `/api/v1/projects/${projectAId}`, { token });
    expect(detail.body.data).toMatchObject({ contractedAreaSqm: '32015.20', cumulativeHandoverAreaSqm: '32015.20', roomAreaSumSqm: '0.00' });
  });

  it('0.00 空批次累计面积保持不变，台账按移交日期升序返回明细', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const first = await postHandover(token, handoverBody());
    expect(first.status).toBe(201);
    const second = await postHandover(token, handoverBody({ batchNo: '测试-勿用-空批次-01', handoverDate: '2027-01-15', areaSqm: '0.00', expectedVersion: 1, remark: '测试-勿用-空批次' }));
    expect(second.status).toBe(201);
    expect((second.body.data as { cumulativeHandoverAreaSqm: string }).cumulativeHandoverAreaSqm).toBe('32015.20');
    const project = await projectRow();
    expect(project.cumulativeHandoverAreaSqm.toFixed(2)).toBe('32015.20');
    expect(project.version).toBe(2);
    const list = await getHandover(token);
    expect(list.status).toBe(200);
    const data = list.body.data as { total: number; cumulativeHandoverAreaSqm: string; projectVersion: number; items: { handoverDate: string; areaSqm: string; cumulativeAreaSqm: string }[] };
    expect(data.total).toBe(2);
    expect(data.cumulativeHandoverAreaSqm).toBe('32015.20');
    expect(data.projectVersion).toBe(2);
    expect(data.items.map((item) => item.handoverDate)).toEqual(['2026-12-31', '2027-01-15']);
    expect(data.items[1]).toMatchObject({ areaSqm: '0.00', cumulativeAreaSqm: '32015.20' });
  });

  it('负面积 400 HANDOVER_AREA_NEGATIVE；同移交日期/同批次号重复 409 HANDOVER_BATCH_DUPLICATED；均零写入', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const createdBody = handoverBody();
    const created = await postHandover(token, createdBody);
    expect(created.status).toBe(201);
    const negative = await postHandover(token, handoverBody({ areaSqm: '-1.00', expectedVersion: 1, batchNo: '测试-勿用-负面积-01', handoverDate: '2027-02-01' }));
    expect(negative.status).toBe(400);
    expect(negative.body.error?.code).toBe('HANDOVER_AREA_NEGATIVE');
    const sameDate = await postHandover(token, handoverBody({ expectedVersion: 1 }));
    expect(sameDate.status).toBe(409);
    expect(sameDate.body.error?.code).toBe('HANDOVER_BATCH_DUPLICATED');
    const sameBatchNo = await postHandover(token, { ...handoverBody({ handoverDate: '2027-03-01', expectedVersion: 1 }), batchNo: createdBody.batchNo });
    expect(sameBatchNo.status).toBe(409);
    expect(sameBatchNo.body.error?.code).toBe('HANDOVER_BATCH_DUPLICATED');
    expect(await prisma.projectHandoverBatch.count({ where: { projectId: projectAId } })).toBe(1);
    expect((await projectRow()).version).toBe(1);
  });

  it('幂等键缺失/过短 400；同键重放同批次不重复累计；同键异载荷 409 IDEMPOTENCY_KEY_CONFLICT', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const body = handoverBody();
    const missing = await req('POST', `/api/v1/projects/${projectAId}/handover-batches`, { token, body });
    expect(missing.status).toBe(400);
    expect(missing.body.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const short = await postHandover(token, body, 'short-key');
    expect(short.status).toBe(400);
    expect(short.body.error?.code).toBe('IDEMPOTENCY_KEY_TOO_SHORT');
    const key = randomUUID();
    const first = await postHandover(token, body, key);
    const replay = await postHandover(token, body, key);
    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    expect((replay.body.data as { batch: { id: string } }).batch.id).toBe((first.body.data as { batch: { id: string } }).batch.id);
    expect(await prisma.projectHandoverBatch.count({ where: { projectId: projectAId } })).toBe(1);
    expect((await projectRow()).version).toBe(1);
    const conflict = await postHandover(token, handoverBody({ areaSqm: '100.00' }), key);
    expect(conflict.status).toBe(409);
    expect(conflict.body.error?.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });

  it('陈旧 expectedVersion 409 VERSION_CONFLICT；并发登记同项目仅一成一败且累计只增一次', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const first = await postHandover(token, handoverBody({ areaSqm: '100.00' }));
    expect(first.status).toBe(201);
    const stale = await postHandover(token, handoverBody({ batchNo: '测试-勿用-陈旧-01', handoverDate: '2027-04-01', areaSqm: '100.00' }));
    expect(stale.status).toBe(409);
    expect(stale.body.error?.code).toBe('VERSION_CONFLICT');
    await prisma.projectHandoverBatch.deleteMany({ where: { projectId: projectAId } });
    await prisma.project.update({ where: { id: projectAId }, data: { cumulativeHandoverAreaSqm: '0.00', version: 0 } });
    const results = await Promise.all([
      postHandover(token, handoverBody({ batchNo: '测试-勿用-并发-A', handoverDate: '2027-05-01', areaSqm: '200.00', expectedVersion: 0 })),
      postHandover(token, handoverBody({ batchNo: '测试-勿用-并发-B', handoverDate: '2027-05-02', areaSqm: '200.00', expectedVersion: 0 })),
    ]);
    expect(results.map((item) => item.status).sort()).toEqual([201, 409]);
    const failed = results.find((item) => item.status === 409);
    expect(failed?.body.error?.code).toBe('VERSION_CONFLICT');
    const project = await projectRow();
    expect(project.cumulativeHandoverAreaSqm.toFixed(2)).toBe('200.00');
    expect(project.version).toBe(1);
    expect(await prisma.projectHandoverBatch.count({ where: { projectId: projectAId } })).toBe(1);
  });

  it('未认证 401；跨项目/不存在项目 403 零写入；FINANCE 写 403、读 200；非法日期/JSON number/未知字段/vacantDays 400', async () => {
    const unauth = await req('POST', `/api/v1/projects/${projectAId}/handover-batches`, { body: handoverBody(), idempotencyKey: randomUUID() });
    expect(unauth.status).toBe(401);
    const projectB = await prisma.project.create({
      data: { code: `测试-勿用-PB-HO-${randomUUID().slice(0, 8)}`, name: '测试-勿用-别项目', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-31') },
    });
    const assigned = await createAndLogin(['LEASING'], [projectB.id], 'ASSIGNED_PROJECTS');
    const cross = await postHandover(assigned, handoverBody());
    expect(cross.status).toBe(403);
    expect(cross.body.error?.code).toBe('AUTH_FORBIDDEN');
    expect(cross.body.data).toBeUndefined();
    expect((await projectRow()).version).toBe(0);
    const missing = await req('POST', `/api/v1/projects/${randomUUID()}/handover-batches`, { token: assigned, body: handoverBody(), idempotencyKey: randomUUID() });
    expect(missing.status).toBe(403);
    expect(missing.body.error?.code).toBe('AUTH_FORBIDDEN');
    const finance = await createAndLogin(['FINANCE'], [], 'ALL_PROJECTS');
    const financeWrite = await postHandover(finance, handoverBody());
    expect(financeWrite.status).toBe(403);
    expect(financeWrite.body.error?.code).toBe('AUTH_FORBIDDEN');
    const financeRead = await getHandover(finance);
    expect(financeRead.status).toBe(200);
    const crossRead = await getHandover(assigned);
    expect(crossRead.status).toBe(403);
    const leasing = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const invalidDate = await postHandover(leasing, handoverBody({ handoverDate: '2026-02-30' }));
    expect(invalidDate.status).toBe(400);
    const numberArea = await postHandover(leasing, handoverBody({ areaSqm: 100 }));
    expect(numberArea.status).toBe(400);
    const attachment = await postHandover(leasing, handoverBody({ attachmentFile: randomUUID() }));
    expect(attachment.status).toBe(400);
    const vacant = await postHandover(leasing, handoverBody({ vacantDays: 3 }));
    expect(vacant.status).toBe(400);
    expect(vacant.body.error?.code).toBe('VACANT_DAYS_READONLY');
  });
});

describe('RQ-002 移交批次附件 P-02 绑定与防盗绑（§4.6、§6.2、§7 AC-5）', () => {
  const attachmentHandoverBody = (overrides: Record<string, unknown> = {}) => ({
    batchNo: `测试-勿用-附件批次-${randomUUID().slice(0, 8)}`,
    handoverDate: '2026-12-31',
    areaSqm: '32015.20',
    remark: '测试-勿用-带附件移交',
    expectedVersion: 0,
    ...overrides,
  });
  const postAttachmentHandover = (token: string, body: unknown, idempotencyKey: string = randomUUID()) =>
    req('POST', `/api/v1/projects/${projectAId}/handover-batches`, { token, body, idempotencyKey });
  const projectRow = () => prisma.project.findUniqueOrThrow({ where: { id: projectAId } });
  const createAttachmentFile = (overrides: Partial<Prisma.FileAssetUncheckedCreateInput> = {}) =>
    prisma.fileAsset.create({
      data: {
        projectId: projectAId,
        roomId: null,
        bizType: 'PROPERTY_ATTACHMENT',
        sensitivity: 'GENERAL_ATTACHMENT',
        originalFilenameCipher: '测试-勿用-cipher',
        safeDisplayName: '测试-勿用-移交附件.pdf',
        storageProvider: 'IN_MEMORY',
        objectKey: `测试-勿用/objects/${randomUUID()}`,
        mimeType: 'application/pdf',
        extension: 'pdf',
        sizeBytes: BigInt(5),
        sha256: 'b'.repeat(64),
        encryptionMode: 'SSE_S3',
        scanStatus: 'CLEAN',
        lifecycleStatus: 'ACTIVE',
        uploadedByActorType: 'INTERNAL_STAFF',
        uploadedByActorId: '测试-勿用-uploader',
        idempotencyKey: `测试-勿用-idem-${randomUUID()}`,
        ...overrides,
      },
    });

  beforeEach(async () => {
    await prisma.fileAsset.deleteMany({ where: { projectId: projectAId } });
  });

  it('携带 CLEAN/ACTIVE 附件：批次与附件同事务绑定 bizRefId，审计 afterSnapshot 落 attachmentFileId', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const file = await createAttachmentFile();
    const res = await postAttachmentHandover(token, attachmentHandoverBody({ attachmentFileId: file.id }));
    expect(res.status).toBe(201);
    const data = res.body.data as { batch: { id: string; attachmentFileId: string | null; cumulativeAreaSqm: string }; cumulativeHandoverAreaSqm: string; projectVersion: number };
    expect(data.batch.attachmentFileId).toBe(file.id);
    expect(data.batch.cumulativeAreaSqm).toBe('32015.20');
    const boundFile = await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } });
    expect(boundFile.bizRefId).toBe(data.batch.id);
    expect(boundFile.version).toBe(1);
    const audits = await prisma.auditLog.findMany({ where: { actionCode: 'project:handover_area_update', resourceId: projectAId } });
    expect(audits).toHaveLength(1);
    expect(audits[0].afterSnapshot).toMatchObject({ attachmentFileId: file.id, batchAreaSqm: '32015.20' });
    const list = await req('GET', `/api/v1/projects/${projectAId}/handover-batches`, { token });
    expect(list.status).toBe(200);
    expect((list.body.data as { items: { attachmentFileId: string | null }[] }).items[0].attachmentFileId).toBe(file.id);
  });

  it('附件已被其他批次占用：盗绑 409 CONFLICT，批次与项目版本零写入', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const file = await createAttachmentFile();
    const first = await postAttachmentHandover(token, attachmentHandoverBody({ attachmentFileId: file.id }));
    expect(first.status).toBe(201);
    const stolen = await postAttachmentHandover(token, attachmentHandoverBody({ batchNo: '测试-勿用-盗绑-01', handoverDate: '2027-01-15', expectedVersion: 1, attachmentFileId: file.id }));
    expect(stolen.status).toBe(409);
    expect(stolen.body.error?.code).toBe('CONFLICT');
    expect(await prisma.projectHandoverBatch.count({ where: { projectId: projectAId } })).toBe(1);
    expect((await projectRow()).version).toBe(1);
    const row = await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } });
    expect(row.version).toBe(1);
  });

  it('附件校验失败一律零写入：扫描未完成 403、业务类型不符 400、不存在或跨项目 403', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const pending = await createAttachmentFile({ scanStatus: 'PENDING_SCAN' });
    const pendingRes = await postAttachmentHandover(token, attachmentHandoverBody({ attachmentFileId: pending.id }));
    expect(pendingRes.status).toBe(403);
    expect(pendingRes.body.error?.code).toBe('FILE_SCAN_PENDING');
    const wrongType = await createAttachmentFile({ bizType: 'CONTRACT_SCAN' });
    const wrongTypeRes = await postAttachmentHandover(token, attachmentHandoverBody({ attachmentFileId: wrongType.id }));
    expect(wrongTypeRes.status).toBe(400);
    expect(wrongTypeRes.body.error?.code).toBe('FILE_TYPE_NOT_ALLOWED');
    const missingRes = await postAttachmentHandover(token, attachmentHandoverBody({ attachmentFileId: randomUUID() }));
    expect(missingRes.status).toBe(403);
    expect(missingRes.body.error?.code).toBe('AUTH_FORBIDDEN');
    const projectB = await prisma.project.create({ data: { code: `测试-勿用-PB-ATT-${randomUUID().slice(0, 8)}`, name: '测试-勿用-别项目', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-31') } });
    const crossFile = await createAttachmentFile({ projectId: projectB.id });
    const crossRes = await postAttachmentHandover(token, attachmentHandoverBody({ attachmentFileId: crossFile.id }));
    expect(crossRes.status).toBe(403);
    expect(crossRes.body.error?.code).toBe('AUTH_FORBIDDEN');
    expect(await prisma.projectHandoverBatch.count({ where: { projectId: projectAId } })).toBe(0);
    expect((await projectRow()).version).toBe(0);
  });

  it('attachmentFileId 非 UUID 400 VALIDATION_ERROR；幂等同键重放不重复绑定、同键异载荷 409', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const invalid = await postAttachmentHandover(token, attachmentHandoverBody({ attachmentFileId: 'not-a-uuid' }));
    expect(invalid.status).toBe(400);
    expect(invalid.body.error?.code).toBe('VALIDATION_ERROR');
    const missingFile = await createAttachmentFile();
    const missingKey = await req('POST', `/api/v1/projects/${projectAId}/handover-batches`, { token, body: attachmentHandoverBody({ attachmentFileId: missingFile.id }) });
    expect(missingKey.status).toBe(400);
    expect(missingKey.body.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const file = await createAttachmentFile();
    const key = randomUUID();
    const body = attachmentHandoverBody({ attachmentFileId: file.id });
    const first = await postAttachmentHandover(token, body, key);
    const replay = await postAttachmentHandover(token, body, key);
    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    expect((replay.body.data as { batch: { id: string } }).batch.id).toBe((first.body.data as { batch: { id: string } }).batch.id);
    expect((await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } })).version).toBe(1);
    expect(await prisma.projectHandoverBatch.count({ where: { projectId: projectAId } })).toBe(1);
    const otherFile = await createAttachmentFile();
    const conflict = await postAttachmentHandover(token, attachmentHandoverBody({ attachmentFileId: otherFile.id }), key);
    expect(conflict.status).toBe(409);
    expect(conflict.body.error?.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });

  it('并发两批次争用同一附件：仅一成一败，附件只绑定成功批次且 version 只升一次', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const file = await createAttachmentFile();
    const results = await Promise.all([
      postAttachmentHandover(token, attachmentHandoverBody({ batchNo: '测试-勿用-附件并发-A', handoverDate: '2027-05-01', attachmentFileId: file.id })),
      postAttachmentHandover(token, attachmentHandoverBody({ batchNo: '测试-勿用-附件并发-B', handoverDate: '2027-05-02', attachmentFileId: file.id })),
    ]);
    expect(results.map((item) => item.status).sort()).toEqual([201, 409]);
    const failed = results.find((item) => item.status === 409);
    expect(failed?.body.error?.code).toBe('VERSION_CONFLICT');
    const succeeded = results.find((item) => item.status === 201);
    const successBatchId = (succeeded?.body.data as { batch: { id: string } }).batch.id;
    const row = await prisma.fileAsset.findUniqueOrThrow({ where: { id: file.id } });
    expect(row.bizRefId).toBe(successBatchId);
    expect(row.version).toBe(1);
    expect(await prisma.projectHandoverBatch.count({ where: { projectId: projectAId } })).toBe(1);
  });
});

