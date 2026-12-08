import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { maskName } from '@sgx/domain-rules/masking';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { encryptPii, hashPassword } from '../../src/auth/auth-crypto';
import { AuthModule } from '../../src/auth/auth.module';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { HealthController } from '../../src/health.controller';
import { TenantModule } from '../../src/tenant/tenant.module';

type StaffRole = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER';
type DataScopeMode = 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS';
type TenantStage = 'PENDING_INITIAL' | 'PENDING_FINAL' | 'APPROVED' | 'REJECTED';
type ListItem = {
  id: string; projectId: string; archiveLabel: string; stage: TenantStage;
  masked: { name: string; idCard: string; phone: string };
  cohabitantCount: number; householdOccupancy: { hasActiveLease: boolean; activeContractIds: string[] };
  version: number; createdAt: string;
};
type DetailItem = {
  id: string; projectId: string; archiveLabel: string; stage: TenantStage;
  masked: { name: string; idCard: string; phone: string };
  emergencyContactMasked: { name: string; phone: string; relation: string };
  birthDate: string; maritalStatus: string; workCity: string; ownsHighTechZoneProperty: boolean;
  materials: Array<{ materialType: string; fileId: string; fileBizType: string; sealVerified: boolean }>;
  householdOccupancy: { hasActiveLease: boolean; activeContractIds: string[] };
  cohabitants: Array<{ id: string; masked: { name: string; idCard: string; phone: string }; relation: string }>;
  reviews: Array<{ reviewStage: string; conclusion: string; opinion: string; reviewerRole: string; reviewerNameMasked: string; reviewedAt: string }>;
  version: number; createdAt: string;
};
type Envelope = { success?: boolean; data?: unknown; meta?: { pagination?: { page: number; pageSize: number; total: number } | null }; error?: { code: string; message: string } };

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = 'sgx_test_tenant_read_' + randomUUID().slice(0, 8);
const OUT_OF_SCOPE_PROJECT_ID = randomUUID();
const withSchema = (rawUrl: string, schema: string) => { const url = new URL(rawUrl); url.searchParams.set('schema', schema); return url.toString(); };
const clock = createFixedClock('2026-12-08');

@Module({
  imports: [AuthModule.forRoot(clock), TenantModule.forRoot({ clock })],
  controllers: [HealthController],
  providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }],
})
class TenantAppModule {}

let app: NestFastifyApplication;
let prisma: PrismaService;
let migratorPrisma: PrismaService;
let projectAId = '';
let projectBId = '';
let tenantInitialId = '';
let tenantFinalId = '';
let tenantApprovedId = '';
let activeContractId = '';
let idCardFrontFileId = '';
let householdCoverFileId = '';
let initialReviewOpinion = '';
let tenantCrossProjectId = '';

async function req(method: 'GET' | 'POST', url: string, opts?: { token?: string; body?: unknown }) {
  const headers: Record<string, string> = {};
  if (opts?.token) headers.authorization = 'Bearer ' + opts.token;
  if (opts?.body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts?.body === undefined ? undefined : JSON.stringify(opts.body) });
  return { status: res.statusCode, body: res.json() as Envelope };
}

async function createAndLogin(roleCodes: StaffRole[], projectIds: string[], dataScopeMode: DataScopeMode = 'ASSIGNED_PROJECTS') {
  const suffix = randomUUID().slice(0, 8);
  const staff = await prisma.staffAccount.create({
    data: {
      username: '测试-勿用-tenant-' + suffix, passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-档案'), nameBlindIndex: 'bi-pn-' + suffix,
      phoneCipher: encryptPii('13800138000'), phoneBlindIndex: 'bi-pp-' + suffix, dataScopeMode,
      roleBindings: { create: roleCodes.map((roleCode) => ({ roleCode, createdBy: '测试-勿用-seed' })) },
      projectScopes: { create: projectIds.map((projectId) => ({ projectId, createdBy: '测试-勿用-seed' })) },
    },
  });
  const login = await req('POST', '/api/v1/auth/login', { body: { username: staff.username, password: 'SgxTestPass!2026' } });
  expect(login.status).toBe(200);
  return (login.body.data as { accessToken: string }).accessToken;
}

async function createTenant(input: { projectId: string; householdId: string; label: string; stage: TenantStage; index: number }) {
  const suffix = String(input.index) + '-' + randomUUID().slice(0, 6);
  return prisma.tenant.create({
    data: {
      projectId: input.projectId, householdId: input.householdId, archiveLabel: input.label, stage: input.stage,
      nameCipher: encryptPii(input.label), nameBlindIndex: 'bi-n-' + suffix,
      idCardCipher: encryptPii('测试-勿用-110101199001011234'), idCardBlindIndex: 'bi-i-' + suffix,
      phoneCipher: encryptPii('13800138000'), phoneBlindIndex: 'bi-p-' + suffix,
      gender: 'MALE', birthDate: new Date('1990-01-01'), maritalStatus: 'UNMARRIED', workCity: 'HANGZHOU', ownsHighTechZoneProperty: false,
      emergencyNameCipher: encryptPii('测试-勿用-紧急联系人'), emergencyPhoneCipher: encryptPii('13800138001'), emergencyRelation: '父母',
    },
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
  app = await NestFactory.create<NestFastifyApplication>(TenantAppModule, new FastifyAdapter({ logger: false }), { logger: false });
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
  const projectA = await prisma.project.create({ data: { code: '测试-勿用-TA-' + suffix, name: '测试-勿用-租客项目A', contractedAreaSqm: '5000.00', handoverDate: new Date('2026-12-01') } });
  const projectB = await prisma.project.create({ data: { code: '测试-勿用-TB-' + suffix, name: '测试-勿用-租客项目B', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } });
  const building = await prisma.building.create({ data: { projectId: projectA.id, code: '18栋', name: '测试-勿用-18栋', floorCount: 20, roomsPerFloor: 6 } });
  const room = await prisma.room.create({ data: { projectId: projectA.id, buildingId: building.id, roomNumber: '18-01-01', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00', status: 'OCCUPIED' } });
  const entrustParty = await prisma.entrustParty.create({ data: { oralName: '测试-勿用-委托方', agreementPartyName: '测试-勿用-协议方' } });
  const householdIds: string[] = [];
  for (let index = 0; index < 3; index += 1) {
    const household = await prisma.tenantHousehold.create({ data: { projectId: projectA.id, householdKeyCipher: encryptPii('测试-勿用-户-' + index + '-' + suffix), householdBlindIndex: 'bi-h-' + index + '-' + suffix } });
    householdIds.push(household.id);
  }
  const specs: Array<{ label: string; stage: TenantStage }> = [
    { label: '测试-勿用-张三', stage: 'PENDING_INITIAL' },
    { label: '测试-勿用-筛选-关键词', stage: 'PENDING_FINAL' },
    { label: '测试-勿用-王五', stage: 'APPROVED' },
  ];
  const tenantIds: string[] = [];
  for (const [index, spec] of specs.entries()) {
    const tenant = await createTenant({ projectId: projectA.id, householdId: householdIds[index] as string, label: spec.label, stage: spec.stage, index });
    tenantIds.push(tenant.id);
  }
  [tenantInitialId, tenantFinalId, tenantApprovedId] = tenantIds as [string, string, string];
  for (let index = 0; index < 2; index += 1) {
    await prisma.cohabitant.create({ data: { projectId: projectA.id, tenantRefId: tenantInitialId, nameCipher: encryptPii('测试-勿用-同住人' + index), nameBlindIndex: 'bi-cn-' + index + '-' + suffix, idCardCipher: encryptPii('测试-勿用-110101199202022345'), idCardBlindIndex: 'bi-ci-' + index + '-' + suffix, phoneCipher: encryptPii('13800138002'), phoneBlindIndex: 'bi-cp-' + index + '-' + suffix, relation: '父母' } });
  }
  const contractBase = { projectId: projectA.id, roomId: room.id, entrustPartyId: entrustParty.id, leaseMode: 'INDIVIDUAL' as const, lessorNameSnapshot: '测试-勿用-出租方', signDate: new Date('2026-11-01'), startDate: new Date('2026-12-01'), endDate: new Date('2027-11-30'), monthlyRent: '1200.00', leaseTermMonths: 12, paymentMethod: 'QUARTERLY' as const, payAheadDays: 15, depositAmount: '1000.00', overdueDailyRate: '0.0200', terminationOverdueDays: 10, depositRefundDays: 7, roundPartialMonthUp: true, parameterConfigVersion: 1 };
  activeContractId = (await prisma.contract.create({ data: { ...contractBase, contractNo: '测试-勿用-CA-' + suffix, tenantRefId: tenantInitialId, status: 'ACTIVE' } })).id;
  await prisma.contract.create({ data: { ...contractBase, contractNo: '测试-勿用-CB-' + suffix, tenantRefId: tenantFinalId, status: 'TERMINATED' } });
  idCardFrontFileId = randomUUID();
  householdCoverFileId = randomUUID();
  await prisma.tenantMaterial.create({ data: { projectId: projectA.id, tenantRefId: tenantInitialId, materialType: 'ID_CARD_FRONT', fileId: idCardFrontFileId, fileBizType: 'TENANT_ID_ORIGINAL' } });
  await prisma.tenantMaterial.create({ data: { projectId: projectA.id, tenantRefId: tenantInitialId, materialType: 'HOUSEHOLD_COVER', fileId: householdCoverFileId, fileBizType: 'TENANT_QUALIFICATION_DOC', sealVerified: true } });
  initialReviewOpinion = '测试-勿用-初审通过';
  await prisma.tenantReviewRecord.create({ data: { projectId: projectA.id, tenantRefId: tenantInitialId, reviewStage: 'INITIAL', conclusion: 'PASS', opinion: initialReviewOpinion, reviewerId: randomUUID(), reviewerRole: 'LEASING', reviewerNameMasked: '测*****', reviewedAt: new Date('2026-11-20T02:00:00.000Z') } });
  await prisma.tenantReviewRecord.create({ data: { projectId: projectA.id, tenantRefId: tenantApprovedId, reviewStage: 'FINAL', conclusion: 'PASS', opinion: '测试-勿用-终审核通过', reviewerId: randomUUID(), reviewerRole: 'BUSINESS_MANAGER', reviewerNameMasked: '测******', reviewedAt: new Date('2026-11-25T02:00:00.000Z') } });
  const householdB = await prisma.tenantHousehold.create({ data: { projectId: projectB.id, householdKeyCipher: encryptPii('测试-勿用-户B-' + suffix), householdBlindIndex: 'bi-hb-' + suffix } });
  tenantCrossProjectId = (await createTenant({ projectId: projectB.id, householdId: householdB.id, label: '测试-勿用-跨项目租客', stage: 'PENDING_INITIAL', index: 9 })).id;
  projectAId = projectA.id;
  projectBId = projectB.id;
});

describe('租客列表 API（真 PG 集成）', () => {
  it('返回分页脱敏列表并聚合同住人数与家庭在租摘要', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const res = await req('GET', '/api/v1/projects/' + projectAId + '/tenants', { token });
    expect(res.status).toBe(200);
    const items = res.body.data as ListItem[];
    expect(items.map((item) => item.id).sort()).toEqual([tenantInitialId, tenantFinalId, tenantApprovedId].sort());
    expect(res.body.meta?.pagination).toEqual({ page: 1, pageSize: 20, total: 3 });
    const initial = items.find((item) => item.id === tenantInitialId) as ListItem;
    expect(initial).toMatchObject({
      projectId: projectAId, archiveLabel: '测试-勿用-张三', stage: 'PENDING_INITIAL', cohabitantCount: 2, version: 0,
      masked: { name: '测*******', idCard: '测试-勿****1234', phone: '138****8000' },
      householdOccupancy: { hasActiveLease: true, activeContractIds: [activeContractId] },
    });
    expect(typeof initial.createdAt).toBe('string');
    expect((items.find((item) => item.id === tenantFinalId) as ListItem).householdOccupancy).toEqual({ hasActiveLease: false, activeContractIds: [] });
    expect((items.find((item) => item.id === tenantApprovedId) as ListItem).householdOccupancy).toEqual({ hasActiveLease: false, activeContractIds: [] });
  });

  it('阶段、关键词与分页筛选生效且总数按筛选条件计算', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const byStage = await req('GET', '/api/v1/projects/' + projectAId + '/tenants?stage=PENDING_FINAL', { token });
    expect(byStage.status).toBe(200);
    expect((byStage.body.data as ListItem[]).map((item) => item.id)).toEqual([tenantFinalId]);
    expect(byStage.body.meta?.pagination).toEqual({ page: 1, pageSize: 20, total: 1 });
    const byKeyword = await req('GET', '/api/v1/projects/' + projectAId + '/tenants?keyword=' + encodeURIComponent('关键词'), { token });
    expect((byKeyword.body.data as ListItem[]).map((item) => item.id)).toEqual([tenantFinalId]);
    const page2 = await req('GET', '/api/v1/projects/' + projectAId + '/tenants?page=2&pageSize=2', { token });
    expect(page2.body.data as ListItem[]).toHaveLength(1);
    expect(page2.body.meta?.pagination).toEqual({ page: 2, pageSize: 2, total: 3 });
  });

  it('跨项目与不存在项目返回同构 403，缺权限角色 403，全项目范围可跨项目查询', async () => {
    const leasing = await createAndLogin(['LEASING'], [projectAId]);
    const finance = await createAndLogin(['FINANCE'], [projectAId]);
    const allProjects = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const cross = await req('GET', '/api/v1/projects/' + projectBId + '/tenants', { token: leasing });
    const missing = await req('GET', '/api/v1/projects/' + OUT_OF_SCOPE_PROJECT_ID + '/tenants', { token: leasing });
    expect(cross.status).toBe(403);
    expect(missing.status).toBe(403);
    expect(cross.body.error).toEqual(missing.body.error);
    const denied = await req('GET', '/api/v1/projects/' + projectAId + '/tenants', { token: finance });
    expect(denied.status).toBe(403);
    expect(denied.body.error?.code).toBe('AUTH_FORBIDDEN');
    const scopeAll = await req('GET', '/api/v1/projects/' + projectBId + '/tenants', { token: allProjects });
    expect(scopeAll.status).toBe(200);
    expect((scopeAll.body.data as ListItem[]).map((item) => item.projectId)).toEqual([projectBId]);
  });

  it('未认证与非法查询参数分别返回 401 与 400 VALIDATION_ERROR', async () => {
    const unauthorized = await req('GET', '/api/v1/projects/' + projectAId + '/tenants');
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.body.data).toBeUndefined();
    const token = await createAndLogin(['LEASING'], [projectAId]);
    for (const query of ['page=0', 'pageSize=101', 'stage=ARCHIVED']) {
      const res = await req('GET', '/api/v1/projects/' + projectAId + '/tenants?' + query, { token });
      expect(res.status).toBe(400);
      expect(res.body.error?.code).toBe('VALIDATION_ERROR');
    }
  });
});

describe('租客详情 API（真 PG 集成）', () => {
  it('返回详情字段、材料、同住人、复核记录与家庭在租摘要并统一脱敏', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const res = await req('GET', '/api/v1/tenants/' + tenantInitialId, { token });
    expect(res.status).toBe(200);
    const detail = res.body.data as DetailItem;
    expect(detail).toMatchObject({
      id: tenantInitialId, projectId: projectAId, archiveLabel: '测试-勿用-张三', stage: 'PENDING_INITIAL', version: 0,
      masked: { name: maskName('测试-勿用-张三'), idCard: '测试-勿****1234', phone: '138****8000' },
      emergencyContactMasked: { name: maskName('测试-勿用-紧急联系人'), phone: '138****8001', relation: '父母' },
      birthDate: '1990-01-01', maritalStatus: 'UNMARRIED', workCity: 'HANGZHOU', ownsHighTechZoneProperty: false,
      householdOccupancy: { hasActiveLease: true, activeContractIds: [activeContractId] },
    });
    expect(detail.materials).toEqual([
      { materialType: 'ID_CARD_FRONT', fileId: idCardFrontFileId, fileBizType: 'TENANT_ID_ORIGINAL', sealVerified: false },
      { materialType: 'HOUSEHOLD_COVER', fileId: householdCoverFileId, fileBizType: 'TENANT_QUALIFICATION_DOC', sealVerified: true },
    ]);
    expect(detail.cohabitants).toHaveLength(2);
    for (const cohabitant of detail.cohabitants) {
      expect(cohabitant.masked).toEqual({ name: maskName('测试-勿用-同住人0'), idCard: '测试-勿****2345', phone: '138****8002' });
      expect(cohabitant.relation).toBe('父母');
    }
    expect(detail.reviews).toEqual([
      { reviewStage: 'INITIAL', conclusion: 'PASS', opinion: initialReviewOpinion, reviewerRole: 'LEASING', reviewerNameMasked: '测*****', reviewedAt: '2026-11-20T02:00:00.000Z' },
    ]);
    expect(typeof detail.createdAt).toBe('string');
  });

  it('无材料、无同住人、无复核记录与无合同的租客返回空数组与未在租摘要', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const finalDetail = await req('GET', '/api/v1/tenants/' + tenantFinalId, { token });
    expect(finalDetail.status).toBe(200);
    const body = finalDetail.body.data as DetailItem;
    expect(body.materials).toEqual([]);
    expect(body.cohabitants).toEqual([]);
    expect(body.reviews).toEqual([]);
    expect(body.householdOccupancy).toEqual({ hasActiveLease: false, activeContractIds: [] });
    const approved = await req('GET', '/api/v1/tenants/' + tenantApprovedId, { token });
    expect((approved.body.data as DetailItem).reviews.map((review) => review.reviewStage)).toEqual(['FINAL']);
  });

  it('跨项目与不存在租客返回同构 403，缺权限角色 403，未认证 401，全项目范围可跨项目查询', async () => {
    const leasing = await createAndLogin(['LEASING'], [projectAId]);
    const cross = await req('GET', '/api/v1/tenants/' + tenantCrossProjectId, { token: leasing });
    const missing = await req('GET', '/api/v1/tenants/' + randomUUID(), { token: leasing });
    expect(cross.status).toBe(403);
    expect(missing.status).toBe(403);
    expect(cross.body.error).toEqual(missing.body.error);
    const finance = await createAndLogin(['FINANCE'], [projectAId]);
    const denied = await req('GET', '/api/v1/tenants/' + tenantInitialId, { token: finance });
    expect(denied.status).toBe(403);
    expect(denied.body.error?.code).toBe('AUTH_FORBIDDEN');
    const unauthorized = await req('GET', '/api/v1/tenants/' + tenantInitialId);
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.body.data).toBeUndefined();
    const allProjects = await createAndLogin(['LEASING'], [], 'ALL_PROJECTS');
    const crossRead = await req('GET', '/api/v1/tenants/' + tenantCrossProjectId, { token: allProjects });
    expect(crossRead.status).toBe(200);
    expect((crossRead.body.data as DetailItem).projectId).toBe(projectBId);
  });
});
