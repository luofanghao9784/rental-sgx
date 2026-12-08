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
import { PropertyModule } from '../../src/property/property.module';

type StaffRole = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER';
type DataScopeMode = 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS';
type ErrorView = { success: false; error: { code: string; message: string }; data?: unknown };

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = `sgx_test_property_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const url = new URL(rawUrl);
  url.searchParams.set('schema', schema);
  return url.toString();
};
const clock = createFixedClock('2026-12-08');

@Module({
  imports: [AuthModule.forRoot(clock), PropertyModule.forRoot({ clock })],
  controllers: [HealthController],
  providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }],
})
class PropertyAppModule {}

let app: NestFastifyApplication;
let prisma: PrismaService;
let migratorPrisma: PrismaService;
let projectAId: string;
let projectBId: string;
let projectCId: string;
let buildingAId: string;
let buildingBId: string;
let roomAId: string;
let roomBId: string;

async function req(method: 'GET' | 'POST', url: string, opts?: { token?: string; body?: unknown }) {
  const headers: Record<string, string> = {};
  if (opts?.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts?.body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts?.body === undefined ? undefined : JSON.stringify(opts.body) });
  return { status: res.statusCode, body: res.json() as { data?: unknown; error?: { code: string; message: string } } };
}

async function createAndLogin(roleCodes: StaffRole[], projectIds: string[], dataScopeMode: DataScopeMode = 'ASSIGNED_PROJECTS') {
  const suffix = randomUUID().slice(0, 8);
  const staff = await prisma.staffAccount.create({
    data: {
      username: `测试-勿用-property-${suffix}`,
      passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-档案'),
      nameBlindIndex: `bi-pn-${suffix}`,
      phoneCipher: encryptPii('13800138000'),
      phoneBlindIndex: `bi-pp-${suffix}`,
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
  app = await NestFactory.create<NestFastifyApplication>(PropertyAppModule, new FastifyAdapter({ logger: false }), { logger: false });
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
  await prisma.project.deleteMany({ where: { code: { startsWith: '测试-勿用-' } } });
  await prisma.staffAccount.deleteMany({ where: { username: { startsWith: '测试-勿用-' } } });
  const suffix = randomUUID().slice(0, 8);
  const projectA = await prisma.project.create({ data: { code: `测试-勿用-PA-${suffix}`, name: '测试-勿用-项目A', contractedAreaSqm: '32015.20', handoverDate: new Date('2026-12-31'), occupancyTarget: '0.8000' } });
  const projectB = await prisma.project.create({ data: { code: `测试-勿用-PB-${suffix}`, name: '测试-勿用-项目B', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } });
  const projectC = await prisma.project.create({ data: { code: `测试-勿用-PC-${suffix}`, name: '测试-勿用-空项目', contractedAreaSqm: '500.00', handoverDate: new Date('2026-12-01') } });
  const buildingA = await prisma.building.create({ data: { projectId: projectA.id, code: '15栋', name: '测试-勿用-15栋', floorCount: 28, roomsPerFloor: 8 } });
  const buildingB = await prisma.building.create({ data: { projectId: projectB.id, code: '16栋', name: '测试-勿用-16栋', floorCount: 28, roomsPerFloor: 8 } });
  const specs = [
    ['15-01-01', 'OCCUPIED', true, '25.00', 'TWO_BEDROOM'],
    ['15-01-02', 'AVAILABLE', true, '25.00', 'TWO_BEDROOM'],
    ['15-01-03', 'UNCLEARED', false, '30.00', 'THREE_BEDROOM'],
    ['15-01-04', 'CHECKING_OUT', true, '20.00', 'THREE_BEDROOM'],
  ] as const;
  let firstRoomId = '';
  for (const [roomNumber, status, readiness, areaSqm, layoutType] of specs) {
    const room = await prisma.room.create({ data: { projectId: projectA.id, buildingId: buildingA.id, roomNumber, floor: 1, unitNo: Number(roomNumber.slice(-1)), layoutType, areaSqm, status, readiness } });
    firstRoomId ||= room.id;
  }
  const roomB = await prisma.room.create({ data: { projectId: projectB.id, buildingId: buildingB.id, roomNumber: '16-01-01', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00', status: 'OCCUPIED' } });
  await prisma.roomPricing.create({ data: { roomId: firstRoomId, projectId: projectA.id, monthlyRent: '1200.00', pricingStatus: 'PRICED' } });
  projectAId = projectA.id;
  projectBId = projectB.id;
  projectCId = projectC.id;
  buildingAId = buildingA.id;
  buildingBId = buildingB.id;
  roomAId = firstRoomId;
  roomBId = roomB.id;
});

describe('三级档案只读 API（真 PG 集成）', () => {
  it('项目详情返回三独立面积与双口径出租率，空项目零分母安全为 null', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId, projectBId, projectCId]);
    const detail = await req('GET', `/api/v1/projects/${projectAId}`, { token });
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({
      contractedAreaSqm: '32015.20',
      cumulativeHandoverAreaSqm: '0.00',
      roomAreaSumSqm: '100.00',
      handoverDate: '2026-12-31',
      occupancyTarget: '0.8000',
      occupancy: { totalRooms: 4, readyRooms: 3, occupiedRooms: 1, availableRooms: 1, unclearedRooms: 1, rateByReady: '0.3333', rateByTotal: '0.2500', denominatorPending: true, occupancyTarget: '0.8000', targetGapByReady: '0.4667', targetGapByTotal: '0.5500' },
    });
    expect((detail.body.data as { roomAreaSumSqm: string }).roomAreaSumSqm).not.toBe('32015.20');
    const empty = await req('GET', `/api/v1/projects/${projectCId}`, { token });
    expect(empty.status).toBe(200);
    expect(empty.body.data).toMatchObject({ occupancy: { totalRooms: 0, readyRooms: 0, rateByReady: null, rateByTotal: null, occupancyTarget: null, targetGapByReady: null, targetGapByTotal: null } });
    expect(JSON.stringify(empty.body.data)).not.toContain('NaN');
  });

  it('房间列表按楼栋/楼层/户型/状态/就绪筛选，跨项目楼栋统一 403', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const filtered = await req('GET', `/api/v1/projects/${projectAId}/rooms?buildingId=${buildingAId}&floor=1&layoutType=THREE_BEDROOM&status=CHECKING_OUT&readiness=true`, { token });
    expect(filtered.status).toBe(200);
    expect(filtered.body.data).toMatchObject({ total: 1, items: [{ roomNumber: '15-01-04', areaSqm: '20.00', buildingCode: '15栋' }] });
    expect((await req('GET', `/api/v1/projects/${projectAId}/rooms`, { token })).body.data).toMatchObject({ total: 4 });
    const cross = await req('GET', `/api/v1/projects/${projectAId}/rooms?buildingId=${buildingBId}`, { token });
    expect(cross.status).toBe(403);
    expect((cross.body as unknown as ErrorView).error.code).toBe('AUTH_FORBIDDEN');
  });

  it('单间详情只读返回 vacantDays/today/monthlyRent，today 非法为 400', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const detail = await req('GET', `/api/v1/rooms/${roomAId}`, { token });
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({ roomNumber: '15-01-01', areaSqm: '25.00', vacantDays: 0, today: '2026-12-08', monthlyRent: '1200.00', tenantSummary: null });
    expect((await req('GET', `/api/v1/rooms/${roomAId}?today=2026-12-20`, { token })).body.data).toMatchObject({ today: '2026-12-20' });
    const invalid = await req('GET', `/api/v1/rooms/${roomAId}?today=2026-02-30`, { token });
    expect(invalid.status).toBe(400);
    expect((invalid.body as unknown as ErrorView).error.code).toBe('VALIDATION_ERROR');
  });

  it('跨项目与不存在资源统一 403 AUTH_FORBIDDEN，未认证请求 401', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const existing = await req('GET', `/api/v1/rooms/${roomBId}`, { token });
    const missing = await req('GET', `/api/v1/rooms/${randomUUID()}`, { token });
    const crossProject = await req('GET', `/api/v1/projects/${projectBId}`, { token });
    const missingProject = await req('GET', `/api/v1/projects/${randomUUID()}`, { token });
    for (const res of [existing, missing, crossProject, missingProject]) {
      expect(res.status).toBe(403);
      expect((res.body as unknown as ErrorView).error.code).toBe('AUTH_FORBIDDEN');
      expect(res.body.data).toBeUndefined();
    }
    expect((missing.body as unknown as ErrorView).error).toEqual((existing.body as unknown as ErrorView).error);
    expect((await req('GET', `/api/v1/rooms/${roomAId}`)).status).toBe(401);
    const all = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    expect((await req('GET', `/api/v1/projects/${projectBId}`, { token: all })).status).toBe(200);
  });
});
