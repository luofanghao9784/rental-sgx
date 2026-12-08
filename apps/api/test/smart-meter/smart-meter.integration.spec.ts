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
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { encryptPii, hashPassword, signAuthJwt } from '../../src/auth/auth-crypto';
import { DomainHttpException, GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { EXTERNAL_ACCESS_TOKEN_AUDIENCE } from '../../src/external-auth/external-auth.constants';
import { SMART_METER_GATEWAY_PORT, type SmartMeterGatewayPort } from '../../src/notification/notification.rules';
import { MeterTariffService } from '../../src/smart-meter/meter-tariff.service';
import { SmartMeterModule } from '../../src/smart-meter/smart-meter.module';
import type { MeterTenantRoomAccessPort, MeterTenantRoomAccessQuery } from '../../src/smart-meter/tenant-room-access.port';
import type { MeterTariffUpdateInput } from '../../src/smart-meter/smart-meter.schemas';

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
let tariffService: MeterTariffService;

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

async function expectDomainError(run: () => Promise<unknown>, status: number, code: string): Promise<void> {
  await run().then(
    () => { throw new Error('预期抛出 DomainHttpException，实际成功'); },
    (error: unknown) => {
      expect(error).toBeInstanceOf(DomainHttpException);
      const domainError = error as DomainHttpException;
      expect(domainError.getStatus()).toBe(status);
      expect(domainError.errorCode).toBe(code);
    },
  );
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

function tariffActor(staffId: string, projectId: string): InternalActorContext {
  return {
    actorType: 'INTERNAL_STAFF',
    staffId,
    sessionId: randomUUID(),
    roles: ['FINANCE'],
    projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [projectId] },
    permissions: [],
  };
}

function tariffInput(patch: Partial<MeterTariffUpdateInput> & Pick<MeterTariffUpdateInput, 'scopeType' | 'scopeId' | 'expectedVersion'>): MeterTariffUpdateInput {
  return { ...patch };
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
  tariffService = app.get(MeterTariffService);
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

describe('智能电表查询与三级电价（RQ-009 §6.2，真 PG 集成）', () => {
  it('FINANCE/LEASING 可读取房间智能电表；无电价规则时返回待采集电价（effectiveUnitPrice=null）', async () => {
    const tree = await createProjectTree();
    const meter = await createMeter(tree, { balanceYuan: '12.34', lastReadingKwh: '123.4567' });
    const finance = await loginStaff(['FINANCE'], [tree.projectId]);
    const leasing = await loginStaff(['LEASING'], [tree.projectId]);

    const financeRes = await req('GET', `/api/v1/rooms/${tree.roomId}/smart-meter`, { token: finance.token });
    expect(financeRes.status).toBe(200);
    expect(financeRes.body.success).toBe(true);
    expect(financeRes.body.data).toEqual({
      meterId: meter.id,
      meterNo: meter.meterNo,
      gatewayMode: 'SIMULATED_STUB',
      balanceYuan: '12.34',
      lastReadingKwh: '123.4567',
      powerState: 'ON',
      effectiveUnitPrice: null,
      utilityBasePrice: null,
      markupPerKwh: '0.1000',
      pendingCollectionFields: ['utilityBasePrice'],
    });
    expect((await req('GET', `/api/v1/rooms/${tree.roomId}/smart-meter`, { token: leasing.token })).status).toBe(200);
    expect((await req('GET', `/api/v1/rooms/${tree.roomId}/smart-meter`)).status).toBe(401);
  });

  it('smart_meter:read PENDING 的 BUSINESS_MANAGER 403；跨项目范围 FINANCE 403（统一错误体）', async () => {
    const treeA = await createProjectTree();
    await createMeter(treeA);
    const treeB = await createProjectTree();
    const bm = await loginStaff(['BUSINESS_MANAGER'], [treeA.projectId]);
    const financeB = await loginStaff(['FINANCE'], [treeB.projectId]);

    const bmRes = await req('GET', `/api/v1/rooms/${treeA.roomId}/smart-meter`, { token: bm.token });
    expect(bmRes.status).toBe(403);
    expect(bmRes.body.error.code).toBe('AUTH_FORBIDDEN');

    const crossRes = await req('GET', `/api/v1/rooms/${treeA.roomId}/smart-meter`, { token: financeB.token });
    expect(crossRes.status).toBe(403);
    // 跨项目与缺权限均为 403 AUTH_FORBIDDEN，响应体不区分资源存在与否（防存在性泄露）。
    expect(crossRes.body.error.code).toBe('AUTH_FORBIDDEN');
    expect(bmRes.body.error.code).toBe('AUTH_FORBIDDEN');
  });

  it('已授权上下文中的未绑定电表返回 404 METER_NOT_FOUND；不存在的房间保持 403 防存在性泄露', async () => {
    const tree = await createProjectTree();
    const finance = await loginStaff(['FINANCE'], [tree.projectId]);

    const missingMeter = await req('GET', `/api/v1/rooms/${tree.roomId}/smart-meter`, { token: finance.token });
    expect(missingMeter.status).toBe(404);
    expect(missingMeter.body.error.code).toBe('METER_NOT_FOUND');

    const unknownRoom = await req('GET', `/api/v1/rooms/${randomUUID()}/smart-meter`, { token: finance.token });
    expect(unknownRoom.status).toBe(403);
    expect(unknownRoom.body.error.code).toBe('AUTH_FORBIDDEN');
  });

  it('外部主体读取：TENANT 默认 fail-closed 403，端口放行本人房后 200；CLIENT_READONLY 只读放行', async () => {
    const tree = await createProjectTree();
    await createMeter(tree);
    const tenantProfileId = randomUUID();
    const tenant = await createExternalToken('TENANT', { tenantProfileId, projectIds: [tree.projectId] });
    const readonly = await createExternalToken('CLIENT_READONLY', { projectIds: [tree.projectId] });

    const deniedRes = await req('GET', `/api/v1/rooms/${tree.roomId}/smart-meter`, { token: tenant.token });
    expect(deniedRes.status).toBe(403);
    expect(deniedRes.body.error.code).toBe('AUTH_FORBIDDEN');

    tenantRoomAllowlist.add(`${tenantProfileId}:${tree.roomId}`);
    expect((await req('GET', `/api/v1/rooms/${tree.roomId}/smart-meter`, { token: tenant.token })).status).toBe(200);
    expect((await req('GET', `/api/v1/rooms/${tree.roomId}/smart-meter`, { token: readonly.token })).status).toBe(200);
  });

  it('三级电价按 ROOM > BUILDING > PROJECT 逐字段继承并合并有效电价', async () => {
    const tree = await createProjectTree();
    await createMeter(tree);
    const finance = await loginStaff(['FINANCE'], [tree.projectId]);
    await prisma.meterTariffRule.create({
      data: { projectId: tree.projectId, scopeType: 'PROJECT', scopeId: tree.projectId, utilityBasePrice: '0.5000', updatedBy: finance.staffId },
    });
    await prisma.meterTariffRule.create({
      data: { projectId: tree.projectId, scopeType: 'BUILDING', scopeId: tree.buildingId, utilityBasePrice: '0.4000', updatedBy: finance.staffId },
    });
    await prisma.meterTariffRule.create({
      data: { projectId: tree.projectId, scopeType: 'ROOM', scopeId: tree.roomId, markupPerKwh: '0.2000', updatedBy: finance.staffId },
    });

    const res = await req('GET', `/api/v1/rooms/${tree.roomId}/smart-meter`, { token: finance.token });
    expect(res.status).toBe(200);
    expect(res.body.data.utilityBasePrice).toBe('0.4000');
    expect(res.body.data.markupPerKwh).toBe('0.2000');
    expect(res.body.data.effectiveUnitPrice).toBe('0.6000');
    expect(res.body.data.pendingCollectionFields).toEqual([]);
  });
});

describe('三级电价写入服务（幂等键 + 咨询锁 + version CAS + 同事务审计，真 PG 集成）', () => {
  it('创建规则成功并写审计；同键同载荷重放返回原结果；同键异载荷 409；版本 CAS 冲突 409', async () => {
    const tree = await createProjectTree();
    const finance = await loginStaff(['FINANCE'], [tree.projectId]);
    const actor = tariffActor(finance.staffId, tree.projectId);
    const key = `idem-tariff-create-${randomUUID().slice(0, 8)}`;

    const created = await tariffService.updateTariff(
      tree.projectId,
      tariffInput({ scopeType: 'PROJECT', scopeId: tree.projectId, utilityBasePrice: '0.5000', markupPerKwh: '0.1000', lowBalanceThreshold: '20.00', expectedVersion: 0 }),
      key,
      actor,
      'req-tariff-create',
    );
    expect(created.scopeType).toBe('PROJECT');
    expect(created.utilityBasePrice).toBe('0.5000');
    expect(created.markupPerKwh).toBe('0.1000');
    expect(created.version).toBe(0);
    expect(created.effectiveTariff.effectiveUnitPrice).toBe('0.6000');
    expect(created.effectiveTariff.pendingCollectionFields).toEqual([]);

    const audits = await prisma.auditLog.findMany({ where: { projectId: tree.projectId, actionCode: 'smart_meter:tariff_update' } });
    expect(audits).toHaveLength(1);
    expect(audits[0].resourceType).toBe('SMART_METER');
    expect(audits[0].beforeSnapshot).toBeNull();
    expect(audits[0].afterSnapshot).toMatchObject({ scopeType: 'PROJECT', scopeId: tree.projectId, utilityBasePrice: '0.5000', version: 0 });

    const replay = await tariffService.updateTariff(
      tree.projectId,
      tariffInput({ scopeType: 'PROJECT', scopeId: tree.projectId, utilityBasePrice: '0.5000', markupPerKwh: '0.1000', lowBalanceThreshold: '20.00', expectedVersion: 0 }),
      key,
      actor,
      'req-tariff-replay',
    );
    expect(replay).toEqual(created);
    expect(await prisma.auditLog.count({ where: { projectId: tree.projectId, actionCode: 'smart_meter:tariff_update' } })).toBe(1);
    expect((await prisma.meterTariffRule.findUniqueOrThrow({ where: { projectId_scopeType_scopeId: { projectId: tree.projectId, scopeType: 'PROJECT', scopeId: tree.projectId } } })).version).toBe(0);

    await expectDomainError(
      () => tariffService.updateTariff(
        tree.projectId,
        tariffInput({ scopeType: 'PROJECT', scopeId: tree.projectId, utilityBasePrice: '0.5000', markupPerKwh: '0.2000', lowBalanceThreshold: '20.00', expectedVersion: 0 }),
        key,
        actor,
        'req-tariff-conflict',
      ),
      409,
      'IDEMPOTENCY_KEY_CONFLICT',
    );

    const updated = await tariffService.updateTariff(
      tree.projectId,
      tariffInput({ scopeType: 'PROJECT', scopeId: tree.projectId, utilityBasePrice: '0.6000', expectedVersion: 0 }),
      `idem-tariff-update-${randomUUID().slice(0, 8)}`,
      actor,
      'req-tariff-update',
    );
    expect(updated.version).toBe(1);
    expect(updated.utilityBasePrice).toBe('0.6000');
    expect(updated.markupPerKwh).toBe('0.1000');
    expect(updated.effectiveTariff.effectiveUnitPrice).toBe('0.7000');

    await expectDomainError(
      () => tariffService.updateTariff(
        tree.projectId,
        tariffInput({ scopeType: 'PROJECT', scopeId: tree.projectId, utilityBasePrice: '0.8000', expectedVersion: 0 }),
        `idem-tariff-stale-${randomUUID().slice(0, 8)}`,
        actor,
        'req-tariff-stale',
      ),
      409,
      'VERSION_CONFLICT',
    );
    expect(await prisma.auditLog.count({ where: { projectId: tree.projectId, actionCode: 'smart_meter:tariff_update' } })).toBe(2);
  });

  it('非法价格、跨项目 scopeId 与缺/短幂等键均按契约 400，不落库不写审计', async () => {
    const treeA = await createProjectTree();
    const treeB = await createProjectTree();
    const finance = await loginStaff(['FINANCE'], [treeA.projectId]);
    const actor = tariffActor(finance.staffId, treeA.projectId);
    const key = `idem-tariff-invalid-${randomUUID().slice(0, 8)}`;

    await expectDomainError(
      () => tariffService.updateTariff(treeA.projectId, tariffInput({ scopeType: 'PROJECT', scopeId: treeA.projectId, utilityBasePrice: '0.0000', expectedVersion: 0 }), key, actor, 'req-invalid'),
      400,
      'VALIDATION_ERROR',
    );
    await expectDomainError(
      () => tariffService.updateTariff(treeA.projectId, tariffInput({ scopeType: 'PROJECT', scopeId: treeA.projectId, markupPerKwh: '-0.1000', expectedVersion: 0 }), key, actor, 'req-invalid'),
      400,
      'VALIDATION_ERROR',
    );
    await expectDomainError(
      () => tariffService.updateTariff(treeA.projectId, tariffInput({ scopeType: 'PROJECT', scopeId: treeA.projectId, lowBalanceThreshold: '0.00', expectedVersion: 0 }), key, actor, 'req-invalid'),
      400,
      'VALIDATION_ERROR',
    );
    await expectDomainError(
      () => tariffService.updateTariff(treeA.projectId, tariffInput({ scopeType: 'BUILDING', scopeId: treeB.buildingId, utilityBasePrice: '0.5000', expectedVersion: 0 }), key, actor, 'req-invalid'),
      400,
      'VALIDATION_ERROR',
    );
    await expectDomainError(
      () => tariffService.updateTariff(treeA.projectId, tariffInput({ scopeType: 'PROJECT', scopeId: treeA.projectId, utilityBasePrice: '0.5000', expectedVersion: 0 }), '', actor, 'req-invalid'),
      400,
      'IDEMPOTENCY_KEY_REQUIRED',
    );
    await expectDomainError(
      () => tariffService.updateTariff(treeA.projectId, tariffInput({ scopeType: 'PROJECT', scopeId: treeA.projectId, utilityBasePrice: '0.5000', expectedVersion: 0 }), 'short-key', actor, 'req-invalid'),
      400,
      'IDEMPOTENCY_KEY_TOO_SHORT',
    );
    expect(await prisma.meterTariffRule.count({ where: { projectId: treeA.projectId } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { projectId: treeA.projectId, actionCode: 'smart_meter:tariff_update' } })).toBe(0);
  });

  it('PUT 路由在 smart_meter:config 全部 PENDING 时对 FINANCE 返回 403 且不新增审计（fail-closed）', async () => {
    const tree = await createProjectTree();
    const finance = await loginStaff(['FINANCE'], [tree.projectId]);
    const res = await req('PUT', `/api/v1/projects/${tree.projectId}/meter-tariff-rules`, {
      token: finance.token,
      headers: { 'Idempotency-Key': `idem-tariff-route-${randomUUID().slice(0, 8)}` },
      body: { scopeType: 'PROJECT', scopeId: tree.projectId, utilityBasePrice: '0.5000', expectedVersion: 0 },
    });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('AUTH_FORBIDDEN');
    expect(res.body.data).toBeUndefined();
    expect(await prisma.meterTariffRule.count({ where: { projectId: tree.projectId } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { projectId: tree.projectId, actionCode: 'smart_meter:tariff_update' } })).toBe(0);
  });
});

describe('模拟桩网关与真库联动（RQ-009 §6.1，真 PG 集成）', () => {
  it('SIMULATED_STUB 读数按固定步长推进且读库内余额/通断态；REAL_GATEWAY 抛 501', async () => {
    const tree = await createProjectTree();
    const meter = await createMeter(tree, { lastReadingKwh: '41.2500', balanceYuan: '9.99' });
    const gateway = app.get<SmartMeterGatewayPort>(SMART_METER_GATEWAY_PORT);

    const reading = await gateway.readMeter(meter.id);
    expect(reading).toEqual({
      meterId: meter.id,
      readingKwh: '42.2500',
      balanceYuan: '9.99',
      powerState: 'ON',
      readAtUtc: clock.now().toISOString(),
      source: 'SIMULATED_STUB',
    });

    const roomReal = await prisma.room.create({
      data: {
        projectId: tree.projectId,
        buildingId: tree.buildingId,
        roomNumber: '102',
        floor: 1,
        unitNo: 2,
        layoutType: 'TWO_BEDROOM',
        areaSqm: '25.00',
      },
    });
    const realMeter = await createMeter({ ...tree, roomId: roomReal.id }, { gatewayMode: 'REAL_GATEWAY', lastReadingKwh: '1.0000' });
    await expectDomainError(() => gateway.readMeter(realMeter.id), 501, 'METER_GATEWAY_NOT_IMPLEMENTED');
    await expectDomainError(() => gateway.cutOffPower({ meterId: realMeter.id, reason: 'MANUAL', idempotencyKey: `cutoff-real-${randomUUID().slice(0, 8)}` }), 501, 'METER_GATEWAY_NOT_IMPLEMENTED');
  });
});
