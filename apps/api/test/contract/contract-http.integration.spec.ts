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
import { ContractsModule } from '../../src/contracts/contracts.module';
import { HealthController } from '../../src/health.controller';

type StaffRole = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER';
type DataScopeMode = 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS';
type Envelope = { data?: Record<string, unknown>; error?: { code: string; message: string } };

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || 'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = `sgx_test_contract_http_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const url = new URL(rawUrl);
  url.searchParams.set('schema', schema);
  return url.toString();
};
const clock = createFixedClock('2026-12-08');

@Module({
  imports: [AuthModule.forRoot(clock), ContractsModule.forRoot({ clock })],
  controllers: [HealthController],
  providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }],
})
class ContractsHttpAppModule {}

let app: NestFastifyApplication;
let prisma: PrismaService;
let migratorPrisma: PrismaService;
let projectAId: string;
let projectBId: string;
let roomAId: string;
let tenantAId: string;
let entrustPartyId: string;

async function req(method: 'GET' | 'POST' | 'PUT', url: string, opts?: { token?: string; body?: unknown; idempotencyKey?: string }) {
  const headers: Record<string, string> = {};
  if (opts?.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts?.body !== undefined) headers['content-type'] = 'application/json';
  if (opts?.idempotencyKey !== undefined) headers['idempotency-key'] = opts.idempotencyKey;
  const res = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts?.body === undefined ? undefined : JSON.stringify(opts.body) });
  return { status: res.statusCode, body: res.json() as Envelope, headers: res.headers as Record<string, string> };
}

async function rawReq(url: string, token: string) {
  const res = await app.getHttpAdapter().getInstance().inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
  return { status: res.statusCode, body: res.body, headers: res.headers as Record<string, string> };
}

async function createAndLogin(roleCodes: StaffRole[], projectIds: string[], dataScopeMode: DataScopeMode): Promise<string> {
  const suffix = randomUUID().slice(0, 8);
  const staff = await prisma.staffAccount.create({
    data: {
      username: `测试-勿用-contract-http-${suffix}`,
      passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-档案'),
      nameBlindIndex: `bi-ch-n-${suffix}`,
      phoneCipher: encryptPii('13800138000'),
      phoneBlindIndex: `bi-ch-p-${suffix}`,
      dataScopeMode,
      roleBindings: { create: roleCodes.map((roleCode) => ({ roleCode, createdBy: '测试-勿用-seed' })) },
      projectScopes: { create: projectIds.map((projectId) => ({ projectId, createdBy: '测试-勿用-seed' })) },
    },
  });
  const login = await req('POST', '/api/v1/auth/login', { body: { username: staff.username, password: 'SgxTestPass!2026' } });
  expect(login.status).toBe(200);
  return (login.body.data as { accessToken: string }).accessToken;
}

let seq = 0;
async function createProjectFixture(code: string) {
  seq += 1;
  const project = await prisma.project.create({ data: { code: `测试-勿用-${code}-${seq}`, name: `测试-勿用-项目${code}`, contractedAreaSqm: '32015.20', handoverDate: new Date('2026-12-01') } });
  const building = await prisma.building.create({ data: { projectId: project.id, code: `测试-勿用-${code}-楼-${seq}`, name: `测试-勿用-${code}-楼`, floorCount: 3, roomsPerFloor: 10 } });
  const room = await prisma.room.create({
    data: { projectId: project.id, buildingId: building.id, roomNumber: `测试-勿用-${code}-房-${seq}`, floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '60.00', isFurnishedDecoration: false, readiness: true, status: 'AVAILABLE' },
  });
  await prisma.roomPricing.create({ data: { projectId: project.id, roomId: room.id, unitPrice: '16.55', monthlyRent: '993.00', pricingStatus: 'PRICED', version: 0 } });
  const household = await prisma.tenantHousehold.create({ data: { projectId: project.id, householdKeyCipher: `测试-勿用-户口簿-${seq}`, householdBlindIndex: `测试-勿用-hh-${seq}` } });
  const tenant = await prisma.tenant.create({
    data: {
      projectId: project.id, householdId: household.id, archiveLabel: `测试-勿用-租客-${seq}`,
      nameCipher: encryptPii('测试-勿用-承租人'), nameBlindIndex: `测试-勿用-name-${seq}`,
      idCardCipher: encryptPii('110101199001011234'), idCardBlindIndex: `测试-勿用-idcard-${seq}`,
      phoneCipher: encryptPii('13800138000'), phoneBlindIndex: `测试-勿用-phone-${seq}`,
      gender: 'FEMALE', birthDate: new Date('1990-01-01'), maritalStatus: 'UNMARRIED', workCity: '测试-勿用-城市',
      ownsHighTechZoneProperty: false, emergencyNameCipher: encryptPii('测试-勿用-联系人'), emergencyPhoneCipher: encryptPii('13900139000'),
      emergencyRelation: '父母', stage: 'APPROVED',
    },
  });
  return { projectId: project.id, roomId: room.id, tenantId: tenant.id };
}

const paramsBody = () => ({
  lessorName: '美寓租行家', entrustPartyId, leaseTermMonths: 12, paymentMethod: 'QUARTERLY', payAheadDays: 15,
  depositAmount: '1000.00', overdueDailyRate: '0.0200', terminationOverdueDays: 10, depositRefundDays: 7,
  roundPartialMonthUp: true, reason: '测试-勿用-合同参数', expectedVersion: null,
});
const contractBody = () => ({ roomId: roomAId, tenantId: tenantAId, signDate: '2026-12-08', leaseMode: 'INDIVIDUAL', earnestApplied: false });

beforeAll(async () => {
  migratorPrisma = new PrismaService({ datasources: { db: { url: BASE_MIGRATOR_DB_URL } } });
  await migratorPrisma.$connect();
  await migratorPrisma.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${SCHEMA_NAME}"`);
  await migratorPrisma.$executeRawUnsafe(`GRANT ALL ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: path.resolve(__dirname, '../..'), env: { ...process.env, DATABASE_URL: withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME) }, stdio: 'pipe' });
  await migratorPrisma.$executeRawUnsafe(`GRANT USAGE ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  await migratorPrisma.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  process.env.DATABASE_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
  app = await NestFactory.create<NestFastifyApplication>(ContractsHttpAppModule, new FastifyAdapter({ logger: false }), { logger: false });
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
  seq = 0;
  await prisma.staffAccount.deleteMany({ where: { username: { startsWith: '测试-勿用-' } } });
  await prisma.project.deleteMany({ where: { code: { startsWith: '测试-勿用-' } } });
  await prisma.entrustParty.deleteMany({ where: { oralName: { startsWith: '测试-勿用-委托方' } } });
  const a = await createProjectFixture('PA');
  const b = await createProjectFixture('PB');
  projectAId = a.projectId;
  projectBId = b.projectId;
  roomAId = a.roomId;
  tenantAId = a.tenantId;
  entrustPartyId = (await prisma.entrustParty.create({ data: { oralName: '测试-勿用-委托方-口述', agreementPartyName: '测试-勿用-委托方-协议' } })).id;
});

describe('RQ-006 合同接口 HTTP 契约与权限 fail-closed（真 PG）', () => {
  it('未认证访问合同读写与详情端点一律 401 AUTH_*', async () => {
    const reads = await req('GET', `/api/v1/projects/${projectAId}/contract-params`);
    expect(reads.status).toBe(401);
    expect(reads.body.error?.code).toBe('AUTH_UNAUTHORIZED');
    const write = await req('PUT', `/api/v1/projects/${projectAId}/contract-params`, { body: paramsBody(), idempotencyKey: '测试-勿用-幂等键-未认证-0001' });
    expect(write.status).toBe(401);
    const create = await req('POST', `/api/v1/projects/${projectAId}/contracts`, { body: contractBody(), idempotencyKey: '测试-勿用-幂等键-未认证-0002' });
    expect(create.status).toBe(401);
    const detail = await req('GET', `/api/v1/contracts/${randomUUID()}`);
    expect(detail.status).toBe(401);
  });

  it('LEASING 成功链路：参数配置→签约→住建五态→公安登记→生命周期→详情→导出（全脱敏）', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const savedParams = await req('PUT', `/api/v1/projects/${projectAId}/contract-params`, { token, body: paramsBody(), idempotencyKey: '测试-勿用-幂等键-链路-0001' });
    expect(savedParams.status).toBe(200);
    const config = (savedParams.body.data as { config: { lessorName: string; depositAmount: string; version: number; entrustParty: { id: string } } }).config;
    expect(config).toMatchObject({ lessorName: '美寓租行家', depositAmount: '1000.00', version: 0 });
    const created = await req('POST', `/api/v1/projects/${projectAId}/contracts`, { token, body: contractBody(), idempotencyKey: '测试-勿用-幂等键-链路-0002' });
    expect(created.status).toBe(201);
    const contract = created.body.data as { contractId: string; contractNo: string; status: string; housingFilingStatus: string; version: number; monthlyRent: string };
    expect(contract.contractNo).toMatch(/^C-测试-勿用-PA-\d+-20261208-0001$/);
    expect(contract).toMatchObject({ status: 'ACTIVE', housingFilingStatus: 'PENDING_ENTRY', version: 0, monthlyRent: '993.00' });
    const filed = await req('POST', `/api/v1/contracts/${contract.contractId}/housing-filing/transitions`, { token, body: { toStatus: 'ENTERED', filingNo: '黔建备测试-勿用-2026-0009', reason: '测试-勿用-住建录入', expectedVersion: 0 }, idempotencyKey: '测试-勿用-幂等键-链路-0003' });
    expect(filed.status).toBe(200);
    expect(filed.body.data).toMatchObject({ housingFilingStatus: 'ENTERED', housingFilingNo: '黔建备测试-勿用-2026-0009', version: 1 });
    const police = await req('PUT', `/api/v1/contracts/${contract.contractId}/police-filing`, { token, body: { status: 'REGISTERED', reason: '测试-勿用-公安登记', expectedVersion: 1 }, idempotencyKey: '测试-勿用-幂等键-链路-0004' });
    expect(police.status).toBe(200);
    expect(police.body.data).toMatchObject({ policeFilingStatus: 'REGISTERED', version: 2 });
    const amended = await req('POST', `/api/v1/contracts/${contract.contractId}/lifecycle`, { token, body: { action: 'AMEND', reason: '测试-勿用-合同变更', expectedVersion: 2 }, idempotencyKey: '测试-勿用-幂等键-链路-0005' });
    expect(amended.status).toBe(200);
    expect(amended.body.data).toMatchObject({ status: 'ACTIVE', action: 'AMEND', version: 3, idempotent: false });
    const detail = await req('GET', `/api/v1/contracts/${contract.contractId}`, { token });
    expect(detail.status).toBe(200);
    const detailData = detail.body.data as { tenant: { name: string; idCard: string; phone: string }; monthlyRent: string; version: number };
    expect(detailData.monthlyRent).toBe('993.00');
    expect(detailData.tenant.name).toMatch(/^[^*\s]\*+$/u);
    expect(detailData.tenant.idCard).toBe('1101****1234');
    expect(detailData.tenant.phone).toContain('****');
    expect(JSON.stringify(detail.body)).not.toContain('测试-勿用-承租人');
    expect(JSON.stringify(detail.body)).not.toContain('110101199001011234');
    const exported = await rawReq(`/api/v1/projects/${projectAId}/contracts/housing-filing/export`, token);
    expect(exported.status).toBe(200);
    expect(exported.headers['content-type']).toContain('text/csv');
    expect(exported.headers['content-disposition']).toContain('attachment');
    const csv = String(exported.body);
    expect(csv.startsWith('\uFEFF合同编号')).toBe(true);
    expect(csv).toContain(contract.contractNo);
    expect(csv).not.toContain('110101199001011234');
    expect(csv).toContain('1101****1234');
  });

  it('跨角色写互拒 fail-closed：FINANCE 改参数/签约 403，BM 住建流转 403，ASSIGNED 跨项目 403 同构', async () => {
    const finance = await createAndLogin(['FINANCE'], [], 'ALL_PROJECTS');
    const financeParams = await req('PUT', `/api/v1/projects/${projectAId}/contract-params`, { token: finance, body: paramsBody(), idempotencyKey: '测试-勿用-幂等键-权限-0001' });
    expect(financeParams.status).toBe(403);
    expect(financeParams.body.error?.code).toBe('AUTH_FORBIDDEN');
    const financeCreate = await req('POST', `/api/v1/projects/${projectAId}/contracts`, { token: finance, body: contractBody(), idempotencyKey: '测试-勿用-幂等键-权限-0002' });
    expect(financeCreate.status).toBe(403);
    const leasing = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const manager = await createAndLogin(['BUSINESS_MANAGER'], [], 'ALL_PROJECTS');
    const managerFiling = await req('POST', `/api/v1/contracts/${randomUUID()}/housing-filing/transitions`, { token: manager, body: { toStatus: 'ENTERED', filingNo: '黔建备测试-勿用-0001', reason: '测试-勿用-越权', expectedVersion: 0 }, idempotencyKey: '测试-勿用-幂等键-权限-0003' });
    expect(managerFiling.status).toBe(403);
    const scoped = await createAndLogin(['LEASING'], [projectAId], 'ASSIGNED_PROJECTS');
    const crossExisting = await req('PUT', `/api/v1/projects/${projectBId}/contract-params`, { token: scoped, body: paramsBody(), idempotencyKey: '测试-勿用-幂等键-权限-0004' });
    expect(crossExisting.status).toBe(403);
    const crossMissing = await req('GET', `/api/v1/projects/${randomUUID()}/contract-params`, { token: scoped });
    expect(crossMissing.status).toBe(403);
    const own = await req('GET', `/api/v1/projects/${projectAId}/contract-params`, { token: scoped });
    expect(own.status).toBe(200);
    expect(leasing).toBeTruthy();
  });

  it('幂等键缺失/过短与 JSON number 金额一律 400，且零写入', async () => {
    const token = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const missing = await req('PUT', `/api/v1/projects/${projectAId}/contract-params`, { token, body: paramsBody() });
    expect(missing.status).toBe(400);
    expect(missing.body.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const short = await req('PUT', `/api/v1/projects/${projectAId}/contract-params`, { token, body: paramsBody(), idempotencyKey: '测试-勿用' });
    expect(short.status).toBe(400);
    expect(short.body.error?.code).toBe('IDEMPOTENCY_KEY_TOO_SHORT');
    const numberAmount = await req('PUT', `/api/v1/projects/${projectAId}/contract-params`, { token, body: { ...paramsBody(), depositAmount: 1000 }, idempotencyKey: '测试-勿用-幂等键-校验-0001' });
    expect(numberAmount.status).toBe(400);
    expect(numberAmount.body.error?.code).toBe('VALIDATION_ERROR');
    const createNoKey = await req('POST', `/api/v1/projects/${projectAId}/contracts`, { token, body: contractBody() });
    expect(createNoKey.status).toBe(400);
    expect(createNoKey.body.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(await prisma.contractParameterConfig.count()).toBe(0);
    expect(await prisma.contract.count()).toBe(0);
  });
});
