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
import { encryptPii, hashPassword } from '../../src/auth/auth-crypto';
import { DomainHttpException, GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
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
