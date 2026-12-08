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
import { RoomLifecycleModule } from '../../src/room-lifecycle/room-lifecycle.module';
import type { CheckoutSettlementReadPort } from '../../src/room-lifecycle/room-lifecycle.ports';

type StaffRole = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER';
type DataScopeMode = 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS';
type StatusBody = { eventType: string; reason: string; contractId?: string; checkoutId?: string; expectedVersion: number };
type HistoryRow = { from: string; to: string; eventType: string; actor: { actorType: string; actorId: string; nameMasked: string }; reason: string; at: string };

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = `sgx_test_room_lifecycle_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const url = new URL(rawUrl);
  url.searchParams.set('schema', schema);
  return url.toString();
};
const clock = createFixedClock('2026-12-08');
const stubSettlement: CheckoutSettlementReadPort = { isApprovedAndSettled: async () => true };

@Module({
  imports: [AuthModule.forRoot(clock), RoomLifecycleModule.forRoot({ clock, checkoutSettlement: stubSettlement })],
  controllers: [HealthController],
  providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }],
})
class RoomLifecycleAppModule {}

let app: NestFastifyApplication;
let prisma: PrismaService;
let migratorPrisma: PrismaService;
let projectId: string;
let roomId: string;
let unpricedRoomId: string;
let otherProjectRoomId: string;

async function req(method: 'GET' | 'POST', url: string, opts?: { token?: string; body?: unknown; idempotencyKey?: string }) {
  const headers: Record<string, string> = {};
  if (opts?.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts?.body !== undefined) headers['content-type'] = 'application/json';
  if (opts?.idempotencyKey !== undefined) headers['idempotency-key'] = opts.idempotencyKey;
  const res = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts?.body === undefined ? undefined : JSON.stringify(opts.body) });
  return { status: res.statusCode, body: res.json() as { data?: unknown; error?: { code: string; message: string; details?: unknown } } };
}

async function createAndLogin(roleCodes: StaffRole[], scopedProjectIds: string[], dataScopeMode: DataScopeMode) {
  const suffix = randomUUID().slice(0, 8);
  const staff = await prisma.staffAccount.create({
    data: {
      username: `测试-勿用-room-lifecycle-${suffix}`,
      passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-档案'),
      nameBlindIndex: `bi-rl-n-${suffix}`,
      phoneCipher: encryptPii('13800138000'),
      phoneBlindIndex: `bi-rl-p-${suffix}`,
      dataScopeMode,
      roleBindings: { create: roleCodes.map((roleCode) => ({ roleCode, createdBy: '测试-勿用-seed' })) },
      projectScopes: { create: scopedProjectIds.map((scopedProjectId) => ({ projectId: scopedProjectId, createdBy: '测试-勿用-seed' })) },
    },
  });
  const login = await req('POST', '/api/v1/auth/login', { body: { username: staff.username, password: 'SgxTestPass!2026' } });
  expect(login.status).toBe(200);
  return (login.body.data as { accessToken: string }).accessToken;
}

const statusBody = (eventType: string, expectedVersion: number, extra: Record<string, unknown> = {}): StatusBody => ({
  eventType,
  reason: '测试-勿用-房态流转',
  expectedVersion,
  ...extra,
});

const transition = (token: string, body: StatusBody, idempotencyKey: string = randomUUID(), targetRoomId: string = roomId) =>
  req('POST', `/api/v1/rooms/${targetRoomId}/status-transitions`, { token, body, idempotencyKey });

beforeAll(async () => {
  migratorPrisma = new PrismaService({ datasources: { db: { url: BASE_MIGRATOR_DB_URL } } });
  await migratorPrisma.$connect();
  await migratorPrisma.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${SCHEMA_NAME}"`);
  await migratorPrisma.$executeRawUnsafe(`GRANT ALL ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: path.resolve(__dirname, '../..'), env: { ...process.env, DATABASE_URL: withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME) }, stdio: 'pipe' });
  await migratorPrisma.$executeRawUnsafe(`GRANT USAGE ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  await migratorPrisma.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  process.env.DATABASE_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
  app = await NestFactory.create<NestFastifyApplication>(RoomLifecycleAppModule, new FastifyAdapter({ logger: false }), { logger: false });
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
  const project = await prisma.project.create({ data: { code: `测试-勿用-P-RL-${suffix}`, name: '测试-勿用-房态项目', contractedAreaSqm: '32015.20', handoverDate: new Date('2026-12-31') } });
  projectId = project.id;
  const building = await prisma.building.create({ data: { projectId, code: '测试-勿用-15栋', name: '测试-勿用-15栋', floorCount: 28, roomsPerFloor: 8 } });
  const readyRoom = await prisma.room.create({ data: { projectId, buildingId: building.id, roomNumber: '测试-勿用-R193', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '60.00', readiness: true } });
  roomId = readyRoom.id;
  await prisma.roomPricing.create({ data: { roomId, projectId, unitPrice: '18.00', pricingStatus: 'PRICED' } });
  const unpricedRoom = await prisma.room.create({ data: { projectId, buildingId: building.id, roomNumber: '测试-勿用-R193B', floor: 1, unitNo: 2, layoutType: 'THREE_BEDROOM', areaSqm: '80.00', readiness: false } });
  unpricedRoomId = unpricedRoom.id;
  const otherProject = await prisma.project.create({ data: { code: `测试-勿用-P-RL-OTHER-${suffix}`, name: '测试-勿用-其它项目', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-31') } });
  const otherBuilding = await prisma.building.create({ data: { projectId: otherProject.id, code: '测试-勿用-16栋', name: '测试-勿用-16栋', floorCount: 5, roomsPerFloor: 6 } });
  const otherRoom = await prisma.room.create({ data: { projectId: otherProject.id, buildingId: otherBuilding.id, roomNumber: '测试-勿用-R193C', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '60.00' } });
  otherProjectRoomId = otherRoom.id;
});

describe('RQ-004 AC-1 房态状态机、历史回放与审计（真 PG16）', () => {
  it('合法链路 可租→在租→退租中→可租，历史升序、审计金额为 null、同幂等键重放不重复写', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const prepareKey = randomUUID();
    const prepare = await transition(token, statusBody('PREPARE_READY', 0), prepareKey);
    expect(prepare.status).toBe(200);
    expect(prepare.body.data).toMatchObject({ from: 'UNCLEARED', to: 'AVAILABLE', status: 'AVAILABLE', version: 1, eventType: 'PREPARE_READY' });
    const replay = await transition(token, statusBody('PREPARE_READY', 0), prepareKey);
    expect(replay.status).toBe(200);
    expect(replay.body.data).toEqual(prepare.body.data);

    clock.advanceMs(1_000);
    const checkIn = await transition(token, statusBody('CHECK_IN', 1, { contractId: randomUUID() }));
    expect(checkIn.status).toBe(200);
    expect(checkIn.body.data).toMatchObject({ from: 'AVAILABLE', to: 'OCCUPIED', status: 'OCCUPIED', version: 2, eventType: 'CHECK_IN' });
    clock.advanceMs(1_000);
    const startCheckout = await transition(token, statusBody('START_CHECKOUT', 2, { contractId: randomUUID() }));
    expect(startCheckout.status).toBe(200);
    expect(startCheckout.body.data).toMatchObject({ from: 'OCCUPIED', to: 'CHECKING_OUT', status: 'CHECKING_OUT', version: 3, eventType: 'START_CHECKOUT' });
    clock.advanceMs(1_000);
    const checkoutId = randomUUID();
    const complete = await transition(token, statusBody('COMPLETE_CHECKOUT', 3, { checkoutId }));
    expect(complete.status).toBe(200);
    expect(complete.body.data).toMatchObject({ from: 'CHECKING_OUT', to: 'AVAILABLE', status: 'AVAILABLE', version: 4, eventType: 'COMPLETE_CHECKOUT' });

    const historyRes = await req('GET', `/api/v1/rooms/${roomId}/status-history`, { token });
    expect(historyRes.status).toBe(200);
    const history = historyRes.body.data as HistoryRow[];
    expect(history).toHaveLength(4);
    expect(history.map((row) => row.eventType)).toEqual(['PREPARE_READY', 'CHECK_IN', 'START_CHECKOUT', 'COMPLETE_CHECKOUT']);
    expect(history.map((row) => row.from)).toEqual(['UNCLEARED', 'AVAILABLE', 'OCCUPIED', 'CHECKING_OUT']);
    expect(history.map((row) => row.to)).toEqual(['AVAILABLE', 'OCCUPIED', 'CHECKING_OUT', 'AVAILABLE']);
    expect(history[0].actor.actorType).toBe('INTERNAL_STAFF');
    expect(history[0].reason).toBe('测试-勿用-房态流转');
    for (let index = 1; index < history.length; index += 1) expect(history[index - 1].at <= history[index].at).toBe(true);

    const audits = await prisma.auditLog.findMany({ where: { actionCode: 'room:status_change', resourceId: roomId }, orderBy: { seqNo: 'asc' } });
    expect(audits).toHaveLength(4);
    expect(audits.every((row) => row.amountBefore === null && row.amountAfter === null && row.deltaAmount === null)).toBe(true);
    expect(audits.every((row) => row.projectId === projectId && row.roomId === roomId && row.actorType === 'INTERNAL_STAFF')).toBe(true);
    expect(audits[0].actorNameMasked).not.toContain('测试-勿用');
  });

  it('非法跳态与未配完/未定价返回 409，未认证 401，财务与跨项目写/读统一 403，且零写入', async () => {
    const leasing = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const illegal = await transition(leasing, statusBody('CHECK_IN', 0));
    expect(illegal.status).toBe(409);
    expect(illegal.body.error?.code).toBe('ROOM_STATUS_TRANSITION_INVALID');
    const unpriced = await transition(leasing, statusBody('PREPARE_READY', 0), randomUUID(), unpricedRoomId);
    expect(unpriced.status).toBe(409);
    expect(unpriced.body.error?.code).toBe('ROOM_STATUS_TRANSITION_INVALID');

    const anonymous = await transition(undefined as unknown as string, statusBody('PREPARE_READY', 0));
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.error?.code).toBe('AUTH_UNAUTHORIZED');
    const financeToken = await createAndLogin(['FINANCE'], [], 'ALL_PROJECTS');
    const financeWrite = await transition(financeToken, statusBody('PREPARE_READY', 0));
    expect(financeWrite.status).toBe(403);
    expect(financeWrite.body.error?.code).toBe('AUTH_FORBIDDEN');
    const financeRead = await req('GET', `/api/v1/rooms/${roomId}/status-history`, { token: financeToken });
    expect(financeRead.status).toBe(200);
    const managerToken = await createAndLogin(['BUSINESS_MANAGER'], [], 'ALL_PROJECTS');
    const pendingRead = await req('GET', `/api/v1/rooms/${roomId}/status-history`, { token: managerToken });
    expect(pendingRead.status).toBe(403);
    expect(pendingRead.body.error?.code).toBe('AUTH_FORBIDDEN');
    const crossProjectToken = await createAndLogin(['LEASING'], [otherProjectRoomId], 'ASSIGNED_PROJECTS');
    const crossWrite = await transition(crossProjectToken, statusBody('PREPARE_READY', 0));
    expect(crossWrite.status).toBe(403);
    expect(crossWrite.body.error?.code).toBe('AUTH_FORBIDDEN');
    const crossRead = await req('GET', `/api/v1/rooms/${roomId}/status-history`, { token: crossProjectToken });
    expect(crossRead.status).toBe(403);
    expect(crossRead.body.error?.code).toBe('AUTH_FORBIDDEN');

    const missingKey = await req('POST', `/api/v1/rooms/${roomId}/status-transitions`, { token: leasing, body: statusBody('PREPARE_READY', 0) });
    expect(missingKey.status).toBe(400);
    expect(missingKey.body.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const shortKey = await transition(leasing, statusBody('PREPARE_READY', 0), 'short-key');
    expect(shortKey.status).toBe(400);
    expect(shortKey.body.error?.code).toBe('IDEMPOTENCY_KEY_TOO_SHORT');
    expect(await prisma.roomStatusHistory.count({ where: { roomId } })).toBe(0);
    expect(await prisma.room.findUniqueOrThrow({ where: { id: roomId } })).toMatchObject({ status: 'UNCLEARED', version: 0 });
  });

  it('expectedVersion 与房间当前版本不一致返回 409 VERSION_CONFLICT 且版本不推进', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    expect((await transition(token, statusBody('PREPARE_READY', 0))).status).toBe(200);
    const stale = await transition(token, statusBody('CHECK_IN', 0, { contractId: randomUUID() }));
    expect(stale.status).toBe(409);
    expect(stale.body.error?.code).toBe('VERSION_CONFLICT');
    expect(await prisma.room.findUniqueOrThrow({ where: { id: roomId } })).toMatchObject({ status: 'AVAILABLE', version: 1 });
    const fresh = await transition(token, statusBody('CHECK_IN', 1, { contractId: randomUUID() }));
    expect(fresh.status).toBe(200);
    expect(fresh.body.data).toMatchObject({ status: 'OCCUPIED', version: 2 });
  });

  it('GET 历史：空历史返回空数组，按 occurredAt 升序回放 from/to/actor/reason/at', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const empty = await req('GET', `/api/v1/rooms/${roomId}/status-history`, { token });
    expect(empty.status).toBe(200);
    expect(empty.body.data).toEqual([]);
    const base = new Date('2026-12-08T01:00:00.000Z').getTime();
    const seeded = [
      { fromStatus: 'UNCLEARED' as const, toStatus: 'AVAILABLE' as const, eventType: 'PREPARE_READY' },
      { fromStatus: 'AVAILABLE' as const, toStatus: 'OCCUPIED' as const, eventType: 'CHECK_IN' },
      { fromStatus: 'OCCUPIED' as const, toStatus: 'CHECKING_OUT' as const, eventType: 'START_CHECKOUT' },
    ];
    for (const [index, row] of seeded.entries()) {
      await prisma.roomStatusHistory.create({
        data: {
          projectId,
          roomId,
          fromStatus: row.fromStatus,
          toStatus: row.toStatus,
          eventType: row.eventType,
          actorType: 'INTERNAL_STAFF',
          actorId: '测试-勿用-actor',
          actorNameMasked: '测**',
          reason: `测试-勿用-历史-${index}`,
          idempotencyKey: randomUUID(),
          occurredAt: new Date(base + index * 3_600_000),
        },
      });
    }
    const res = await req('GET', `/api/v1/rooms/${roomId}/status-history`, { token });
    expect(res.status).toBe(200);
    const history = res.body.data as HistoryRow[];
    expect(history).toHaveLength(3);
    expect(history.map((row) => row.eventType)).toEqual(['PREPARE_READY', 'CHECK_IN', 'START_CHECKOUT']);
    expect(history.map((row) => row.reason)).toEqual(['测试-勿用-历史-0', '测试-勿用-历史-1', '测试-勿用-历史-2']);
    expect(history[0]).toMatchObject({ from: 'UNCLEARED', to: 'AVAILABLE' });
    expect(history[0].actor).toMatchObject({ actorType: 'INTERNAL_STAFF', actorId: '测试-勿用-actor', nameMasked: '测**' });
    expect(history[0].at).toBe('2026-12-08T01:00:00.000Z');
  });
});
