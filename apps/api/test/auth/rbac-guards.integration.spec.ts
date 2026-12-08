import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Controller, Get, Module, Param } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { encryptPii, hashPassword } from '../../src/auth/auth-crypto';
import { AuthModule } from '../../src/auth/auth.module';
import { ProjectScopeSource, RequirePermission } from '../../src/auth/rbac.guards';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { HealthController } from '../../src/health.controller';

type StaffRole = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER';
type DataScopeMode = 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS';
type ProbeMethod = 'GET' | 'POST';

// 已固化 ALLOW 单元格的期望集合（P-01 §3.3），PENDING 单元格不得出现在 permissions。
const LEASING_ALLOWED_OPERATIONS = ['room:read', 'room:write', 'tenant:write', 'tenant:initial_review', 'contract:write', 'billing:generate', 'checkout:inspect', 'checkout:approve:node1', 'repair:handle'];

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = `sgx_test_rbac_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const u = new URL(rawUrl);
  u.searchParams.set('schema', schema);
  return u.toString();
};
const TEST_DB_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
const MIGRATOR_DB_URL = withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME);
const clock = createFixedClock('2026-12-08');
const sideEffects: string[] = [];

@Controller('api/v1/rbac-probe')
class RbacProbeController {
  @Get('rooms/:roomId/read')
  @RequirePermission('room:read')
  @ProjectScopeSource({ kind: 'ROOM', from: 'params', key: 'roomId' })
  readRoom(@Param('roomId') roomId: string) {
    sideEffects.push(`room:read:${roomId}`);
    return { operationCode: 'room:read', roomId };
  }

  @Get('rooms/:roomId/write')
  @RequirePermission('room:write')
  @ProjectScopeSource({ kind: 'ROOM', from: 'params', key: 'roomId' })
  writeRoom(@Param('roomId') roomId: string) {
    sideEffects.push(`room:write:${roomId}`);
    return { operationCode: 'room:write', roomId };
  }

  @Get('projects/:projectId/rooms/:roomId/read')
  @RequirePermission('room:read')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' }, { kind: 'ROOM', from: 'params', key: 'roomId' })
  readConsistent(@Param('projectId') projectId: string, @Param('roomId') roomId: string) {
    sideEffects.push(`consistent:${projectId}:${roomId}`);
    return { projectId, roomId };
  }

  @Get('tenants/:tenantId/read')
  @RequirePermission('tenant:read')
  @ProjectScopeSource({ kind: 'TENANT', from: 'params', key: 'tenantId' })
  readTenant(@Param('tenantId') tenantId: string) {
    sideEffects.push(`tenant:read:${tenantId}`);
    return { tenantId };
  }

  @Get('tenants/:tenantId/cohabitants/:cohabitantId/read')
  @RequirePermission('tenant:read')
  @ProjectScopeSource({ kind: 'TENANT', from: 'params', key: 'tenantId' }, { kind: 'COHABITANT', from: 'params', key: 'cohabitantId' })
  readCohabitant(@Param('tenantId') tenantId: string, @Param('cohabitantId') cohabitantId: string) {
    sideEffects.push(`cohabitant:read:${tenantId}:${cohabitantId}`);
    return { tenantId, cohabitantId };
  }
}

@Module({ imports: [AuthModule.forRoot(clock)], controllers: [HealthController, RbacProbeController], providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }] })
class TestRbacAppModule {}

let app: NestFastifyApplication, prisma: PrismaService, migratorPrisma: PrismaService;
let projectAId: string, projectBId: string, roomAId: string, roomBId: string;

async function req(method: ProbeMethod, url: string, opts?: { token?: string; body?: unknown }) {
  const headers: Record<string, string> = {};
  if (opts?.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts?.body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined });
  return { status: res.statusCode, body: res.json() as { success?: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } } };
}

async function createStaff(roleCodes: StaffRole[], projectIds: string[] = [], dataScopeMode: DataScopeMode = 'ASSIGNED_PROJECTS') {
  const s = randomUUID().slice(0, 8);
  return prisma.staffAccount.create({
    data: {
      username: `测试-勿用-rbac-${s}`,
      passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-权限'),
      nameBlindIndex: `bi-rn-${s}`,
      phoneCipher: encryptPii('13800138000'),
      phoneBlindIndex: `bi-rp-${s}`,
      dataScopeMode,
      roleBindings: { create: roleCodes.map((roleCode) => ({ roleCode, createdBy: '测试-勿用-seed' })) },
      projectScopes: { create: projectIds.map((projectId) => ({ projectId, createdBy: '测试-勿用-seed' })) },
    },
  });
}

async function createAndLogin(roleCodes: StaffRole[], projectIds: string[] = [], dataScopeMode: DataScopeMode = 'ASSIGNED_PROJECTS') {
  const staff = await createStaff(roleCodes, projectIds, dataScopeMode);
  const login = await req('POST', '/api/v1/auth/login', { body: { username: staff.username, password: 'SgxTestPass!2026' } });
  expect(login.status).toBe(200);
  return login.body.data as { accessToken: string; profile: { roles: string[]; permissions: string[] } };
}

async function createProject(code: string, name: string) {
  return prisma.project.create({ data: { code, name, contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } });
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
  app = await NestFactory.create<NestFastifyApplication>(TestRbacAppModule, new FastifyAdapter({ logger: false }), { logger: false });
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
  sideEffects.length = 0;
  await prisma.staffAccount.deleteMany({ where: { username: { startsWith: '测试-勿用-' } } });
  await prisma.project.deleteMany({ where: { code: { startsWith: '测试-勿用-' } } });
  const s = randomUUID().slice(0, 8);
  const projectA = await createProject(`测试-勿用-PA-${s}`, '测试-勿用-项目A');
  const projectB = await createProject(`测试-勿用-PB-${s}`, '测试-勿用-项目B');
  const buildingA = await prisma.building.create({ data: { projectId: projectA.id, code: `测试-勿用-BA-${s}`, name: '测试-勿用-楼栋A', floorCount: 1, roomsPerFloor: 1 } });
  const buildingB = await prisma.building.create({ data: { projectId: projectB.id, code: `测试-勿用-BB-${s}`, name: '测试-勿用-楼栋B', floorCount: 1, roomsPerFloor: 1 } });
  const roomA = await prisma.room.create({ data: { projectId: projectA.id, buildingId: buildingA.id, roomNumber: '101', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' } });
  const roomB = await prisma.room.create({ data: { projectId: projectB.id, buildingId: buildingB.id, roomNumber: '101', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' } });
  projectAId = projectA.id;
  projectBId = projectB.id;
  roomAId = roomA.id;
  roomBId = roomB.id;
});

describe('RBAC 与项目范围 Guard（真 PG 集成）', () => {
  it('已固化 ALLOW 经完整 Guard 链放行，DENY 与 PENDING 均 403 且零副作用', async () => {
    const leasing = await createAndLogin(['LEASING'], [projectAId]);
    expect(leasing.profile.roles).toEqual(['LEASING']);
    expect(leasing.profile.permissions).toEqual(LEASING_ALLOWED_OPERATIONS);
    const read = await req('GET', `/api/v1/rbac-probe/rooms/${roomAId}/read`, { token: leasing.accessToken });
    expect(read.status).toBe(200);
    expect(read.body.data).toEqual({ operationCode: 'room:read', roomId: roomAId });
    expect((await req('GET', `/api/v1/rbac-probe/rooms/${roomAId}/write`, { token: leasing.accessToken })).status).toBe(200);
    const finance = await createAndLogin(['FINANCE'], [projectAId]);
    const denied = await req('GET', `/api/v1/rbac-probe/rooms/${roomAId}/write`, { token: finance.accessToken });
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ success: false, error: { code: 'AUTH_FORBIDDEN' } });
    expect(denied.body.data).toBeUndefined();
    const pending = await req('GET', `/api/v1/rbac-probe/rooms/${roomAId}/read`, { token: (await createAndLogin(['BUSINESS_MANAGER'], [projectAId])).accessToken });
    expect(pending.status).toBe(403);
    expect(pending.body.error?.code).toBe('AUTH_FORBIDDEN');
    const multi = await createAndLogin(['LEASING', 'FINANCE'], [projectAId]);
    expect(multi.profile.permissions).toEqual([]);
    expect((await req('GET', `/api/v1/rbac-probe/rooms/${roomAId}/read`, { token: multi.accessToken })).status).toBe(403);
    expect(sideEffects).toEqual([`room:read:${roomAId}`, `room:write:${roomAId}`]);
  });

  it('跨项目 EXISTING 与 MISSING 资源统一 403 AUTH_FORBIDDEN，响应同构且零副作用', async () => {
    const leasing = await createAndLogin(['LEASING'], [projectAId]);
    const existing = await req('GET', `/api/v1/rbac-probe/rooms/${roomBId}/read`, { token: leasing.accessToken });
    const missing = await req('GET', `/api/v1/rbac-probe/rooms/${randomUUID()}/read`, { token: leasing.accessToken });
    const malformed = await req('GET', '/api/v1/rbac-probe/rooms/not-a-uuid/read', { token: leasing.accessToken });
    const viaProject = await req('GET', `/api/v1/rbac-probe/projects/${projectBId}/rooms/${roomBId}/read`, { token: leasing.accessToken });
    for (const res of [existing, missing, malformed, viaProject]) {
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ success: false, error: { code: 'AUTH_FORBIDDEN', message: '当前账号无权访问该项目资源' } });
      expect(res.body.data).toBeUndefined();
    }
    expect(missing.body.error).toEqual(existing.body.error);
    expect(malformed.body.error).toEqual(existing.body.error);
    expect(viaProject.body.error).toEqual(existing.body.error);
    expect(sideEffects).toEqual([]);
  });

  it('显式 projectId 与房间归属不一致时 403，ALL_PROJECTS 主体可按数据范围跨项目访问', async () => {
    const leasing = await createAndLogin(['LEASING'], [projectAId]);
    const mismatch = await req('GET', `/api/v1/rbac-probe/projects/${projectAId}/rooms/${roomBId}/read`, { token: leasing.accessToken });
    expect(mismatch.status).toBe(403);
    expect(mismatch.body.error?.code).toBe('AUTH_FORBIDDEN');
    expect(sideEffects).toEqual([]);
    const consistent = await req('GET', `/api/v1/rbac-probe/projects/${projectAId}/rooms/${roomAId}/read`, { token: leasing.accessToken });
    expect(consistent.status).toBe(200);
    expect(consistent.body.data).toEqual({ projectId: projectAId, roomId: roomAId });
    const all = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    expect((await req('GET', `/api/v1/rbac-probe/rooms/${roomBId}/read`, { token: all.accessToken })).status).toBe(200);
    expect((await req('GET', `/api/v1/rbac-probe/projects/${projectBId}/rooms/${roomBId}/read`, { token: all.accessToken })).status).toBe(200);
  });

  it('未认证请求先被 InternalAuthGuard 拦截为 401，不进入业务处理器', async () => {
    const unauth = await req('GET', `/api/v1/rbac-probe/rooms/${roomAId}/read`);
    expect(unauth.status).toBe(401);
    expect(unauth.body.error?.code).toBe('AUTH_UNAUTHORIZED');
    expect(sideEffects).toEqual([]);
  });
});

// RQ-005 §6.1：/tenants/:tenantId 与 /tenants/:tenantId/cohabitants/:cohabitantId 未带显式 projectId，
// 必须由 ProjectScopeGuard 反查真实 projectId 后再比对数据范围；跨项目与不存在资源一律 403 同构，禁止 404 泄露存在性。
describe('RQ-005 租客与同住人项目范围反查（真 PG 集成）', () => {
  let tenantAId = '';
  let tenantBId = '';
  let cohabitantAId = '';
  let cohabitantBId = '';

  const createHousehold = async (projectId: string) =>
    prisma.tenantHousehold.create({ data: { projectId, householdKeyCipher: '测试-勿用-户口本密文', householdBlindIndex: `测试-勿用-hh-${randomUUID()}` } });

  const createTenant = async (projectId: string, householdId: string, suffix: string) =>
    prisma.tenant.create({
      data: {
        projectId,
        householdId,
        archiveLabel: `测试-勿用-档案-${suffix}`,
        nameCipher: '测试-勿用-姓名密文',
        nameBlindIndex: `测试-勿用-bi-n-${suffix}`,
        idCardCipher: '测试-勿用-证件密文',
        idCardBlindIndex: `测试-勿用-bi-i-${suffix}`,
        phoneCipher: '测试-勿用-手机密文',
        phoneBlindIndex: `测试-勿用-bi-p-${suffix}`,
        gender: 'FEMALE',
        birthDate: new Date('1990-01-01T00:00:00.000Z'),
        maritalStatus: 'UNMARRIED',
        workCity: '贵阳市',
        ownsHighTechZoneProperty: false,
        emergencyNameCipher: '测试-勿用-紧急姓名',
        emergencyPhoneCipher: '测试-勿用-紧急手机',
        emergencyRelation: '父母',
        stage: 'PENDING_INITIAL',
      },
    });

  const createCohabitant = async (projectId: string, tenantRefId: string, suffix: string) =>
    prisma.cohabitant.create({
      data: {
        projectId,
        tenantRefId,
        nameCipher: '测试-勿用-同住姓名',
        nameBlindIndex: `测试-勿用-bi-cn-${suffix}`,
        idCardCipher: '测试-勿用-同住证件',
        idCardBlindIndex: `测试-勿用-bi-ci-${suffix}`,
        phoneCipher: '测试-勿用-同住手机',
        phoneBlindIndex: `测试-勿用-bi-cp-${suffix}`,
        relation: '配偶',
      },
    });

  beforeEach(async () => {
    const s = randomUUID().slice(0, 8);
    const householdA = await createHousehold(projectAId);
    const householdB = await createHousehold(projectBId);
    const tenantA = await createTenant(projectAId, householdA.id, `a-${s}`);
    const tenantB = await createTenant(projectBId, householdB.id, `b-${s}`);
    tenantAId = tenantA.id;
    tenantBId = tenantB.id;
    cohabitantAId = (await createCohabitant(projectAId, tenantA.id, `ca-${s}`)).id;
    cohabitantBId = (await createCohabitant(projectBId, tenantB.id, `cb-${s}`)).id;
  });

  it('TENANT 反查同项目 200，跨项目/不存在/非法 UUID 统一 403 同构且零副作用', async () => {
    const leasing = await createAndLogin(['LEASING'], [projectAId]);
    const allowed = await req('GET', `/api/v1/rbac-probe/tenants/${tenantAId}/read`, { token: leasing.accessToken });
    expect(allowed.status).toBe(200);
    expect(allowed.body.data).toEqual({ tenantId: tenantAId });
    const cross = await req('GET', `/api/v1/rbac-probe/tenants/${tenantBId}/read`, { token: leasing.accessToken });
    const missing = await req('GET', `/api/v1/rbac-probe/tenants/${randomUUID()}/read`, { token: leasing.accessToken });
    const malformed = await req('GET', '/api/v1/rbac-probe/tenants/not-a-uuid/read', { token: leasing.accessToken });
    for (const res of [cross, missing, malformed]) {
      expect(res.status).toBe(403);
      expect(res.body).toMatchObject({ success: false, error: { code: 'AUTH_FORBIDDEN', message: '当前账号无权访问该项目资源' } });
      expect(res.body.data).toBeUndefined();
    }
    expect(missing.body.error).toEqual(cross.body.error);
    expect(malformed.body.error).toEqual(cross.body.error);
    expect(sideEffects).toEqual([`tenant:read:${tenantAId}`]);
  });

  it('ALL_PROJECTS 主体可跨项目访问；FINANCE 因 tenant:read 待签字 PENDING 一律 403', async () => {
    const all = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    expect((await req('GET', `/api/v1/rbac-probe/tenants/${tenantBId}/read`, { token: all.accessToken })).status).toBe(200);
    const finance = await createAndLogin(['FINANCE'], [projectAId]);
    const denied = await req('GET', `/api/v1/rbac-probe/tenants/${tenantAId}/read`, { token: finance.accessToken });
    expect(denied.status).toBe(403);
    expect(denied.body.error?.code).toBe('AUTH_FORBIDDEN');
    expect(sideEffects).toEqual([`tenant:read:${tenantBId}`]);
  });

  it('COHABITANT 反查同项目 200，跨项目与双来源不一致统一 403 同构', async () => {
    const leasing = await createAndLogin(['LEASING'], [projectAId]);
    const url = (tenantId: string, cohabitantId: string) => `/api/v1/rbac-probe/tenants/${tenantId}/cohabitants/${cohabitantId}/read`;
    const allowed = await req('GET', url(tenantAId, cohabitantAId), { token: leasing.accessToken });
    expect(allowed.status).toBe(200);
    expect(allowed.body.data).toEqual({ tenantId: tenantAId, cohabitantId: cohabitantAId });
    const crossCohabitant = await req('GET', url(tenantAId, cohabitantBId), { token: leasing.accessToken });
    const crossTenant = await req('GET', url(tenantBId, cohabitantBId), { token: leasing.accessToken });
    const missing = await req('GET', url(tenantAId, randomUUID()), { token: leasing.accessToken });
    for (const res of [crossCohabitant, crossTenant, missing]) {
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe('AUTH_FORBIDDEN');
      expect(res.body.data).toBeUndefined();
    }
    expect(missing.body.error).toEqual(crossTenant.body.error);
    expect(crossCohabitant.body.error).toEqual(crossTenant.body.error);
    expect(sideEffects).toEqual([`cohabitant:read:${tenantAId}:${cohabitantAId}`]);
  });

  it('未认证请求优先 401，不进入租客资源反查', async () => {
    for (const path of [`/api/v1/rbac-probe/tenants/${tenantAId}/read`, `/api/v1/rbac-probe/tenants/${tenantAId}/cohabitants/${cohabitantAId}/read`]) {
      const unauth = await req('GET', path);
      expect(unauth.status).toBe(401);
      expect(unauth.body.error?.code).toBe('AUTH_UNAUTHORIZED');
    }
    expect(sideEffects).toEqual([]);
  });
});
