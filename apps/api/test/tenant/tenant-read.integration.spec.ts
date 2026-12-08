import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { maskIdCard, maskName, maskPhone } from '@sgx/domain-rules/masking';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { blindIndexPii, encryptPii, hashPassword } from '../../src/auth/auth-crypto';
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

async function req(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, opts?:  { token?: string; body?: unknown; headers?: Record<string, string> }) {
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

const MATERIAL_TYPES = ['ID_CARD_FRONT', 'ID_CARD_BACK', 'HOUSEHOLD_COVER', 'HOUSEHOLD_SELF', 'EMPLOYMENT_CERT', 'UNMARRIED_COMMITMENT'] as const;
const MATERIAL_BIZ_TYPE: Record<(typeof MATERIAL_TYPES)[number], 'TENANT_ID_ORIGINAL' | 'TENANT_QUALIFICATION_DOC'> = {
  ID_CARD_FRONT: 'TENANT_ID_ORIGINAL', ID_CARD_BACK: 'TENANT_ID_ORIGINAL', HOUSEHOLD_COVER: 'TENANT_QUALIFICATION_DOC',
  HOUSEHOLD_SELF: 'TENANT_QUALIFICATION_DOC', EMPLOYMENT_CERT: 'TENANT_QUALIFICATION_DOC', UNMARRIED_COMMITMENT: 'TENANT_QUALIFICATION_DOC',
};

async function createFileAsset(projectId: string, bizType: 'TENANT_ID_ORIGINAL' | 'TENANT_QUALIFICATION_DOC') {
  return prisma.fileAsset.create({
    data: {
      projectId, bizType, sensitivity: 'GENERAL_ATTACHMENT', originalFilenameCipher: encryptPii('测试-勿用-材料原件'), safeDisplayName: '测试-勿用-' + bizType + '.pdf',
      storageProvider: 'IN_MEMORY', objectKey: '测试-勿用/objects/' + randomUUID(), mimeType: 'application/pdf', extension: 'pdf', sizeBytes: BigInt(5),
      sha256: 'a'.repeat(64), encryptionMode: 'SSE_S3', scanStatus: 'CLEAN', lifecycleStatus: 'ACTIVE',
      uploadedByActorType: 'INTERNAL_STAFF', uploadedByActorId: '测试-勿用-uploader', idempotencyKey: '测试-勿用-idem-' + randomUUID(),
    },
  });
}

async function createMaterialFiles(projectId: string) {
  const files: Record<string, string> = {};
  for (const materialType of MATERIAL_TYPES) files[materialType] = (await createFileAsset(projectId, MATERIAL_BIZ_TYPE[materialType])).id;
  return files;
}

const materialInput = (files: Record<string, string>) => MATERIAL_TYPES.map((materialType) => ({ materialType, fileId: files[materialType] as string, sealVerified: true }));

function registrationBody(materials: Array<{ materialType: string; fileId: string; sealVerified: boolean }>, overrides: Record<string, unknown> = {}) {
  return {
    archiveLabel: '测试-勿用-新租客', name: '测试-勿用-赵六', idCard: '110101198801011234', phone: '13800138008', gender: '男',
    birthDate: '1988-01-01', maritalStatus: 'UNMARRIED', workCity: '贵阳', ownsHighTechZoneProperty: false, householdKey: '110101196201011234',
    emergencyContact: { name: '测试-勿用-紧急联系人', phone: '13900139008', relation: '配偶' },
    materials, cohabitants: [], ...overrides,
  };
}
const writeHeaders = () => ({ 'idempotency-key': '测试-勿用-idem-key-' + randomUUID() });
const registerUrl = (projectId: string) => '/api/v1/projects/' + projectId + '/tenants';

describe('租客登记写接口（真 PG 集成）', () => {
  it('创建租客返回脱敏详情并落库家庭、证件占位、材料独占绑定与审计', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const files = await createMaterialFiles(projectAId);
    const res = await req('POST', registerUrl(projectAId), { token, body: registrationBody(materialInput(files), { cohabitants: [{ name: '测试-勿用-同住人', idCard: '110101201001011234', phone: '13700137008', relation: '子女' }] }), headers: writeHeaders() });
    expect(res.status).toBe(201);
    const detail = res.body.data as DetailItem;
    expect(detail).toMatchObject({
      projectId: projectAId, archiveLabel: '测试-勿用-新租客', stage: 'PENDING_INITIAL', version: 0,
      masked: { name: maskName('测试-勿用-赵六'), idCard: maskIdCard('110101198801011234'), phone: maskPhone('13800138008') },
      emergencyContactMasked: { name: maskName('测试-勿用-紧急联系人'), phone: maskPhone('13900139008'), relation: '配偶' },
      birthDate: '1988-01-01', maritalStatus: 'UNMARRIED', workCity: '贵阳', ownsHighTechZoneProperty: false,
      householdOccupancy: { hasActiveLease: false, activeContractIds: [] },
    });
    expect([...detail.materials].sort((a, b) => a.materialType.localeCompare(b.materialType))).toEqual(
      [...MATERIAL_TYPES].sort().map((materialType) => ({ materialType, fileId: files[materialType], fileBizType: MATERIAL_BIZ_TYPE[materialType], sealVerified: true })),
    );
    expect(detail.cohabitants).toHaveLength(1);
    expect(detail.cohabitants[0]?.masked).toEqual({ name: maskName('测试-勿用-同住人'), idCard: maskIdCard('110101201001011234'), phone: maskPhone('13700137008') });
    const tenantRow = await prisma.tenant.findFirst({ where: { projectId: projectAId, archiveLabel: '测试-勿用-新租客' } });
    expect(tenantRow?.id).toBe(detail.id);
    expect(await prisma.identityCardRegistry.count({ where: { projectId: projectAId, tenantRefId: detail.id } })).toBe(2);
    expect(await prisma.fileAsset.count({ where: { id: { in: Object.values(files) }, bizRefId: detail.id } })).toBe(6);
    const audit = await prisma.auditLog.findFirst({ where: { actionCode: 'tenant:register', resourceId: detail.id } });
    expect(audit?.projectId).toBe(projectAId);
    expect(audit?.amountBefore).toBeNull();
    expect(audit?.afterSnapshot).toEqual({
      tenantId: detail.id, householdId: tenantRow?.householdId, archiveLabel: '测试-勿用-新租客', stage: 'PENDING_INITIAL',
      masked: { name: maskName('测试-勿用-赵六'), idCard: maskIdCard('110101198801011234'), phone: maskPhone('13800138008') },
      materialTypes: [...MATERIAL_TYPES], cohabitantCount: 1,
    });
  });

  it('幂等键重放返回同一租客且仅落库一次，同键异载荷与非法幂等键分别返回 409/400', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const body = registrationBody(materialInput(await createMaterialFiles(projectAId)));
    const headers = writeHeaders();
    const first = await req('POST', registerUrl(projectAId), { token, body, headers });
    expect(first.status).toBe(201);
    const replay = await req('POST', registerUrl(projectAId), { token, body, headers });
    expect(replay.status).toBe(201);
    expect((replay.body.data as DetailItem).id).toBe((first.body.data as DetailItem).id);
    expect(await prisma.tenant.count({ where: { projectId: projectAId, archiveLabel: '测试-勿用-新租客' } })).toBe(1);
    const conflict = await req('POST', registerUrl(projectAId), { token, body: registrationBody(materialInput(await createMaterialFiles(projectAId)), { archiveLabel: '测试-勿用-新租客2' }), headers });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error?.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    const missing = await req('POST', registerUrl(projectAId), { token, body });
    expect(missing.status).toBe(400);
    expect(missing.body.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const shortKey = await req('POST', registerUrl(projectAId), { token, body, headers: { 'idempotency-key': 'short' } });
    expect(shortKey.status).toBe(400);
    expect(shortKey.body.error?.code).toBe('IDEMPOTENCY_KEY_TOO_SHORT');
  });

  it('缺权限角色与跨项目分别 403 且同构，未认证 401，非法请求体 400', async () => {
    const leasing = await createAndLogin(['LEASING'], [projectAId]);
    const finance = await createAndLogin(['FINANCE'], [projectAId]);
    const body = registrationBody(materialInput(await createMaterialFiles(projectAId)));
    const cross = await req('POST', registerUrl(projectBId), { token: leasing, body, headers: writeHeaders() });
    const missing = await req('POST', registerUrl(OUT_OF_SCOPE_PROJECT_ID), { token: leasing, body, headers: writeHeaders() });
    expect(cross.status).toBe(403);
    expect(missing.status).toBe(403);
    expect(cross.body.error).toEqual(missing.body.error);
    const denied = await req('POST', registerUrl(projectAId), { token: finance, body, headers: writeHeaders() });
    expect(denied.status).toBe(403);
    expect(denied.body.error?.code).toBe('AUTH_FORBIDDEN');
    const unauthorized = await req('POST', registerUrl(projectAId), { body, headers: writeHeaders() });
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.body.data).toBeUndefined();
    const unknown = await req('POST', registerUrl(projectAId), { token: leasing, body: { ...body, vacantDays: 3 }, headers: writeHeaders() });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error?.code).toBe('VALIDATION_ERROR');
  });

  it('跨项目证件号与同户在办申请分别返回 409 且不泄露对端信息', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const body = registrationBody(materialInput(await createMaterialFiles(projectAId)));
    await prisma.identityCardRegistry.create({ data: { projectId: projectBId, idCardBlindIndex: blindIndexPii('110101198801011234'), holderType: 'TENANT', holderId: randomUUID(), tenantRefId: tenantCrossProjectId } });
    const duplicated = await req('POST', registerUrl(projectAId), { token, body, headers: writeHeaders() });
    expect(duplicated.status).toBe(409);
    expect(duplicated.body.error?.code).toBe('TENANT_ID_DUPLICATED');
    expect(duplicated.body.error).toEqual({ code: 'TENANT_ID_DUPLICATED', message: '证件号已登记，禁止重复登记' });
    const household = await prisma.tenantHousehold.create({ data: { projectId: projectAId, householdKeyCipher: encryptPii('测试-勿用-户主证件'), householdBlindIndex: blindIndexPii('110101196201011234') } });
    await createTenant({ projectId: projectAId, householdId: household.id, label: '测试-勿用-在办租客', stage: 'PENDING_FINAL', index: 20 });
    const occupied = await req('POST', registerUrl(projectAId), { token, body, headers: writeHeaders() });
    expect(occupied.status).toBe(409);
    expect(occupied.body.error?.code).toBe('HOUSEHOLD_ALREADY_HAS_ROOM');
  });

  it('材料类型不符与脱敏占位写入分别返回 400 文件类型/脱敏写入错误码', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const files = await createMaterialFiles(projectAId);
    const wrongFile = await createFileAsset(projectAId, 'TENANT_QUALIFICATION_DOC');
    const wrongBody = registrationBody(materialInput(files).map((material) => (material.materialType === 'ID_CARD_FRONT' ? { ...material, fileId: wrongFile.id } : material)));
    const wrong = await req('POST', registerUrl(projectAId), { token, body: wrongBody, headers: writeHeaders() });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error?.code).toBe('FILE_TYPE_NOT_ALLOWED');
    const masked = await req('POST', registerUrl(projectAId), { token, body: registrationBody(materialInput(files), { name: '测******' }), headers: writeHeaders() });
    expect(masked.status).toBe(400);
    expect(masked.body.error?.code).toBe('MASKED_VALUE_WRITE_FORBIDDEN');
  });
});

type CohabitantAddBody = { cohabitant: { id: string; masked: { name: string; idCard: string; phone: string }; relation: string; version: number }; tenantVersion: number };
const cohabitantUrl = (tenantId: string) => '/api/v1/tenants/' + tenantId + '/cohabitants';
const addCohabitantBody = (overrides: Record<string, unknown> = {}) => ({ name: '测试-勿用-新增同住人', idCard: '110101201501011234', phone: '13600136008', relation: '子女', expectedTenantVersion: 0, ...overrides });

describe('同住人增删写接口（真 PG 集成）', () => {
  it('新增同住人返回脱敏响应与最新租客版本并落库占位、CAS 与审计', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const res = await req('POST', cohabitantUrl(tenantApprovedId), { token, body: addCohabitantBody(), headers: writeHeaders() });
    expect(res.status).toBe(201);
    const added = res.body.data as CohabitantAddBody;
    expect(added.tenantVersion).toBe(1);
    expect(added.cohabitant).toEqual({
      id: added.cohabitant.id, relation: '子女', version: 0,
      masked: { name: maskName('测试-勿用-新增同住人'), idCard: maskIdCard('110101201501011234'), phone: maskPhone('13600136008') },
    });
    expect(await prisma.tenant.findUnique({ where: { id: tenantApprovedId }, select: { version: true } })).toEqual({ version: 1 });
    expect(await prisma.cohabitant.count({ where: { tenantRefId: tenantApprovedId } })).toBe(1);
    expect(await prisma.identityCardRegistry.count({ where: { holderId: added.cohabitant.id, holderType: 'COHABITANT' } })).toBe(1);
    const audit = await prisma.auditLog.findFirst({ where: { actionCode: 'cohabitant:add', resourceId: added.cohabitant.id } });
    expect(audit?.projectId).toBe(projectAId);
    expect(audit?.afterSnapshot).toEqual({ cohabitantId: added.cohabitant.id, tenantId: tenantApprovedId, masked: { name: maskName('测试-勿用-新增同住人'), idCard: maskIdCard('110101201501011234'), phone: maskPhone('13600136008') }, relation: '子女' });
  });

  it('版本冲突、证件号重复、驳回租客与脱敏占位写入分别返回 409/400 且零落库', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const created = await req('POST', cohabitantUrl(tenantApprovedId), { token, body: addCohabitantBody(), headers: writeHeaders() });
    expect(created.status).toBe(201);
    const stale = await req('POST', cohabitantUrl(tenantApprovedId), { token, body: addCohabitantBody({ idCard: '110101201501019999', name: '测试-勿用-版本过期' }), headers: writeHeaders() });
    expect(stale.status).toBe(409);
    expect(stale.body.error?.code).toBe('CONFLICT');
    const duplicated = await req('POST', cohabitantUrl(tenantApprovedId), { token, body: addCohabitantBody({ expectedTenantVersion: 1 }), headers: writeHeaders() });
    expect(duplicated.status).toBe(409);
    expect(duplicated.body.error?.code).toBe('COHABITANT_ID_DUPLICATED');
    await prisma.identityCardRegistry.create({ data: { projectId: projectAId, idCardBlindIndex: blindIndexPii('110101199001019999'), holderType: 'TENANT', holderId: tenantFinalId, tenantRefId: tenantFinalId } });
    const tenantDuplicate = await req('POST', cohabitantUrl(tenantFinalId), { token, body: addCohabitantBody({ idCard: '110101199001019999' }), headers: writeHeaders() });
    expect(tenantDuplicate.status).toBe(409);
    expect(tenantDuplicate.body.error?.code).toBe('TENANT_ID_DUPLICATED');
    const masked = await req('POST', cohabitantUrl(tenantFinalId), { token, body: addCohabitantBody({ name: '测******' }), headers: writeHeaders() });
    expect(masked.status).toBe(400);
    expect(masked.body.error?.code).toBe('MASKED_VALUE_WRITE_FORBIDDEN');
    const rejectedHousehold = await prisma.tenantHousehold.create({ data: { projectId: projectAId, householdKeyCipher: encryptPii('测试-勿用-驳回户'), householdBlindIndex: blindIndexPii('110101196301011234') } });
    const rejected = await createTenant({ projectId: projectAId, householdId: rejectedHousehold.id, label: '测试-勿用-驳回租客', stage: 'REJECTED', index: 30 });
    const rejectedAdd = await req('POST', cohabitantUrl(rejected.id), { token, body: addCohabitantBody({ idCard: '110101201601019999' }), headers: writeHeaders() });
    expect(rejectedAdd.status).toBe(409);
    expect(rejectedAdd.body.error?.code).toBe('CONFLICT');
    expect(await prisma.cohabitant.count({ where: { tenantRefId: tenantApprovedId } })).toBe(1);
  });

  it('删除同住人校验归属与版本、释放证件占位并写审计，重复删除返回 404', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const created = await req('POST', cohabitantUrl(tenantFinalId), { token, body: addCohabitantBody({ idCard: '110101201701011234' }), headers: writeHeaders() });
    expect(created.status).toBe(201);
    const cohabitantId = (created.body.data as CohabitantAddBody).cohabitant.id;
    const wrongVersion = await req('DELETE', cohabitantUrl(tenantFinalId) + '/' + cohabitantId + '?expectedTenantVersion=0', { token, headers: writeHeaders() });
    expect(wrongVersion.status).toBe(409);
    expect(wrongVersion.body.error?.code).toBe('CONFLICT');
    const wrongOwner = await req('DELETE', cohabitantUrl(tenantInitialId) + '/' + cohabitantId + '?expectedTenantVersion=0', { token, headers: writeHeaders() });
    expect(wrongOwner.status).toBe(404);
    const removed = await req('DELETE', cohabitantUrl(tenantFinalId) + '/' + cohabitantId + '?expectedTenantVersion=1', { token, headers: writeHeaders() });
    expect(removed.status).toBe(200);
    expect(removed.body.data).toEqual({ removed: true, cohabitantId, tenantVersion: 2 });
    expect(await prisma.cohabitant.count({ where: { id: cohabitantId } })).toBe(0);
    expect(await prisma.identityCardRegistry.count({ where: { holderId: cohabitantId } })).toBe(0);
    const audit = await prisma.auditLog.findFirst({ where: { actionCode: 'cohabitant:remove', resourceId: cohabitantId } });
    expect(audit?.projectId).toBe(projectAId);
    expect(audit?.beforeSnapshot).toEqual({ cohabitantId, tenantId: tenantFinalId, masked: { name: maskName('测试-勿用-新增同住人'), idCard: maskIdCard('110101201701011234'), phone: maskPhone('13600136008') }, relation: '子女' });
    const again = await req('DELETE', cohabitantUrl(tenantFinalId) + '/' + cohabitantId + '?expectedTenantVersion=2', { token, headers: writeHeaders() });
    expect(again.status).toBe(404);
  });

  it('跨项目、不存在租客、缺权限与未认证分别返回 403/401，缺失版本参数 400', async () => {
    const leasing = await createAndLogin(['LEASING'], [projectAId]);
    const finance = await createAndLogin(['FINANCE'], [projectAId]);
    const body = addCohabitantBody({ idCard: '110101201801011234' });
    const cross = await req('POST', cohabitantUrl(tenantCrossProjectId), { token: leasing, body, headers: writeHeaders() });
    const missingTenant = await req('POST', cohabitantUrl(randomUUID()), { token: leasing, body, headers: writeHeaders() });
    expect(cross.status).toBe(403);
    expect(missingTenant.status).toBe(403);
    expect(cross.body.error).toEqual(missingTenant.body.error);
    const denied = await req('POST', cohabitantUrl(tenantInitialId), { token: finance, body, headers: writeHeaders() });
    expect(denied.status).toBe(403);
    expect(denied.body.error?.code).toBe('AUTH_FORBIDDEN');
    const unauthorized = await req('POST', cohabitantUrl(tenantInitialId), { body, headers: writeHeaders() });
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.body.data).toBeUndefined();
    const missingVersion = await req('POST', cohabitantUrl(tenantInitialId), { token: leasing, body: { name: '测试-勿用-缺版本', idCard: '110101201901011234', phone: '13600136009', relation: '子女' }, headers: writeHeaders() });
    expect(missingVersion.status).toBe(400);
    expect(missingVersion.body.error?.code).toBe('VALIDATION_ERROR');
    const badDelete = await req('DELETE', cohabitantUrl(tenantInitialId) + '/' + randomUUID(), { token: leasing, headers: writeHeaders() });
    expect(badDelete.status).toBe(400);
    expect(badDelete.body.error?.code).toBe('VALIDATION_ERROR');
  });
});

const patchUrl = (tenantId: string) => '/api/v1/tenants/' + tenantId;
async function patchBody(overrides: Record<string, unknown> = {}) {
  return { workCity: '贵阳', materials: materialInput(await createMaterialFiles(projectAId)), expectedVersion: 0, ...overrides };
}

describe('租客资料更新写接口（真 PG 集成）', () => {
  it('PENDING_INITIAL 下更新资料、材料与家庭标识返回最新脱敏详情并写审计', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const files = await createMaterialFiles(projectAId);
    const body = {
      archiveLabel: '测试-勿用-改档', name: '测试-勿用-钱七', idCard: '110101198801011234', phone: '13900139009', gender: '女',
      birthDate: '1987-01-01', householdKey: '110101196001011234', workCity: '贵阳',
      emergencyContact: { name: '测试-勿用-紧急联系人', phone: '13900139008', relation: '配偶' },
      materials: materialInput(files), expectedVersion: 0,
    };
    const res = await req('PATCH', patchUrl(tenantInitialId), { token, body, headers: writeHeaders() });
    expect(res.status).toBe(200);
    const detail = res.body.data as DetailItem;
    expect(detail).toMatchObject({
      archiveLabel: '测试-勿用-改档', version: 1, stage: 'PENDING_INITIAL', birthDate: '1987-01-01',
      masked: { name: maskName('测试-勿用-钱七'), idCard: maskIdCard('110101198801011234'), phone: maskPhone('13900139009') },
      emergencyContactMasked: { name: maskName('测试-勿用-紧急联系人'), phone: maskPhone('13900139008'), relation: '配偶' },
      householdOccupancy: { hasActiveLease: true, activeContractIds: [activeContractId] },
    });
    expect([...detail.materials].sort((a, b) => a.materialType.localeCompare(b.materialType))).toEqual(
      [...MATERIAL_TYPES].sort().map((materialType) => ({ materialType, fileId: files[materialType], fileBizType: MATERIAL_BIZ_TYPE[materialType], sealVerified: true })),
    );
    expect(await prisma.tenant.findUnique({ where: { id: tenantInitialId }, select: { version: true } })).toEqual({ version: 1 });
    expect(await prisma.tenantMaterial.count({ where: { tenantRefId: tenantInitialId } })).toBe(6);
    const registry = await prisma.identityCardRegistry.findMany({ where: { holderType: 'TENANT', tenantRefId: tenantInitialId } });
    expect(registry).toHaveLength(1);
    expect(registry[0]?.idCardBlindIndex).toBe(blindIndexPii('110101198801011234'));
    const audit = await prisma.auditLog.findFirst({ where: { actionCode: 'tenant:update', resourceId: tenantInitialId } });
    expect(audit?.projectId).toBe(projectAId);
    expect(audit?.amountBefore).toBeNull();
    expect(audit?.beforeSnapshot).toEqual({
      tenantId: tenantInitialId, archiveLabel: '测试-勿用-张三', stage: 'PENDING_INITIAL',
      masked: { name: maskName('测试-勿用-张三'), idCard: maskIdCard('测试-勿用-110101199001011234'), phone: maskPhone('13800138000') },
      materialTypes: ['ID_CARD_FRONT', 'HOUSEHOLD_COVER'],
    });
    expect(audit?.afterSnapshot).toEqual({
      tenantId: tenantInitialId, archiveLabel: '测试-勿用-改档', stage: 'PENDING_INITIAL',
      masked: { name: maskName('测试-勿用-钱七'), idCard: maskIdCard('110101198801011234'), phone: maskPhone('13900139009') },
      materialTypes: [...MATERIAL_TYPES], tenantVersion: 1,
    });
  });

  it('全量复核不通过时整事务回滚，超龄/非贵阳/缺材料/脱敏/过期版本分别报错且边界年龄可更新', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const age = await req('PATCH', patchUrl(tenantInitialId), { token, body: await patchBody({ birthDate: '1975-12-08' }), headers: writeHeaders() });
    expect(age.status).toBe(422);
    expect(age.body.error?.code).toBe('TENANT_AGE_EXCEEDED');
    const work = await req('PATCH', patchUrl(tenantInitialId), { token, body: await patchBody({ workCity: '上海' }), headers: writeHeaders() });
    expect(work.status).toBe(422);
    expect(work.body.error?.code).toBe('WORK_CITY_INVALID');
    const missing = await req('PATCH', patchUrl(tenantInitialId), { token, body: await patchBody({ materials: [] }), headers: writeHeaders() });
    expect(missing.status).toBe(400);
    expect(missing.body.error?.code).toBe('MATERIAL_INCOMPLETE');
    const masked = await req('PATCH', patchUrl(tenantInitialId), { token, body: { expectedVersion: 0, name: '测*******' }, headers: writeHeaders() });
    expect(masked.status).toBe(400);
    expect(masked.body.error?.code).toBe('MASKED_VALUE_WRITE_FORBIDDEN');
    const stale = await req('PATCH', patchUrl(tenantInitialId), { token, body: await patchBody({ expectedVersion: 9, archiveLabel: '测试-勿用-过期版本' }), headers: writeHeaders() });
    expect(stale.status).toBe(409);
    expect(stale.body.error?.code).toBe('CONFLICT');
    expect(await prisma.tenant.findUnique({ where: { id: tenantInitialId }, select: { archiveLabel: true, birthDate: true, workCity: true, version: true } }))
      .toEqual({ archiveLabel: '测试-勿用-张三', birthDate: new Date('1990-01-01'), workCity: 'HANGZHOU', version: 0 });
    expect(await prisma.tenantMaterial.count({ where: { tenantRefId: tenantInitialId } })).toBe(2);
    const boundary = await req('PATCH', patchUrl(tenantInitialId), { token, body: await patchBody({ archiveLabel: '测试-勿用-复核通过', birthDate: '1976-12-08' }), headers: writeHeaders() });
    expect(boundary.status).toBe(200);
    expect((boundary.body.data as DetailItem).version).toBe(1);
  });

  it('阶段、跨项目、权限、证件号与家庭占用校验分别返回 409/403/400 且不落库', async () => {
    const token = await createAndLogin(['LEASING'], [projectAId]);
    const finalized = await req('PATCH', patchUrl(tenantFinalId), { token, body: { archiveLabel: '测试-勿用-终审改', expectedVersion: 0 }, headers: writeHeaders() });
    expect(finalized.status).toBe(409);
    expect(finalized.body.error?.code).toBe('REVIEW_ORDER_INVALID');
    const cross = await req('PATCH', patchUrl(tenantCrossProjectId), { token, body: await patchBody(), headers: writeHeaders() });
    const missingTenant = await req('PATCH', patchUrl(randomUUID()), { token, body: await patchBody(), headers: writeHeaders() });
    expect(cross.status).toBe(403);
    expect(missingTenant.status).toBe(403);
    expect(cross.body.error).toEqual(missingTenant.body.error);
    const finance = await createAndLogin(['FINANCE'], [projectAId]);
    const denied = await req('PATCH', patchUrl(tenantInitialId), { token: finance, body: await patchBody(), headers: writeHeaders() });
    expect(denied.status).toBe(403);
    expect(denied.body.error?.code).toBe('AUTH_FORBIDDEN');
    const unauthorized = await req('PATCH', patchUrl(tenantInitialId), { body: await patchBody(), headers: writeHeaders() });
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.body.data).toBeUndefined();
    const unknown = await req('PATCH', patchUrl(tenantInitialId), { token, body: { expectedVersion: 0, unknownField: '测试-勿用' }, headers: writeHeaders() });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error?.code).toBe('VALIDATION_ERROR');
    await prisma.identityCardRegistry.create({ data: { projectId: projectBId, idCardBlindIndex: blindIndexPii('110101198901011234'), holderType: 'TENANT', holderId: tenantCrossProjectId, tenantRefId: tenantCrossProjectId } });
    const duplicated = await req('PATCH', patchUrl(tenantInitialId), { token, body: await patchBody({ idCard: '110101198901011234' }), headers: writeHeaders() });
    expect(duplicated.status).toBe(409);
    expect(duplicated.body.error?.code).toBe('TENANT_ID_DUPLICATED');
    const occupiedHousehold = await prisma.tenantHousehold.create({ data: { projectId: projectAId, householdKeyCipher: encryptPii('测试-勿用-占用户'), householdBlindIndex: blindIndexPii('110101196101011234') } });
    await createTenant({ projectId: projectAId, householdId: occupiedHousehold.id, label: '测试-勿用-占用户租客', stage: 'PENDING_FINAL', index: 40 });
    const occupied = await req('PATCH', patchUrl(tenantInitialId), { token, body: await patchBody({ householdKey: '110101196101011234' }), headers: writeHeaders() });
    expect(occupied.status).toBe(409);
    expect(occupied.body.error?.code).toBe('HOUSEHOLD_ALREADY_HAS_ROOM');
    expect(await prisma.tenant.findUnique({ where: { id: tenantInitialId }, select: { version: true } })).toEqual({ version: 0 });
  });
});


