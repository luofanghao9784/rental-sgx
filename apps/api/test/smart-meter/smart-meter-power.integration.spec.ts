import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuthModule } from '../../src/auth/auth.module';
import { encryptPii, hashPassword } from '../../src/auth/auth-crypto';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { DomainHttpException } from '../../src/common/http-envelope';
import { MeterPowerService } from '../../src/smart-meter/meter-power.service';
import { SmartMeterModule } from '../../src/smart-meter/smart-meter.module';
import type { MeterTenantRoomAccessPort, MeterTenantRoomAccessQuery } from '../../src/smart-meter/tenant-room-access.port';

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = `sgx_test_smeter_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const u = new URL(rawUrl);
  u.searchParams.set('schema', schema);
  return u.toString();
};
const TEST_DB_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
const MIGRATOR_DB_URL = withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME);
const clock = createFixedClock('2026-12-08');
const SEED_PREFIX = '测试-勿用';

/** 租客「本人房间」判定端口桩：默认全拒（生产默认 fail-closed），测试按需放行。 */
const tenantRoomAllowlist = new Set<string>();
const tenantRoomAccessPort: MeterTenantRoomAccessPort = {
  async canAccessTenantRoom(query: MeterTenantRoomAccessQuery): Promise<boolean> {
    return tenantRoomAllowlist.has(`${query.tenantProfileId}:${query.roomId}`);
  },
};

@Module({
  imports: [AuthModule.forRoot(clock), SmartMeterModule.forRoot({ clock, tenantRoomAccessPort })],
  providers: [
    PrismaService,
    { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
    { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter },
  ],
})
class TestSmartMeterAppModule {}

let app: NestFastifyApplication;
let prisma: PrismaService;
let migratorPrisma: PrismaService;
let powerService: MeterPowerService;

async function expectDomainError(run: () => Promise<unknown>, status: number, code: string): Promise<void> {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    expect((error as DomainHttpException).getStatus()).toBe(status);
    expect((error as DomainHttpException).errorCode).toBe(code);
    return;
  }
  throw new Error('预期抛出 DomainHttpException，实际成功');
}

async function req(method: 'GET' | 'POST' | 'PUT', url: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string> }) {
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

interface ProjectTree { projectId: string; buildingId: string; roomId: string }

async function createProjectTree(suffix = randomUUID().slice(0, 8)): Promise<ProjectTree> {
  const project = await prisma.project.create({
    data: {
      code: `${SEED_PREFIX}-PRJ-${suffix}`,
      name: `${SEED_PREFIX}-项目-${suffix}`,
      contractedAreaSqm: '1000.00',
      handoverDate: new Date('2026-12-01'),
    },
  });
  const building = await prisma.building.create({
    data: {
      projectId: project.id,
      code: `${SEED_PREFIX}-B-${suffix}`,
      name: `${SEED_PREFIX}-楼栋-${suffix}`,
      floorCount: 1,
      roomsPerFloor: 1,
    },
  });
  const room = await prisma.room.create({
    data: {
      projectId: project.id,
      buildingId: building.id,
      roomNumber: '101',
      floor: 1,
      unitNo: 1,
      layoutType: 'TWO_BEDROOM',
      areaSqm: '25.00',
    },
  });
  return { projectId: project.id, buildingId: building.id, roomId: room.id };
}

async function createMeter(tree: ProjectTree, options?: { meterNo?: string; gatewayMode?: 'SIMULATED_STUB' | 'REAL_GATEWAY'; balanceYuan?: string; lastReadingKwh?: string }) {
  return prisma.smartMeter.create({
    data: {
      projectId: tree.projectId,
      buildingId: tree.buildingId,
      roomId: tree.roomId,
      meterNo: options?.meterNo ?? `${SEED_PREFIX}-MTR-${randomUUID().slice(0, 8)}`,
      vendorCode: 'SIMULATED',
      gatewayMode: options?.gatewayMode ?? 'SIMULATED_STUB',
      balanceYuan: options?.balanceYuan ?? '0.00',
      lastReadingKwh: options?.lastReadingKwh ?? '0.0000',
    },
  });
}

async function loginStaff(roles: Array<'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER'>, projectIds: string[], suffix = randomUUID().slice(0, 8)): Promise<{ token: string; staffId: string }> {
  const username = `${SEED_PREFIX}-staff-${suffix}`;
  const staff = await prisma.staffAccount.create({
    data: {
      username,
      passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii(`${SEED_PREFIX}-员工`),
      nameBlindIndex: `${SEED_PREFIX}-bi-sn-${suffix}`,
      phoneCipher: encryptPii('13800138000'),
      phoneBlindIndex: `${SEED_PREFIX}-bi-sp-${suffix}`,
      dataScopeMode: 'ASSIGNED_PROJECTS',
      roleBindings: { create: roles.map((roleCode) => ({ roleCode, createdBy: `${SEED_PREFIX}-seed` })) },
      projectScopes: { create: projectIds.map((projectId) => ({ projectId, createdBy: `${SEED_PREFIX}-seed` })) },
    },
  });
  const login = await req('POST', '/api/v1/auth/login', { body: { username, password: 'SgxTestPass!2026' } });
  expect(login.status).toBe(200);
  return { token: login.body.data.accessToken as string, staffId: staff.id };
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
  app = await NestFactory.create<NestFastifyApplication>(TestSmartMeterAppModule, new FastifyAdapter({ logger: false }), { logger: false });
  await app.init();
  prisma = app.get(PrismaService);
  powerService = app.get(MeterPowerService);
});

afterAll(async () => {
  if (app) await app.close();
  if (migratorPrisma) {
    await migratorPrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA_NAME}" CASCADE`);
    await migratorPrisma.$disconnect();
  }
});

beforeEach(() => {
  clock.reset();
  tenantRoomAllowlist.clear();
});
function internalActor(staffId: string, projectIds: string[]): InternalActorContext {
  return {
    actorType: 'INTERNAL_STAFF',
    staffId,
    sessionId: 'sess-integration-test',
    roles: ['FINANCE'],
    projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds },
    permissions: [],
  };
}

describe('智能电表手动控电（RQ-009 §6.2，真 PG 集成）', () => {
  it('路由层 smart_meter:power_control 全 PENDING fail-closed：FINANCE 403 且零写入', async () => {
    const tree = await createProjectTree();
    const meter = await createMeter(tree);
    const finance = await loginStaff(['FINANCE'], [tree.projectId]);

    const res = await req('POST', `/api/v1/smart-meters/${meter.id}/power-control`, {
      token: finance.token,
      headers: { 'Idempotency-Key': 'idem-power-route-0001' },
      body: { action: 'CUT_OFF', reason: '测试-勿用-人工断电', expectedVersion: 0 },
    });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('AUTH_FORBIDDEN');
    expect(res.body.data).toBeUndefined();
    expect(await prisma.meterPowerCommand.count({ where: { meterId: meter.id } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { resourceId: meter.id } })).toBe(0);
  });

  it('服务层直调断电/复电：网关状态、控电流水、version CAS 与同事务审计闭环', async () => {
    const tree = await createProjectTree();
    const meter = await createMeter(tree);
    const finance = await loginStaff(['FINANCE'], [tree.projectId]);
    const actor = internalActor(finance.staffId, [tree.projectId]);

    const cut = await powerService.controlPower(
      meter.id,
      { action: 'CUT_OFF', reason: '测试-勿用-人工断电', expectedVersion: 0 },
      'idem-power-service-cut-01',
      actor,
      'req-power-1',
    );
    expect(cut).toMatchObject({ powerState: 'OFF', version: 1 });
    const afterCut = await prisma.smartMeter.findUniqueOrThrow({ where: { id: meter.id } });
    expect(afterCut).toMatchObject({ powerState: 'OFF', version: 1 });
    const cutCommands = await prisma.meterPowerCommand.findMany({ where: { meterId: meter.id } });
    expect(cutCommands).toHaveLength(1);
    expect(cutCommands[0]).toMatchObject({ commandType: 'CUT_OFF', triggerReason: 'MANUAL', gatewayMode: 'SIMULATED_STUB', status: 'SUCCEEDED' });
    const cutAudits = await prisma.auditLog.findMany({ where: { resourceId: meter.id, actionCode: 'meter:power_off' } });
    expect(cutAudits).toHaveLength(1);
    expect(cutAudits[0]).toMatchObject({ resourceType: 'SMART_METER', projectId: tree.projectId, roomId: tree.roomId, outcome: 'SUCCESS' });

    const restore = await powerService.controlPower(
      meter.id,
      { action: 'RESTORE', reason: '测试-勿用-人工复电', expectedVersion: 1 },
      'idem-power-service-res-01',
      actor,
      'req-power-2',
    );
    expect(restore).toMatchObject({ powerState: 'ON', version: 2 });
    expect((await prisma.smartMeter.findUniqueOrThrow({ where: { id: meter.id } })).powerState).toBe('ON');
    expect(await prisma.meterPowerCommand.count({ where: { meterId: meter.id, commandType: 'RESTORE', triggerReason: 'MANUAL' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { resourceId: meter.id, actionCode: 'meter:power_restore' } })).toBe(1);
  });

  it('同一幂等键同载荷重放返回原结果，不重复调用网关/流水/审计', async () => {
    const tree = await createProjectTree();
    const meter = await createMeter(tree);
    const finance = await loginStaff(['FINANCE'], [tree.projectId]);
    const actor = internalActor(finance.staffId, [tree.projectId]);
    const input = { action: 'CUT_OFF' as const, reason: '测试-勿用-人工断电', expectedVersion: 0 };
    const key = 'idem-power-replay-svc-1';

    const first = await powerService.controlPower(meter.id, input, key, actor, 'req-power-3');
    const replay = await powerService.controlPower(meter.id, input, key, actor, 'req-power-3');
    expect(replay).toEqual(first);
    expect(await prisma.meterPowerCommand.count({ where: { meterId: meter.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { resourceId: meter.id, actionCode: 'meter:power_off' } })).toBe(1);
    expect((await prisma.smartMeter.findUniqueOrThrow({ where: { id: meter.id } })).version).toBe(1);
  });

  it('version CAS 冲突 409、真实网关未适配 501、跨项目 403，均零写入', async () => {
    const tree = await createProjectTree();
    const meter = await createMeter(tree);
    const realTree = await createProjectTree();
    const realMeter = await createMeter(realTree, { gatewayMode: 'REAL_GATEWAY' });
    const finance = await loginStaff(['FINANCE'], [tree.projectId, realTree.projectId]);
    const actor = internalActor(finance.staffId, [tree.projectId, realTree.projectId]);

    await expectDomainError(
      () => powerService.controlPower(meter.id, { action: 'CUT_OFF', reason: '测试-勿用-人工断电', expectedVersion: 3 }, 'idem-power-cas-svc-01', actor, 'req-power-4'),
      409,
      'VERSION_CONFLICT',
    );
    await expectDomainError(
      () => powerService.controlPower(realMeter.id, { action: 'CUT_OFF', reason: '测试-勿用-人工断电', expectedVersion: 0 }, 'idem-power-real-svc-1', actor, 'req-power-5'),
      501,
      'METER_GATEWAY_NOT_IMPLEMENTED',
    );
    await expectDomainError(
      () => powerService.controlPower(meter.id, { action: 'CUT_OFF', reason: '测试-勿用-人工断电', expectedVersion: 0 }, 'idem-power-scope-svc-1', internalActor(finance.staffId, [realTree.projectId]), 'req-power-6'),
      403,
      'AUTH_FORBIDDEN',
    );
    expect(await prisma.meterPowerCommand.count({ where: { meterId: { in: [meter.id, realMeter.id] } } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { resourceId: { in: [meter.id, realMeter.id] } } })).toBe(0);
  });
});