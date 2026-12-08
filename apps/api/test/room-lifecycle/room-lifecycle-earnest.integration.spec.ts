import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { calculateEarnestOffset } from '@sgx/domain-rules/room-lifecycle';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { encryptPii, hashPassword } from '../../src/auth/auth-crypto';
import { AuthModule } from '../../src/auth/auth.module';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { HealthController } from '../../src/health.controller';
import { RoomLifecycleModule } from '../../src/room-lifecycle/room-lifecycle.module';

type StaffRole = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER';
type DataScopeMode = 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS';
type DepositPayload = { depositId: string; roomId: string; tenantId: string; amount: string; status: string; offsetMode: string | null; refundAmount: string | null; version: number; receivedAt: string; settledAt: string | null };

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = `sgx_test_room_earnest_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const url = new URL(rawUrl);
  url.searchParams.set('schema', schema);
  return url.toString();
};
const clock = createFixedClock('2026-12-08');

@Module({
  imports: [AuthModule.forRoot(clock), RoomLifecycleModule.forRoot({ clock })],
  controllers: [HealthController],
  providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }],
})
class RoomEarnestAppModule {}

let app: NestFastifyApplication;
let prisma: PrismaService;
let migratorPrisma: PrismaService;
let projectId: string;
let roomId: string;
let tenantId: string;
let otherProjectRoomId: string;
let otherProjectTenantId: string;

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
      username: `测试-勿用-room-earnest-${suffix}`,
      passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-档案'),
      nameBlindIndex: `bi-re-n-${suffix}`,
      phoneCipher: encryptPii('13800138000'),
      phoneBlindIndex: `bi-re-p-${suffix}`,
      dataScopeMode,
      roleBindings: { create: roleCodes.map((roleCode) => ({ roleCode, createdBy: '测试-勿用-seed' })) },
      projectScopes: { create: scopedProjectIds.map((scopedProjectId) => ({ projectId: scopedProjectId, createdBy: '测试-勿用-seed' })) },
    },
  });
  const login = await req('POST', '/api/v1/auth/login', { body: { username: staff.username, password: 'SgxTestPass!2026' } });
  expect(login.status).toBe(200);
  return (login.body.data as { accessToken: string }).accessToken;
}

const receive = (token: string, body: Record<string, unknown>, idempotencyKey: string = randomUUID(), targetRoomId: string = roomId) =>
  req('POST', `/api/v1/rooms/${targetRoomId}/earnest-deposits`, { token, body, idempotencyKey });
const settle = (token: string, depositId: string, body: Record<string, unknown>, idempotencyKey: string = randomUUID()) =>
  req('POST', `/api/v1/earnest-deposits/${depositId}/settle`, { token, body, idempotencyKey });

async function createTenant(targetProjectId: string, suffix: string) {
  const household = await prisma.tenantHousehold.create({ data: { projectId: targetProjectId, householdKeyCipher: encryptPii(`测试-勿用-户-${suffix}`), householdBlindIndex: `bi-re-h-${suffix}` } });
  return prisma.tenant.create({
    data: {
      projectId: targetProjectId, householdId: household.id, archiveLabel: `测试-勿用-租客-${suffix}`,
      nameCipher: encryptPii('测试-勿用-姓名'), nameBlindIndex: `bi-re-nm-${suffix}`,
      idCardCipher: encryptPii('110101199001011234'), idCardBlindIndex: `bi-re-id-${suffix}`,
      phoneCipher: encryptPii('13800138000'), phoneBlindIndex: `bi-re-ph-${suffix}`,
      gender: 'FEMALE', birthDate: new Date('1990-01-01'), maritalStatus: 'UNMARRIED', workCity: '测试-勿用-城市',
      ownsHighTechZoneProperty: false, emergencyNameCipher: encryptPii('测试-勿用-紧急'), emergencyPhoneCipher: encryptPii('13900139000'),
      emergencyRelation: '父母', stage: 'PENDING_INITIAL',
    },
  });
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
  app = await NestFactory.create<NestFastifyApplication>(RoomEarnestAppModule, new FastifyAdapter({ logger: false }), { logger: false });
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
  const project = await prisma.project.create({ data: { code: `测试-勿用-P-RE-${suffix}`, name: '测试-勿用-定金项目', contractedAreaSqm: '32015.20', handoverDate: new Date('2026-12-31') } });
  projectId = project.id;
  const building = await prisma.building.create({ data: { projectId, code: '测试-勿用-15栋', name: '测试-勿用-15栋', floorCount: 28, roomsPerFloor: 8 } });
  const room = await prisma.room.create({ data: { projectId, buildingId: building.id, roomNumber: '测试-勿用-R193E', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '60.00', readiness: true } });
  roomId = room.id;
  tenantId = (await createTenant(projectId, suffix)).id;
  const otherProject = await prisma.project.create({ data: { code: `测试-勿用-P-RE-OTHER-${suffix}`, name: '测试-勿用-其它项目', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-31') } });
  const otherBuilding = await prisma.building.create({ data: { projectId: otherProject.id, code: '测试-勿用-16栋', name: '测试-勿用-16栋', floorCount: 5, roomsPerFloor: 6 } });
  otherProjectRoomId = (await prisma.room.create({ data: { projectId: otherProject.id, buildingId: otherBuilding.id, roomNumber: '测试-勿用-R193F', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '60.00' } })).id;
  otherProjectTenantId = (await createTenant(otherProject.id, `other-${suffix}`)).id;
});

describe('RQ-004 AC-2 留房定金收取、抵扣与审计（真 PG16）', () => {
  it('收取 500.00 定金并写 0.00→500.00 审计，幂等重放不重复写，重复收定返回 409', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const key = randomUUID();
    const first = await receive(token, { tenantId, remark: '测试-勿用-收定' }, key);
    expect(first.status).toBe(201);
    const payload = first.body.data as DepositPayload;
    expect(payload).toMatchObject({ roomId, tenantId, amount: '500.00', status: 'HELD', offsetMode: null, version: 0, settledAt: null });
    const replay = await receive(token, { tenantId, remark: '测试-勿用-收定' }, key);
    expect(replay.status).toBe(201);
    expect(replay.body.data).toEqual(first.body.data);
    const audits = await prisma.auditLog.findMany({ where: { actionCode: 'earnest:manage', resourceId: roomId }, orderBy: { seqNo: 'asc' } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ resourceType: 'ROOM', projectId, roomId });
    expect(audits[0].amountBefore?.toFixed(2)).toBe('0.00');
    expect(audits[0].amountAfter?.toFixed(2)).toBe('500.00');
    expect(audits[0].actorNameMasked).not.toContain('测试-勿用');
    const duplicate = await receive(token, { tenantId });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error?.code).toBe('DEPOSIT_ALREADY_PAID');
    expect(await prisma.roomEarnestDeposit.count({ where: { roomId } })).toBe(1);
  });

  it('未认证 401，财务与待确认角色 403，跨项目房间/租客 403，缺或过短幂等键 400 且零写入', async () => {
    const leasing = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const anonymous = await receive(undefined as unknown as string, { tenantId });
    expect(anonymous.status).toBe(401);
    const finance = await createAndLogin(['FINANCE'], [], 'ALL_PROJECTS');
    expect((await receive(finance, { tenantId })).status).toBe(403);
    expect((await receive(finance, { tenantId })).body.error?.code).toBe('AUTH_FORBIDDEN');
    const manager = await createAndLogin(['BUSINESS_MANAGER'], [], 'ALL_PROJECTS');
    expect((await receive(manager, { tenantId })).status).toBe(403);
    const crossProject = await createAndLogin(['LEASING'], [otherProjectRoomId], 'ASSIGNED_PROJECTS');
    const crossRoom = await receive(crossProject, { tenantId });
    expect(crossRoom.status).toBe(403);
    expect(crossRoom.body.error?.code).toBe('AUTH_FORBIDDEN');
    const crossTenant = await receive(leasing, { tenantId: otherProjectTenantId });
    expect(crossTenant.status).toBe(403);
    expect(crossTenant.body.error?.code).toBe('AUTH_FORBIDDEN');
    const missingKey = await req('POST', `/api/v1/rooms/${roomId}/earnest-deposits`, { token: leasing, body: { tenantId } });
    expect(missingKey.status).toBe(400);
    expect(missingKey.body.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const shortKey = await receive(leasing, { tenantId }, 'short-key');
    expect(shortKey.status).toBe(400);
    expect(shortKey.body.error?.code).toBe('IDEMPOTENCY_KEY_TOO_SHORT');
    expect(await prisma.roomEarnestDeposit.count({ where: { roomId } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { actionCode: 'earnest:manage', resourceId: roomId } })).toBe(0);
  });

  it('退还/没收/抵扣处理：抵扣方式必填、版本冲突 409、重复抵扣 409、审计 500.00→0.00', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const received = await receive(token, { tenantId });
    expect(received.status).toBe(201);
    const depositId = (received.body.data as DepositPayload).depositId;
    const missingMode = await settle(token, depositId, { action: 'OFFSET', reason: '测试-勿用-抵扣', expectedVersion: 0 });
    expect(missingMode.status).toBe(400);
    expect(missingMode.body.error?.code).toBe('DEPOSIT_OFFSET_MODE_REQUIRED');
    const stale = await settle(token, depositId, { action: 'REFUND', reason: '测试-勿用-退款', expectedVersion: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error?.code).toBe('VERSION_CONFLICT');
    const refunded = await settle(token, depositId, { action: 'REFUND', reason: '测试-勿用-退款', expectedVersion: 0 });
    expect(refunded.status).toBe(200);
    expect(refunded.body.data).toMatchObject({ status: 'REFUNDED', refundAmount: '500.00', offsetMode: null, version: 1 });
    const afterRefund = await settle(token, depositId, { action: 'REFUND', reason: '测试-勿用-退款', expectedVersion: 1 });
    expect(afterRefund.status).toBe(409);
    expect(afterRefund.body.error?.code).toBe('ROOM_STATUS_TRANSITION_INVALID');
    const audits = await prisma.auditLog.findMany({ where: { actionCode: 'earnest:manage', resourceId: roomId }, orderBy: { seqNo: 'asc' } });
    expect(audits).toHaveLength(2);
    expect(audits[1].amountBefore?.toFixed(2)).toBe('500.00');
    expect(audits[1].amountAfter?.toFixed(2)).toBe('0.00');
    expect(await prisma.roomEarnestDeposit.findUniqueOrThrow({ where: { id: depositId } })).toMatchObject({ status: 'REFUNDED', version: 1 });

    const second = await receive(token, { tenantId });
    expect(second.status).toBe(201);
    const offsetId = (second.body.data as DepositPayload).depositId;
    const offset = await settle(token, offsetId, { action: 'OFFSET', offsetMode: 'RENT', contractId: randomUUID(), reason: '测试-勿用-抵扣房租', expectedVersion: 0 });
    expect(offset.status).toBe(200);
    expect(offset.body.data).toMatchObject({ status: 'OFFSET', offsetMode: 'RENT', refundAmount: '0.00', version: 1 });
    const duplicateOffset = await settle(token, offsetId, { action: 'OFFSET', offsetMode: 'RENT', reason: '测试-勿用-重复抵扣', expectedVersion: 1 });
    expect(duplicateOffset.status).toBe(409);
    expect(duplicateOffset.body.error?.code).toBe('DEPOSIT_ALREADY_OFFSET');
    const forfeitRoom = await prisma.room.create({ data: { projectId, buildingId: (await prisma.building.findFirstOrThrow({ where: { projectId } })).id, roomNumber: '测试-勿用-R193G', floor: 2, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '60.00' } });
    const third = await receive(token, { tenantId }, randomUUID(), forfeitRoom.id);
    const forked = await settle(token, (third.body.data as DepositPayload).depositId, { action: 'FORFEIT', reason: '测试-勿用-反悔', expectedVersion: 0 });
    expect(forked.status).toBe(200);
    expect(forked.body.data).toMatchObject({ status: 'FORFEITED', refundAmount: '0.00', version: 1 });
  });

  it('同一房间并发收定仅一笔成功，另一笔 409 DEPOSIT_ALREADY_PAID', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const results = await Promise.all([receive(token, { tenantId }), receive(token, { tenantId })]);
    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    const rejected = results.find((result) => result.status === 409);
    expect(rejected?.body.error?.code).toBe('DEPOSIT_ALREADY_PAID');
    expect(await prisma.roomEarnestDeposit.count({ where: { roomId, status: 'HELD' } })).toBe(1);
  });

  it('AC-2 签约当天实收 4100.00：RENT 与 DEPOSIT 两种抵扣方向分账一致', () => {
    const rentMode = calculateEarnestOffset({ monthlyRent: '1200.00', offsetMode: 'RENT' });
    expect(rentMode).toMatchObject({ firstPeriodRentGross: '3600.00', rentOffset: '500.00', firstPeriodRentNet: '3100.00', depositOffset: '0.00', depositNet: '1000.00', firstDayTotal: '4100.00' });
    const depositMode = calculateEarnestOffset({ monthlyRent: '1200.00', offsetMode: 'DEPOSIT' });
    expect(depositMode).toMatchObject({ firstPeriodRentNet: '3600.00', depositOffset: '500.00', depositNet: '500.00', firstDayTotal: '4100.00' });
  });
});