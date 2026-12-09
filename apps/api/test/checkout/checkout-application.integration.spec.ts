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
import { CheckoutModule } from '../../src/checkout/checkout.module';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { HealthController } from '../../src/health.controller';

type StaffRole = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER';
type DataScopeMode = 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS';
type CheckoutPayload = {
  checkoutId: string; checkoutNo: string; contractId: string; roomId: string; checkoutType: string;
  applyDate: string; expectedDate: string; noticeDays: number; earlyTermination: boolean;
  amountPendingConfirm: boolean; status: string; version: number;
};
type Envelope = { data?: unknown; error?: { code: string; message: string } };

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = 'sgx_test_checkout_apply_' + randomUUID().slice(0, 8);
const withSchema = (rawUrl: string, schema: string) => { const url = new URL(rawUrl); url.searchParams.set('schema', schema); return url.toString(); };
const clock = createFixedClock('2026-12-08');

@Module({
  imports: [AuthModule.forRoot(clock), CheckoutModule.forRoot({ clock })],
  controllers: [HealthController],
  providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }],
})
class CheckoutAppModule {}

let app: NestFastifyApplication;
let prisma: PrismaService;
let migratorPrisma: PrismaService;
let projectAId = '';
let projectBId = '';
let roomAId = '';
let contractEndingSoonId = '';
let contractWithIssueTriggerId = '';
let triggerId = '';
let contractCrossProjectId = '';
let contractTerminatedId = '';
let contractExpiredId = '';
let contractNormalId = '';

async function req(method: 'GET' | 'POST', url: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string> }) {
  const headers: Record<string, string> = { ...opts?.headers };
  if (opts?.token) headers.authorization = 'Bearer ' + opts.token;
  if (opts?.body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts?.body === undefined ? undefined : JSON.stringify(opts.body) });
  return { status: res.statusCode, body: res.json() as Envelope };
}

async function createAndLogin(roleCodes: StaffRole[], projectIds: string[], dataScopeMode: DataScopeMode = 'ASSIGNED_PROJECTS') {
  const suffix = randomUUID().slice(0, 8);
  const staff = await prisma.staffAccount.create({
    data: {
      username: '测试-勿用-checkout-' + suffix, passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-档案'), nameBlindIndex: 'bi-pn-' + suffix,
      phoneCipher: encryptPii('13800138000'), phoneBlindIndex: 'bi-pp-' + suffix, dataScopeMode,
      roleBindings: { create: roleCodes.map((roleCode) => ({ roleCode, createdBy: '测试-勿用-seed' })) },
      projectScopes: { create: projectIds.map((projectId) => ({ projectId, createdBy: '测试-勿用-seed' })) },
    },
  });
  const login = await req('POST', '/api/v1/auth/login', { body: { username: staff.username, password: 'SgxTestPass!2026' } });
  expect(login.status).toBe(200);
  return ((login.body as { data: { accessToken: string } }).data).accessToken;
}

const checkoutUrl = (contractId: string) => '/api/v1/contracts/' + contractId + '/checkouts';
const checkoutHeaders = () => ({ 'idempotency-key': '测试-勿用-idem-' + randomUUID() });
const applyBody = (overrides: Record<string, unknown> = {}) => ({ expectedDate: '2026-12-09', checkoutType: 'EARLY_TENANT', ...overrides });

async function createContract(input: { projectId: string; roomId: string; tenantRefId: string; contractNo: string; endDate: string; status: 'ACTIVE' | 'TERMINATED' }) {
  return prisma.contract.create({
    data: {
      projectId: input.projectId, roomId: input.roomId, tenantRefId: input.tenantRefId,
      entrustPartyId: entrustPartyId, leaseMode: 'INDIVIDUAL', contractNo: input.contractNo,
      lessorNameSnapshot: '测试-勿用-出租方', signDate: new Date('2026-11-01'), startDate: new Date('2026-12-01'),
      endDate: new Date(input.endDate), monthlyRent: '1200.00', leaseTermMonths: 12, paymentMethod: 'QUARTERLY',
      payAheadDays: 15, depositAmount: '1000.00', overdueDailyRate: '0.0200', terminationOverdueDays: 10,
      depositRefundDays: 7, roundPartialMonthUp: true, parameterConfigVersion: 1, status: input.status,
    },
  });
}

let entrustPartyId = '';

beforeAll(async () => {
  migratorPrisma = new PrismaService({ datasources: { db: { url: BASE_MIGRATOR_DB_URL } } });
  await migratorPrisma.$connect();
  await migratorPrisma.$executeRawUnsafe('CREATE SCHEMA IF NOT EXISTS "' + SCHEMA_NAME + '"');
  await migratorPrisma.$executeRawUnsafe('GRANT ALL ON SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: path.resolve(__dirname, '../..'), env: { ...process.env, DATABASE_URL: withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME) }, stdio: 'pipe' });
  await migratorPrisma.$executeRawUnsafe('GRANT USAGE ON SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
  await migratorPrisma.$executeRawUnsafe('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
  process.env.DATABASE_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
  app = await NestFactory.create<NestFastifyApplication>(CheckoutAppModule, new FastifyAdapter({ logger: false }), { logger: false });
  await app.init();
  prisma = app.get(PrismaService);
});

afterAll(async () => {
  if (app) await app.close();
  if (migratorPrisma) {
    await migratorPrisma.$executeRawUnsafe('DROP SCHEMA IF EXISTS "' + SCHEMA_NAME + '" CASCADE');
    await migratorPrisma.$disconnect();
  }
});

beforeEach(async () => {
  clock.reset();
  await prisma.project.deleteMany({ where: { code: { startsWith: '测试-勿用-' } } });
  await prisma.staffAccount.deleteMany({ where: { username: { startsWith: '测试-勿用-' } } });
  const suffix = randomUUID().slice(0, 8);
  const projectA = await prisma.project.create({ data: { code: '测试-勿用-CA-' + suffix, name: '测试-勿用-退租项目A', contractedAreaSqm: '5000.00', handoverDate: new Date('2026-12-01') } });
  const projectB = await prisma.project.create({ data: { code: '测试-勿用-CB-' + suffix, name: '测试-勿用-退租项目B', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } });
  const buildingA = await prisma.building.create({ data: { projectId: projectA.id, code: '18栋', name: '测试-勿用-18栋', floorCount: 20, roomsPerFloor: 6 } });
  const buildingB = await prisma.building.create({ data: { projectId: projectB.id, code: '19栋', name: '测试-勿用-19栋', floorCount: 10, roomsPerFloor: 4 } });
  const createRoom = (projectId: string, buildingId: string, roomNumber: string, floor: number) => prisma.room.create({ data: { projectId, buildingId, roomNumber, floor, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00', status: 'OCCUPIED' } });
  const roomA = await createRoom(projectA.id, buildingA.id, '18-01-01', 1);
  const roomA2 = await createRoom(projectA.id, buildingA.id, '18-02-01', 2);
  const roomA3 = await createRoom(projectA.id, buildingA.id, '18-03-01', 3);
  const roomA4 = await createRoom(projectA.id, buildingA.id, '18-04-01', 4);
  const roomB = await createRoom(projectB.id, buildingB.id, '19-01-01', 1);
  const entrustParty = await prisma.entrustParty.create({ data: { oralName: '测试-勿用-委托方', agreementPartyName: '测试-勿用-协议方' } });
  entrustPartyId = entrustParty.id;
  const household = await prisma.tenantHousehold.create({ data: { projectId: projectA.id, householdKeyCipher: encryptPii('测试-勿用-户-退租'), householdBlindIndex: 'bi-h-' + suffix } });
  const tenant = await prisma.tenant.create({
    data: {
      projectId: projectA.id, householdId: household.id, archiveLabel: '测试-勿用-退租租客', stage: 'PENDING_INITIAL',
      nameCipher: encryptPii('测试-勿用-退租租客'), nameBlindIndex: 'bi-n-' + suffix,
      idCardCipher: encryptPii('测试-勿用-110101199001011234'), idCardBlindIndex: 'bi-i-' + suffix,
      phoneCipher: encryptPii('13800138000'), phoneBlindIndex: 'bi-p-' + suffix,
      gender: 'MALE', birthDate: new Date('1990-01-01'), maritalStatus: 'UNMARRIED', workCity: 'HANGZHOU', ownsHighTechZoneProperty: false,
      emergencyNameCipher: encryptPii('测试-勿用-紧急联系人'), emergencyPhoneCipher: encryptPii('13800138001'), emergencyRelation: '父母',
    },
  });
  const tenantBHousehold = await prisma.tenantHousehold.create({ data: { projectId: projectB.id, householdKeyCipher: encryptPii('测试-勿用-户B-退租'), householdBlindIndex: 'bi-hb-' + suffix } });
  const tenantB = await prisma.tenant.create({
    data: {
      projectId: projectB.id, householdId: tenantBHousehold.id, archiveLabel: '测试-勿用-跨项目租客', stage: 'PENDING_INITIAL',
      nameCipher: encryptPii('测试-勿用-跨项目租客'), nameBlindIndex: 'bi-nb-' + suffix,
      idCardCipher: encryptPii('测试-勿用-110101199001019999'), idCardBlindIndex: 'bi-ib-' + suffix,
      phoneCipher: encryptPii('13800138009'), phoneBlindIndex: 'bi-pb-' + suffix,
      gender: 'MALE', birthDate: new Date('1990-01-01'), maritalStatus: 'UNMARRIED', workCity: 'HANGZHOU', ownsHighTechZoneProperty: false,
      emergencyNameCipher: encryptPii('测试-勿用-紧急联系人B'), emergencyPhoneCipher: encryptPii('13800138010'), emergencyRelation: '父母',
    },
  });
  const base = { projectId: projectA.id, tenantRefId: tenant.id, contractNoPrefix: '测试-勿用-CN-' + suffix, status: 'ACTIVE' as const };
  contractEndingSoonId = (await createContract({ projectId: base.projectId, roomId: roomA.id, tenantRefId: base.tenantRefId, contractNo: base.contractNoPrefix + '-1', endDate: '2026-12-09', status: 'ACTIVE' })).id;
  contractNormalId = (await createContract({ projectId: base.projectId, roomId: roomA2.id, tenantRefId: base.tenantRefId, contractNo: base.contractNoPrefix + '-2', endDate: '2027-01-07', status: 'ACTIVE' })).id;
  contractWithIssueTriggerId = (await createContract({ projectId: base.projectId, roomId: roomA3.id, tenantRefId: base.tenantRefId, contractNo: base.contractNoPrefix + '-3', endDate: '2027-01-09', status: 'ACTIVE' })).id;
  contractExpiredId = (await createContract({ projectId: base.projectId, roomId: roomA4.id, tenantRefId: base.tenantRefId, contractNo: base.contractNoPrefix + '-4', endDate: '2026-12-01', status: 'ACTIVE' })).id;
  contractTerminatedId = (await createContract({ projectId: base.projectId, roomId: roomA2.id, tenantRefId: base.tenantRefId, contractNo: base.contractNoPrefix + '-5', endDate: '2027-02-09', status: 'TERMINATED' })).id;
  contractCrossProjectId = (await createContract({ projectId: projectB.id, roomId: roomB.id, tenantRefId: tenantB.id, contractNo: base.contractNoPrefix + '-6', endDate: '2027-01-09', status: 'ACTIVE' })).id;
  triggerId = (await prisma.checkoutTriggerRecord.create({
    data: {
      projectId: projectA.id, contractId: contractWithIssueTriggerId, roomId: roomA3.id,
      applyDate: new Date('2026-12-08'), expectedDate: new Date('2027-01-09'), noticeDays: 32, earlyTermination: false,
      settlementBranch: 'EARLY_HOUSE_ISSUE', houseIssueReason: '测试-勿用-墙面渗水', amountPendingConfirm: true,
      triggeredByActorType: 'INTERNAL_STAFF', triggeredByActorId: '测试-勿用-seed', version: 0,
    },
  })).id;
  projectAId = projectA.id;
  projectBId = projectB.id;
  roomAId = roomA.id;
});

describe('退租申请 API（真 PG 集成，AC-1）', () => {
  it('合同到期前 1 天申请应返回提前量并落退租单与同事务审计', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const res = await req('POST', checkoutUrl(contractEndingSoonId), { token, body: applyBody(), headers: checkoutHeaders() });
    expect(res.status).toBe(201);
    const payload = res.body.data as CheckoutPayload;
    expect(payload).toMatchObject({
      contractId: contractEndingSoonId, roomId: roomAId, checkoutType: 'EARLY_TENANT', applyDate: '2026-12-08',
      expectedDate: '2026-12-09', noticeDays: 1, earlyTermination: true, amountPendingConfirm: false, status: 'APPLIED', version: 0,
    });
    expect(payload.checkoutNo).toMatch(/^CO-20261208-[0-9A-F]{8}$/);
    const order = await prisma.checkoutOrder.findUnique({ where: { contractId: contractEndingSoonId } });
    expect(order).toMatchObject({ checkoutNo: payload.checkoutNo, triggerRecordId: null, status: 'APPLIED', version: 0, noticeDays: 1, earlyTermination: true, amountPendingConfirm: false });
    expect(order?.applyDate.toISOString().slice(0, 10)).toBe('2026-12-08');
    const audit = await prisma.auditLog.findFirst({ where: { actionCode: 'checkout:apply', resourceId: payload.checkoutId } });
    expect(audit).toMatchObject({ actionCode: 'checkout:apply', resourceType: 'CHECKOUT', projectId: projectAId, roomId: roomAId, amountBefore: null, amountAfter: null, deltaAmount: null, outcome: 'SUCCESS' });
    expect(audit?.afterSnapshot).toMatchObject({ checkoutId: payload.checkoutId, contractId: contractEndingSoonId, noticeDays: 1, earlyTermination: true, amountPendingConfirm: false, applyDate: '2026-12-08' });
  });

  it('幂等键重放返回同一退租单，同键异载荷与缺键/短键分别报错', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const headers = checkoutHeaders();
    const first = await req('POST', checkoutUrl(contractEndingSoonId), { token, body: applyBody(), headers });
    const replay = await req('POST', checkoutUrl(contractEndingSoonId), { token, body: applyBody(), headers });
    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    expect((replay.body.data as CheckoutPayload).checkoutId).toBe((first.body.data as CheckoutPayload).checkoutId);
    expect(await prisma.checkoutOrder.count({ where: { contractId: contractEndingSoonId } })).toBe(1);
    const conflict = await req('POST', checkoutUrl(contractEndingSoonId), { token, body: applyBody({ expectedDate: '2026-12-10' }), headers });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error?.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    const duplicate = await req('POST', checkoutUrl(contractEndingSoonId), { token, body: applyBody(), headers: checkoutHeaders() });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error?.code).toBe('CHECKOUT_ALREADY_EXISTS');
    const missing = await req('POST', checkoutUrl(contractEndingSoonId), { token, body: applyBody() });
    expect(missing.status).toBe(400);
    expect(missing.body.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const short = await req('POST', checkoutUrl(contractEndingSoonId), { token, body: applyBody(), headers: { 'idempotency-key': '测试-勿用-短' } });
    expect(short.status).toBe(400);
    expect(short.body.error?.code).toBe('IDEMPOTENCY_KEY_TOO_SHORT');
  });

  it('仅 LEASING 可申请，财务/业务经理 403，跨项目与不存在合同 403 同构，未认证 401', async () => {
    const leasing = await createAndLogin(['LEASING'], [projectAId]);
    const finance = await createAndLogin(['FINANCE'], [projectAId]);
    const manager = await createAndLogin(['BUSINESS_MANAGER'], [projectAId]);
    for (const token of [finance, manager]) {
      const denied = await req('POST', checkoutUrl(contractEndingSoonId), { token, body: applyBody(), headers: checkoutHeaders() });
      expect(denied.status).toBe(403);
      expect(denied.body.error?.code).toBe('AUTH_FORBIDDEN');
    }
    const cross = await req('POST', checkoutUrl(contractCrossProjectId), { token: leasing, body: applyBody(), headers: checkoutHeaders() });
    const missing = await req('POST', checkoutUrl(randomUUID()), { token: leasing, body: applyBody(), headers: checkoutHeaders() });
    expect(cross.status).toBe(403);
    expect(missing.status).toBe(403);
    expect(cross.body.error).toEqual(missing.body.error);
    expect(await prisma.checkoutOrder.count({ where: { projectId: projectBId } })).toBe(0);
    const unauthorized = await req('POST', checkoutUrl(contractEndingSoonId), { body: applyBody(), headers: checkoutHeaders() });
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.body.data).toBeUndefined();
  });

  it('触发记录分支须与退租类型一致，房屋问题沿用待确认标志并关联触发记录', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const houseIssue = await req('POST', checkoutUrl(contractWithIssueTriggerId), { token, body: applyBody({ checkoutType: 'EARLY_HOUSE_ISSUE', expectedDate: '2027-01-09', houseIssueReason: '测试-勿用-墙面渗水' }), headers: checkoutHeaders() });
    expect(houseIssue.status).toBe(201);
    const payload = houseIssue.body.data as CheckoutPayload;
    expect(payload).toMatchObject({ checkoutType: 'EARLY_HOUSE_ISSUE', noticeDays: 32, earlyTermination: false, amountPendingConfirm: true });
    const order = await prisma.checkoutOrder.findUnique({ where: { contractId: contractWithIssueTriggerId } });
    expect(order).toMatchObject({ triggerRecordId: triggerId, amountPendingConfirm: true, noticeDays: 32, earlyTermination: false });
    const mismatch = await req('POST', checkoutUrl(contractWithIssueTriggerId), { token, body: applyBody(), headers: checkoutHeaders() });
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.error?.code).toBe('VALIDATION_ERROR');
    const normal = await req('POST', checkoutUrl(contractNormalId), { token, body: applyBody({ checkoutType: 'NORMAL', expectedDate: '2027-01-07' }), headers: checkoutHeaders() });
    expect(normal.status).toBe(201);
    expect(normal.body.data as CheckoutPayload).toMatchObject({ noticeDays: 30, earlyTermination: false });
  });

  it('合同状态、到期日与请求契约错误分别返回 409/409/400', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const terminated = await req('POST', checkoutUrl(contractTerminatedId), { token, body: applyBody(), headers: checkoutHeaders() });
    expect(terminated.status).toBe(409);
    expect(terminated.body.error?.code).toBe('CONTRACT_TERMINATED');
    const expired = await req('POST', checkoutUrl(contractExpiredId), { token, body: applyBody(), headers: checkoutHeaders() });
    expect(expired.status).toBe(409);
    expect(expired.body.error?.code).toBe('CONTRACT_EXPIRED');
    for (const body of [applyBody({ expectedDate: '2026-02-30' }), { expectedDate: '2026-12-09' }, { ...applyBody(), vacantDays: 1 }]) {
      const invalid = await req('POST', checkoutUrl(contractEndingSoonId), { token, body, headers: checkoutHeaders() });
      expect(invalid.status).toBe(400);
      expect(invalid.body.error?.code).toBe('VALIDATION_ERROR');
    }
  });
});