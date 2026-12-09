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
import { encryptPii, hashPassword, signAuthJwt } from '../../src/auth/auth-crypto';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { EXTERNAL_ACCESS_TOKEN_AUDIENCE } from '../../src/external-auth/external-auth.constants';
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

async function createExternalToken(subjectType: 'TENANT' | 'CLIENT_READONLY', options: { tenantProfileId?: string; projectIds: string[] }) {
  const suffix = randomUUID().slice(0, 8);
  const subject = await prisma.externalSubjectAccount.create({
    data: {
      subjectType,
      username: `${SEED_PREFIX}-ext-${suffix}`,
      passwordHash: hashPassword('SgxTestPass!2026'),
      displayNameCipher: encryptPii(subjectType === 'TENANT' ? `${SEED_PREFIX}-租客` : `${SEED_PREFIX}-委托方代表`),
      displayNameBlindIndex: `${SEED_PREFIX}-bi-dn-${suffix}`,
      phoneCipher: encryptPii('13800138001'),
      phoneBlindIndex: `${SEED_PREFIX}-bi-dp-${suffix}`,
      tenantProfileId: options.tenantProfileId ?? null,
    },
  });
  for (const projectId of options.projectIds) {
    await prisma.externalSubjectProjectScope.create({ data: { subjectId: subject.id, projectId, createdBy: `${SEED_PREFIX}-seed` } });
  }
  const session = await prisma.externalSubjectSession.create({
    data: {
      subjectId: subject.id,
      refreshTokenHash: `${SEED_PREFIX}-rt-${randomUUID()}`,
      status: 'ACTIVE',
      issuedAt: clock.now(),
      expiresAt: new Date(clock.now().getTime() + 3_600_000),
    },
  });
  const token = signAuthJwt(
    { sub: subject.id, sid: session.id, actorType: 'EXTERNAL_SUBJECT', subjectType, tv: 0, aud: EXTERNAL_ACCESS_TOKEN_AUDIENCE } as never,
    Math.floor(clock.now().getTime() / 1000),
    900,
  );
  return { token, tenantProfileId: options.tenantProfileId ?? null };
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
describe('智能电表充值（RQ-009 §6.2，真 PG 集成）', () => {
  it('FINANCE 充值成功：余额加法、版本递增、流水与同事务审计，不触发控电', async () => {
    const tree = await createProjectTree();
    const meter = await createMeter(tree, { balanceYuan: '0.00' });
    const finance = await loginStaff(['FINANCE'], [tree.projectId]);

    const res = await req('POST', `/api/v1/smart-meters/${meter.id}/recharges`, {
      token: finance.token,
      headers: { 'Idempotency-Key': 'idem-recharge-0001' },
      body: { amount: '100.00', channel: 'WECHAT', expectedVersion: 0 },
    });
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    const { rechargeId, ...rechargeData } = res.body.data as Record<string, unknown>;
    expect(rechargeId).toMatch(/^[0-9a-f-]{36}$/);
    expect(rechargeData).toEqual({
      balanceBefore: '0.00',
      balanceAfter: '100.00',
      powerRestored: false,
      powerState: 'ON',
      version: 1,
    });

    const saved = await prisma.smartMeter.findUniqueOrThrow({ where: { id: meter.id } });
    expect(saved.balanceYuan.toString()).toBe('100');
    expect(saved.version).toBe(1);
    const records = await prisma.meterRechargeRecord.findMany({ where: { meterId: meter.id } });
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ projectId: tree.projectId, roomId: tree.roomId, channel: 'WECHAT' });
    expect(records[0].amount.toString()).toBe('100');
    expect(await prisma.meterPowerCommand.count({ where: { meterId: meter.id } })).toBe(0);

    const audits = await prisma.auditLog.findMany({ where: { resourceId: meter.id, actionCode: 'smart_meter:recharge' } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ resourceType: 'SMART_METER', projectId: tree.projectId, outcome: 'SUCCESS' });
    expect(audits[0].deltaAmount?.toString()).toBe('100');
  });

  it('同一幂等键同载荷重放返回原结果，不重复写流水/审计；异载荷 409', async () => {
    const tree = await createProjectTree();
    const meter = await createMeter(tree);
    const finance = await loginStaff(['FINANCE'], [tree.projectId]);
    const post = (body: unknown) =>
      req('POST', `/api/v1/smart-meters/${meter.id}/recharges`, {
        token: finance.token,
        headers: { 'Idempotency-Key': 'idem-recharge-replay-0001' },
        body,
      });

    const first = await post({ amount: '88.00', channel: 'ALIPAY', expectedVersion: 0 });
    expect(first.status).toBe(201);
    const replay = await post({ amount: '88.00', channel: 'ALIPAY', expectedVersion: 0 });
    expect(replay.status).toBe(201);
    expect(replay.body.data).toEqual(first.body.data);
    expect(await prisma.meterRechargeRecord.count({ where: { meterId: meter.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { resourceId: meter.id, actionCode: 'smart_meter:recharge' } })).toBe(1);
    expect((await prisma.smartMeter.findUniqueOrThrow({ where: { id: meter.id } })).version).toBe(1);

    const conflict = await post({ amount: '99.00', channel: 'ALIPAY', expectedVersion: 0 });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });

  it('version CAS：过期 expectedVersion 409 VERSION_CONFLICT 且不写流水/审计', async () => {
    const tree = await createProjectTree();
    const meter = await createMeter(tree);
    const finance = await loginStaff(['FINANCE'], [tree.projectId]);

    const stale = await req('POST', `/api/v1/smart-meters/${meter.id}/recharges`, {
      token: finance.token,
      headers: { 'Idempotency-Key': 'idem-recharge-cas-0001' },
      body: { amount: '10.00', channel: 'CASH', expectedVersion: 5 },
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    expect(await prisma.meterRechargeRecord.count({ where: { meterId: meter.id } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { resourceId: meter.id } })).toBe(0);
  });

  it('断电电表充值跨过 0 元后恢复供电并记录 RESTORE 控电流水', async () => {
    const tree = await createProjectTree();
    const meter = await createMeter(tree, { balanceYuan: '0.00' });
    await prisma.smartMeter.update({ where: { id: meter.id }, data: { powerState: 'OFF' } });
    const finance = await loginStaff(['FINANCE'], [tree.projectId]);

    const res = await req('POST', `/api/v1/smart-meters/${meter.id}/recharges`, {
      token: finance.token,
      headers: { 'Idempotency-Key': 'idem-recharge-restore-01' },
      body: { amount: '50.00', channel: 'WECHAT', expectedVersion: 0 },
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ balanceBefore: '0.00', balanceAfter: '50.00', powerRestored: true, powerState: 'ON', version: 1 });
    const commands = await prisma.meterPowerCommand.findMany({ where: { meterId: meter.id } });
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ commandType: 'RESTORE', triggerReason: 'RECHARGED', status: 'SUCCEEDED', gatewayMode: 'SIMULATED_STUB' });
  });

  it('权限与数据范围：LEASING（PENDING）403、跨项目 FINANCE 403、无 token 401', async () => {
    const tree = await createProjectTree();
    const meter = await createMeter(tree);
    const leasing = await loginStaff(['LEASING'], [tree.projectId]);
    const otherTree = await createProjectTree();
    const financeOther = await loginStaff(['FINANCE'], [otherTree.projectId]);
    const url = `/api/v1/smart-meters/${meter.id}/recharges`;
    const body = { amount: '10.00', channel: 'WECHAT', expectedVersion: 0 };

    const leasingRes = await req('POST', url, { token: leasing.token, headers: { 'Idempotency-Key': 'idem-recharge-auth-001' }, body });
    expect(leasingRes.status).toBe(403);
    expect(leasingRes.body.error.code).toBe('AUTH_FORBIDDEN');
    const crossRes = await req('POST', url, { token: financeOther.token, headers: { 'Idempotency-Key': 'idem-recharge-auth-002' }, body });
    expect(crossRes.status).toBe(403);
    expect(crossRes.body.error.code).toBe('AUTH_FORBIDDEN');
    expect((await req('POST', url, { headers: { 'Idempotency-Key': 'idem-recharge-auth-003' }, body })).status).toBe(401);
    expect(await prisma.meterRechargeRecord.count({ where: { meterId: meter.id } })).toBe(0);
  });

  it('请求校验与租客充值：幂等键缺失/过短、非法金额 400；TENANT 端口放行后可充入本人房', async () => {
    const tree = await createProjectTree();
    const meter = await createMeter(tree);
    const finance = await loginStaff(['FINANCE'], [tree.projectId]);
    const url = `/api/v1/smart-meters/${meter.id}/recharges`;
    const body = { amount: '20.00', channel: 'WECHAT', expectedVersion: 0 };

    const missing = await req('POST', url, { token: finance.token, body });
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const tooShort = await req('POST', url, { token: finance.token, headers: { 'Idempotency-Key': 'short-key' }, body });
    expect(tooShort.status).toBe(400);
    expect(tooShort.body.error.code).toBe('IDEMPOTENCY_KEY_TOO_SHORT');
    const zero = await req('POST', url, { token: finance.token, headers: { 'Idempotency-Key': 'idem-recharge-invalid-01' }, body: { ...body, amount: '0.00' } });
    expect(zero.status).toBe(400);
    expect(zero.body.error.code).toBe('INVALID_AMOUNT');
    const negative = await req('POST', url, { token: finance.token, headers: { 'Idempotency-Key': 'idem-recharge-invalid-02' }, body: { ...body, amount: '-1.00' } });
    expect(negative.status).toBe(400);
    expect(negative.body.error.code).toBe('VALIDATION_ERROR');
    expect(await prisma.meterRechargeRecord.count({ where: { meterId: meter.id } })).toBe(0);

    const tenantProfileId = randomUUID();
    const tenant = await createExternalToken('TENANT', { tenantProfileId, projectIds: [tree.projectId] });
    const denied = await req('POST', url, { token: tenant.token, headers: { 'Idempotency-Key': 'idem-recharge-tenant-01' }, body: { ...body, amount: '30.00' } });
    expect(denied.status).toBe(403);
    tenantRoomAllowlist.add(`${tenantProfileId}:${tree.roomId}`);
    const allowed = await req('POST', url, { token: tenant.token, headers: { 'Idempotency-Key': 'idem-recharge-tenant-02' }, body: { ...body, amount: '30.00', expectedVersion: 0 } });
    expect(allowed.status).toBe(201);
    expect(allowed.body.data).toMatchObject({ balanceBefore: '0.00', balanceAfter: '30.00', version: 1 });
    const record = await prisma.meterRechargeRecord.findFirstOrThrow({ where: { meterId: meter.id } });
    expect(record).toMatchObject({ tenantProfileId, operatorType: 'EXTERNAL_SUBJECT' });
    expect(record.operatorId).toMatch(/^[0-9a-f-]{36}$/);
  });
});