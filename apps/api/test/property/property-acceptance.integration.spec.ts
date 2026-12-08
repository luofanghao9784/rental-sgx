import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { Prisma } from '@prisma/client';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { DEFAULT_ROOM_NUMBER_GENERATOR } from '@sgx/domain-rules/room-numbering';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encryptPii, hashPassword } from '../../src/auth/auth-crypto';
import { AuthModule } from '../../src/auth/auth.module';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { HealthController } from '../../src/health.controller';
import { PropertyModule } from '../../src/property/property.module';

type StaffRole = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER';
type DataScopeMode = 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS';

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = 'sgx_test_property_accept_' + randomUUID().slice(0, 8);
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
class PropertyAcceptanceAppModule {}

let app: NestFastifyApplication;
let prisma: PrismaService;
let migratorPrisma: PrismaService;
let baselineProjectId: string;
let emptyProjectId: string;
let otherProjectId: string;
let inLeaseRoomId: string;
let availableRoomId: string;
let defaultRoomId: string;

async function req(method: 'GET' | 'POST' | 'PATCH', url: string, opts?: { token?: string; body?: unknown; idempotencyKey?: string }) {
  const headers: Record<string, string> = {};
  if (opts?.token) headers.authorization = 'Bearer ' + opts.token;
  if (opts?.body !== undefined) headers['content-type'] = 'application/json';
  if (opts?.idempotencyKey !== undefined) headers['idempotency-key'] = opts.idempotencyKey;
  const res = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts?.body === undefined ? undefined : JSON.stringify(opts.body) });
  return { status: res.statusCode, raw: res.body, body: res.json() as { data?: unknown; error?: { code: string; message: string } } };
}

async function createAndLogin(roleCodes: StaffRole[], projectIds: string[], dataScopeMode: DataScopeMode) {
  const suffix = randomUUID().slice(0, 8);
  const staff = await prisma.staffAccount.create({
    data: {
      username: '测试-勿用-property-accept-' + suffix,
      passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-验收'),
      nameBlindIndex: 'bi-acc-n-' + suffix,
      phoneCipher: encryptPii('13800138000'),
      phoneBlindIndex: 'bi-acc-p-' + suffix,
      dataScopeMode,
      roleBindings: { create: roleCodes.map((roleCode) => ({ roleCode, createdBy: '测试-勿用-seed' })) },
      projectScopes: { create: projectIds.map((projectId) => ({ projectId, createdBy: '测试-勿用-seed' })) },
    },
  });
  const login = await req('POST', '/api/v1/auth/login', { body: { username: staff.username, password: 'SgxTestPass!2026' } });
  expect(login.status).toBe(200);
  return (login.body.data as { accessToken: string }).accessToken;
}


async function seedBaseline() {
  const project = await prisma.project.create({
    data: { code: '测试-勿用-TIME-SX', name: '测试-勿用·时光序', contractedAreaSqm: '32015.20', handoverDate: new Date('2026-12-31'), occupancyTarget: '0.8000' },
  });
  baselineProjectId = project.id;
  const building15 = await prisma.building.create({ data: { projectId: project.id, code: '15', name: '测试-勿用·15栋', floorCount: 28, roomsPerFloor: 8 } });
  const building16 = await prisma.building.create({ data: { projectId: project.id, code: '16', name: '测试-勿用·16栋', floorCount: 28, roomsPerFloor: 8 } });
  const rows: Prisma.RoomCreateManyInput[] = [];
  for (const building of [building15, building16]) {
    for (let floor = 1; floor <= 28; floor += 1) {
      for (let unitNo = 1; unitNo <= 8; unitNo += 1) {
        rows.push({
          projectId: project.id,
          buildingId: building.id,
          roomNumber: DEFAULT_ROOM_NUMBER_GENERATOR.generate({ buildingCode: building.code, floor, unitNo }),
          floor,
          unitNo,
          layoutType: unitNo <= 6 ? 'TWO_BEDROOM' : 'THREE_BEDROOM',
          areaSqm: '25.00',
        });
      }
    }
  }
  await prisma.room.createMany({ data: rows });
  const mark = async (roomNumber: string, status: 'OCCUPIED' | 'AVAILABLE', readiness: boolean) => {
    const room = await prisma.room.findFirstOrThrow({ where: { projectId: project.id, roomNumber } });
    await prisma.room.update({ where: { id: room.id }, data: { status, readiness } });
    return room.id;
  };
  inLeaseRoomId = await mark('15-01-01', 'OCCUPIED', true);
  availableRoomId = await mark('15-01-02', 'AVAILABLE', true);
  const defaultRoom = await prisma.room.findFirstOrThrow({ where: { projectId: project.id, roomNumber: '15-01-04' } });
  defaultRoomId = defaultRoom.id;
  const empty = await prisma.project.create({
    data: { code: '测试-勿用-EMPTY-SX', name: '测试-勿用·空项目', contractedAreaSqm: '500.00', handoverDate: new Date('2026-12-31'), occupancyTarget: '0.8000' },
  });
  emptyProjectId = empty.id;
  const other = await prisma.project.create({
    data: { code: '测试-勿用-OTHER-SX', name: '测试-勿用·其他项目', contractedAreaSqm: '800.00', handoverDate: new Date('2026-12-31') },
  });
  otherProjectId = other.id;
  const otherBuilding = await prisma.building.create({ data: { projectId: other.id, code: '测试-勿用-别栋', name: '测试-勿用·别栋', floorCount: 1, roomsPerFloor: 1 } });
  await prisma.room.create({
    data: { projectId: other.id, buildingId: otherBuilding.id, roomNumber: '测试-勿用-别-101', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' },
  });
}

beforeAll(async () => {
  migratorPrisma = new PrismaService({ datasources: { db: { url: BASE_MIGRATOR_DB_URL } } });
  await migratorPrisma.$connect();
  await migratorPrisma.$executeRawUnsafe('CREATE SCHEMA IF NOT EXISTS "' + SCHEMA_NAME + '"');
  await migratorPrisma.$executeRawUnsafe('GRANT ALL ON SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: path.resolve(__dirname, '../..'), env: { ...process.env, DATABASE_URL: withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME) }, stdio: 'pipe' });
  await migratorPrisma.$executeRawUnsafe('GRANT USAGE ON SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
  await migratorPrisma.$executeRawUnsafe('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
  process.env.DATABASE_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
  app = await NestFactory.create<NestFastifyApplication>(PropertyAcceptanceAppModule, new FastifyAdapter({ logger: false }), { logger: false });
  await app.init();
  prisma = app.get(PrismaService);
  await seedBaseline();
});

afterAll(async () => {
  if (app) await app.close();
  if (migratorPrisma) {
    await migratorPrisma.$executeRawUnsafe('DROP SCHEMA IF EXISTS "' + SCHEMA_NAME + '" CASCADE');
    await migratorPrisma.$disconnect();
  }
});

describe('RQ-002 AC-1：448 间基线导入后的三级档案投影', () => {
  it('项目详情返回三独立面积、448/336/112 布局分布与双口径出租率（无 NaN）', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const res = await req('GET', '/api/v1/projects/' + baselineProjectId, { token });
    expect(res.status).toBe(200);
    const data = res.body.data as {
      contractedAreaSqm: string; cumulativeHandoverAreaSqm: string; roomAreaSumSqm: string; handoverDate: string; occupancyTarget: string | null;
      occupancy: { totalRooms: number; readyRooms: number; occupiedRooms: number; availableRooms: number; unclearedRooms: number; rateByReady: string | null; rateByTotal: string | null; denominatorPending: boolean; occupancyTarget: string | null; targetGapByReady: string | null; targetGapByTotal: string | null };
    };
    expect(data.contractedAreaSqm).toBe('32015.20');
    expect(data.cumulativeHandoverAreaSqm).toBe('0.00');
    expect(data.roomAreaSumSqm).toBe('11200.00');
    expect(data.roomAreaSumSqm).not.toBe(data.contractedAreaSqm);
    expect(data.handoverDate).toBe('2026-12-31');
    expect(data.occupancyTarget).toBe('0.8000');
    expect(data.occupancy).toEqual({
      totalRooms: 448, readyRooms: 2, occupiedRooms: 1, availableRooms: 1, unclearedRooms: 446,
      rateByReady: '0.5000', rateByTotal: '0.0022', denominatorPending: true, occupancyTarget: '0.8000',
      targetGapByReady: '0.3000', targetGapByTotal: '0.7978',
    });
    expect(res.raw.includes('NaN')).toBe(false);
    expect(await prisma.building.count({ where: { projectId: baselineProjectId } })).toBe(2);
    expect(await prisma.building.count({ where: { projectId: baselineProjectId, code: 'E2' } })).toBe(0);
    expect(await prisma.room.count({ where: { projectId: baselineProjectId } })).toBe(448);
    expect(await prisma.room.count({ where: { projectId: baselineProjectId, layoutType: 'TWO_BEDROOM' } })).toBe(336);
    expect(await prisma.room.count({ where: { projectId: baselineProjectId, layoutType: 'THREE_BEDROOM' } })).toBe(112);
  });

  it('房间列表按楼栋/楼层/布局筛选，缺省房号为 楼栋-两位楼层-两位序号', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const twoBedroom = await req('GET', '/api/v1/projects/' + baselineProjectId + '/rooms?layoutType=TWO_BEDROOM', { token });
    expect(twoBedroom.status).toBe(200);
    expect((twoBedroom.body.data as { total: number }).total).toBe(336);
    const threeBedroom = await req('GET', '/api/v1/projects/' + baselineProjectId + '/rooms?layoutType=THREE_BEDROOM', { token });
    expect((threeBedroom.body.data as { total: number }).total).toBe(112);
    const building16 = await prisma.building.findFirstOrThrow({ where: { projectId: baselineProjectId, code: '16' } });
    const building16Rooms = await req('GET', '/api/v1/projects/' + baselineProjectId + '/rooms?buildingId=' + building16.id, { token });
    expect(building16Rooms.status).toBe(200);
    expect((building16Rooms.body.data as { total: number }).total).toBe(224);
    const building15 = await prisma.building.findFirstOrThrow({ where: { projectId: baselineProjectId, code: '15' } });
    const firstFloor = await req('GET', '/api/v1/projects/' + baselineProjectId + '/rooms?buildingId=' + building15.id + '&floor=1', { token });
    expect(firstFloor.status).toBe(200);
    const items = (firstFloor.body.data as { items: Array<{ roomNumber: string; buildingCode: string }> }).items;
    expect(items).toHaveLength(8);
    expect(items[0].roomNumber).toBe('15-01-01');
    expect(items[3].roomNumber).toBe('15-01-04');
    expect(items[7].roomNumber).toBe('15-01-08');
    expect(items.every((item) => item.buildingCode === '15')).toBe(true);
  });
});

describe('RQ-002 AC-1：空项目零分母出租率与目标差值返回 null 而非 NaN', () => {
  it('totalRooms=0 且 readyRooms=0 时两个口径出租率与目标差值均为 null，占用率为空对象投影外保留目标值', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const res = await req('GET', '/api/v1/projects/' + emptyProjectId, { token });
    expect(res.status).toBe(200);
    const data = res.body.data as { roomAreaSumSqm: string; occupancyTarget: string | null; occupancy: { totalRooms: number; readyRooms: number; rateByReady: string | null; rateByTotal: string | null; occupancyTarget: string | null; targetGapByReady: string | null; targetGapByTotal: string | null; denominatorPending: boolean } };
    expect(data.roomAreaSumSqm).toBe('0.00');
    expect(data.occupancy.totalRooms).toBe(0);
    expect(data.occupancy.readyRooms).toBe(0);
    expect(data.occupancy.rateByReady).toBeNull();
    expect(data.occupancy.rateByTotal).toBeNull();
    expect(data.occupancy.occupancyTarget).toBe('0.8000');
    expect(data.occupancy.targetGapByReady).toBeNull();
    expect(data.occupancy.targetGapByTotal).toBeNull();
    expect(data.occupancy.denominatorPending).toBe(true);
    expect(res.raw.includes('NaN')).toBe(false);
  });
});

describe('RQ-002 AC-1：房号落库后不可变且项目内唯一', () => {
  it('PATCH 改房号 409 ROOM_NUMBER_IMMUTABLE 且原记录不变；重复房号 409 ROOM_NUMBER_DUPLICATED 且不落库', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const patch = await req('PATCH', '/api/v1/rooms/' + defaultRoomId, { token, body: { expectedVersion: 0, roomNumber: '15-01-99' }, idempotencyKey: randomUUID() });
    expect(patch.status).toBe(409);
    expect(patch.body.error?.code).toBe('ROOM_NUMBER_IMMUTABLE');
    const detail = await req('GET', '/api/v1/rooms/' + defaultRoomId, { token });
    const room = detail.body.data as { roomNumber: string; version: number };
    expect(room.roomNumber).toBe('15-01-04');
    expect(room.version).toBe(0);
    const building15 = await prisma.building.findFirstOrThrow({ where: { projectId: baselineProjectId, code: '15' } });
    const duplicate = await req('POST', '/api/v1/projects/' + baselineProjectId + '/rooms', {
      token,
      body: { buildingId: building15.id, floor: 2, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00', roomNumber: '15-01-04' },
      idempotencyKey: randomUUID(),
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error?.code).toBe('ROOM_NUMBER_DUPLICATED');
    expect(await prisma.room.count({ where: { projectId: baselineProjectId } })).toBe(448);
  });
});

describe('RQ-002 AC-4：vacant_days 为只读计算字段', () => {
  it('在租与可租房间 vacantDays 均为 0；today 可回显；PATCH 写入 vacantDays/vacant_days 400 VACANT_DAYS_READONLY 且零写入', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const inLease = await req('GET', '/api/v1/rooms/' + inLeaseRoomId, { token });
    expect(inLease.status).toBe(200);
    expect(inLease.body.data).toMatchObject({ status: 'OCCUPIED', vacantDays: 0, today: '2026-12-08' });
    const available = await req('GET', '/api/v1/rooms/' + availableRoomId, { token });
    expect(available.body.data).toMatchObject({ status: 'AVAILABLE', vacantDays: 0, today: '2026-12-08' });
    const explicitToday = await req('GET', '/api/v1/rooms/' + inLeaseRoomId + '?today=2026-12-20', { token });
    expect(explicitToday.body.data).toMatchObject({ today: '2026-12-20', vacantDays: 0 });
    const camel = await req('PATCH', '/api/v1/rooms/' + inLeaseRoomId, { token, body: { expectedVersion: 0, vacantDays: 3 }, idempotencyKey: randomUUID() });
    expect(camel.status).toBe(400);
    expect(camel.body.error?.code).toBe('VACANT_DAYS_READONLY');
    const nested = await req('PATCH', '/api/v1/rooms/' + inLeaseRoomId, { token, body: { expectedVersion: 0, meta: { vacant_days: 3 } }, idempotencyKey: randomUUID() });
    expect(nested.status).toBe(400);
    expect(nested.body.error?.code).toBe('VACANT_DAYS_READONLY');
    const detail = await req('GET', '/api/v1/rooms/' + inLeaseRoomId, { token });
    expect((detail.body.data as { version: number }).version).toBe(0);
  });
});

describe('RQ-002 权限与存在性：非内部主体 401、跨项目探测同构 403', () => {
  it('未认证访问项目与房间均 401 AUTH_UNAUTHORIZED（TENANT 403 口径待外部认证/读路径合入后收敛）', async () => {
    const project = await req('GET', '/api/v1/projects/' + baselineProjectId);
    expect(project.status).toBe(401);
    expect(project.body.error?.code).toBe('AUTH_UNAUTHORIZED');
    const room = await req('GET', '/api/v1/rooms/' + inLeaseRoomId);
    expect(room.status).toBe(401);
    expect(room.body.error?.code).toBe('AUTH_UNAUTHORIZED');
  });

  it('ASSIGNED_PROJECTS 账号跨项目读写与不存在 ID 探测统一 403 AUTH_FORBIDDEN，错误结构同构且零写入', async () => {
    const assignedToken = await createAndLogin(['LEASING'], [otherProjectId], 'ASSIGNED_PROJECTS');
    const project = await req('GET', '/api/v1/projects/' + baselineProjectId, { token: assignedToken });
    expect(project.status).toBe(403);
    expect(project.body.error?.code).toBe('AUTH_FORBIDDEN');
    expect(project.body.data).toBeUndefined();
    const rooms = await req('GET', '/api/v1/projects/' + baselineProjectId + '/rooms', { token: assignedToken });
    expect(rooms.status).toBe(403);
    expect(rooms.body.error?.code).toBe('AUTH_FORBIDDEN');
    const room = await req('GET', '/api/v1/rooms/' + inLeaseRoomId, { token: assignedToken });
    expect(room.status).toBe(403);
    expect(room.body.error?.code).toBe('AUTH_FORBIDDEN');
    const missingProject = await req('GET', '/api/v1/projects/' + randomUUID(), { token: assignedToken });
    const missingRoom = await req('GET', '/api/v1/rooms/' + randomUUID(), { token: assignedToken });
    expect(missingProject.status).toBe(403);
    expect(missingRoom.status).toBe(403);
    expect(missingProject.body.error).toEqual(project.body.error);
    expect(missingRoom.body.error).toEqual(room.body.error);
    expect(missingProject.body.data).toBeUndefined();
    expect(missingRoom.body.data).toBeUndefined();
    const allProjectsToken = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const otherBuilding = await prisma.building.findFirstOrThrow({ where: { projectId: otherProjectId, code: '测试-勿用-别栋' } });
    const crossFilter = await req('GET', '/api/v1/projects/' + baselineProjectId + '/rooms?buildingId=' + otherBuilding.id, { token: allProjectsToken });
    expect(crossFilter.status).toBe(403);
    expect(crossFilter.body.error?.code).toBe('AUTH_FORBIDDEN');
    expect(await prisma.room.count({ where: { projectId: baselineProjectId } })).toBe(448);
  });
});

describe('RQ-002 契约：十进制字符串、比率四位、金额两位且无 NaN', () => {
  it('项目详情与房间详情所有度量字段均为十进制字符串，比率四位、金额两位', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const project = await req('GET', '/api/v1/projects/' + baselineProjectId, { token });
    const data = project.body.data as { contractedAreaSqm: unknown; roomAreaSumSqm: unknown; occupancy: { rateByReady: unknown; rateByTotal: unknown; targetGapByReady: unknown } };
    expect(typeof data.contractedAreaSqm).toBe('string');
    expect(data.contractedAreaSqm).toMatch(/^\d+\.\d{2}$/);
    expect(typeof data.roomAreaSumSqm).toBe('string');
    expect(data.roomAreaSumSqm).toMatch(/^\d+\.\d{2}$/);
    expect(data.occupancy.rateByReady).toMatch(/^\d+\.\d{4}$/);
    expect(data.occupancy.rateByTotal).toMatch(/^\d+\.\d{4}$/);
    expect(data.occupancy.targetGapByReady).toMatch(/^-?\d+\.\d{4}$/);
    expect(project.raw.includes('NaN')).toBe(false);
    const room = await req('GET', '/api/v1/rooms/' + defaultRoomId, { token });
    const roomData = room.body.data as { areaSqm: unknown; vacantDays: unknown; monthlyRent: unknown };
    expect(typeof roomData.areaSqm).toBe('string');
    expect(roomData.areaSqm).toMatch(/^\d+\.\d{2}$/);
    expect(roomData.vacantDays).toBe(0);
    expect(roomData.monthlyRent).toBeNull();
    const list = await req('GET', '/api/v1/projects/' + baselineProjectId + '/rooms', { token });
    const items = (list.body.data as { items: Array<{ areaSqm: unknown }> }).items;
    expect(items).toHaveLength(448);
    expect(items.every((item) => typeof item.areaSqm === 'string' && /^\d+\.\d{2}$/.test(item.areaSqm as string))).toBe(true);
  });
});
