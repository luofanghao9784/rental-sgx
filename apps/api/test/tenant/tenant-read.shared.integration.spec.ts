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
import { encryptPii, hashPassword } from '../../src/auth/auth-crypto';
import { AuthModule } from '../../src/auth/auth.module';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { ExternalAuthModule } from '../../src/external-auth/external-auth.module';
import { HealthController } from '../../src/health.controller';
import { TenantModule } from '../../src/tenant/tenant.module';

type TenantStage = 'PENDING_INITIAL' | 'PENDING_FINAL' | 'APPROVED' | 'REJECTED';
type MaskedPerson = { name: string; idCard: string; phone: string };
type ListItem = { id: string; projectId: string; archiveLabel: string; stage: TenantStage; masked: MaskedPerson; cohabitantCount: number; version: number; createdAt: string };
type DetailItem = {
  id: string; projectId: string; archiveLabel: string; stage: TenantStage;
  masked: MaskedPerson;
  emergencyContactMasked: { name: string; phone: string; relation: string };
  cohabitants: Array<{ id: string; masked: MaskedPerson; relation: string }>;
  householdOccupancy: { hasActiveLease: boolean; activeContractIds: string[] };
  reviews: Array<{ reviewStage: string; reviewerNameMasked: string }>;
  version: number;
};
type ApiBody<T> = { success?: boolean; data?: T; meta?: { pagination?: { page: number; pageSize: number; total: number } | null }; error?: { code: string; message: string } };

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = 'sgx_test_tenant_shared_' + randomUUID().slice(0, 8);
const withSchema = (rawUrl: string, schema: string) => { const url = new URL(rawUrl); url.searchParams.set('schema', schema); return url.toString(); };
const clock = createFixedClock('2026-12-08');
const PASSWORD = 'SgxTestPass!2026';
const RAW_NAME = '测试-勿用-只读甲';
const RAW_ID_CARD = '110101199001011234';
const RAW_PHONE = '13800138000';
const RAW_COHABITANT_NAME = '测试-勿用-只读同住人';
const RAW_COHABITANT_ID_CARD = '110101199202022345';
const RAW_COHABITANT_PHONE = '13800138002';
const RAW_EMERGENCY_NAME = '测试-勿用-只读紧急联系人';
const RAW_EMERGENCY_PHONE = '13800138001';

@Module({
  imports: [AuthModule.forRoot(clock), TenantModule.forRoot({ clock }), ExternalAuthModule.forRoot({ clock })],
  controllers: [HealthController],
  providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }],
})
class TenantSharedReadAppModule {}

let app: NestFastifyApplication;
let prisma: PrismaService;
let migratorPrisma: PrismaService;
let projectAId = '';
let projectBId = '';
let tenantA1Id = '';
let tenantA2Id = '';
let tenantB1Id = '';
let clientToken = '';
let tenantExternalToken = '';

async function req<T = unknown>(method: 'GET' | 'POST', url: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string> }): Promise<{ status: number; body: ApiBody<T> }> {
  const headers: Record<string, string> = { ...opts?.headers };
  if (opts?.token) headers.authorization = 'Bearer ' + opts.token;
  if (opts?.body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts?.body === undefined ? undefined : JSON.stringify(opts.body) });
  return { status: res.statusCode, body: res.json() as ApiBody<T> };
}

async function createTenant(input: { projectId: string; householdId: string; archiveLabel: string; name: string; idCard: string; phone: string; stage: TenantStage; index: number }) {
  const suffix = String(input.index) + '-' + randomUUID().slice(0, 6);
  return prisma.tenant.create({
    data: {
      projectId: input.projectId, householdId: input.householdId, archiveLabel: input.archiveLabel, stage: input.stage,
      nameCipher: encryptPii(input.name), nameBlindIndex: 'bi-sn-' + suffix,
      idCardCipher: encryptPii(input.idCard), idCardBlindIndex: 'bi-si-' + suffix,
      phoneCipher: encryptPii(input.phone), phoneBlindIndex: 'bi-sp-' + suffix,
      gender: 'MALE', birthDate: new Date('1990-01-01'), maritalStatus: 'UNMARRIED', workCity: 'HANGZHOU', ownsHighTechZoneProperty: false,
      emergencyNameCipher: encryptPii(RAW_EMERGENCY_NAME), emergencyPhoneCipher: encryptPii(RAW_EMERGENCY_PHONE), emergencyRelation: '父母',
    },
  });
}

async function seedExternalSubject(input: { subjectType: 'CLIENT_READONLY' | 'TENANT'; projectIds?: string[]; entrustPartyId?: string; tenantProfileId?: string }): Promise<string> {
  const suffix = randomUUID().slice(0, 8);
  const username = '测试-勿用-ext-' + input.subjectType.toLowerCase() + '-' + suffix;
  await prisma.externalSubjectAccount.create({
    data: {
      subjectType: input.subjectType, username, passwordHash: hashPassword(PASSWORD),
      displayNameCipher: encryptPii('测试-勿用-外部主体'), displayNameBlindIndex: 'bi-edn-' + suffix,
      phoneCipher: encryptPii('13900000022'), phoneBlindIndex: 'bi-ep-' + suffix,
      entrustPartyId: input.entrustPartyId, tenantProfileId: input.tenantProfileId,
      projectScopes: { create: (input.projectIds ?? []).map((projectId) => ({ projectId, createdBy: '测试-勿用-seed' })) },
    },
  });
  const login = await req<{ accessToken: string }>('POST', '/api/v1/external/auth/login', { body: { credentialType: 'PASSWORD', identifier: username, secretOrCode: PASSWORD } });
  expect(login.status).toBe(200);
  return login.body.data?.accessToken ?? '';
}

beforeAll(async () => {
  migratorPrisma = new PrismaService({ datasources: { db: { url: BASE_MIGRATOR_DB_URL } } });
  await migratorPrisma.$connect();
  await migratorPrisma.$executeRawUnsafe('CREATE SCHEMA IF NOT EXISTS "' + SCHEMA_NAME + '"');
  await migratorPrisma.$executeRawUnsafe('GRANT ALL ON SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: path.resolve(__dirname, '../..'), env: { ...process.env, DATABASE_URL: withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME) }, stdio: 'pipe' });
  await migratorPrisma.$executeRawUnsafe('GRANT USAGE ON SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
  await migratorPrisma.$executeRawUnsafe('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
  await migratorPrisma.$executeRawUnsafe('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
  process.env.DATABASE_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
  app = await NestFactory.create<NestFastifyApplication>(TenantSharedReadAppModule, new FastifyAdapter({ logger: false }), { logger: false });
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
  await prisma.externalSubjectAccount.deleteMany({ where: { username: { startsWith: '测试-勿用-' } } });
  await prisma.project.deleteMany({ where: { code: { startsWith: '测试-勿用-' } } });
  const suffix = randomUUID().slice(0, 8);
  const projectA = await prisma.project.create({ data: { code: '测试-勿用-SA-' + suffix, name: '测试-勿用-共享读项目A', contractedAreaSqm: '5000.00', handoverDate: new Date('2026-12-01') } });
  const projectB = await prisma.project.create({ data: { code: '测试-勿用-SB-' + suffix, name: '测试-勿用-共享读项目B', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } });
  const householdA1 = await prisma.tenantHousehold.create({ data: { projectId: projectA.id, householdKeyCipher: encryptPii('测试-勿用-共享户甲'), householdBlindIndex: 'bi-sha-' + suffix } });
  const householdA2 = await prisma.tenantHousehold.create({ data: { projectId: projectA.id, householdKeyCipher: encryptPii('测试-勿用-共享户乙'), householdBlindIndex: 'bi-shb-' + suffix } });
  const householdB1 = await prisma.tenantHousehold.create({ data: { projectId: projectB.id, householdKeyCipher: encryptPii('测试-勿用-共享户丙'), householdBlindIndex: 'bi-shc-' + suffix } });
  tenantA1Id = (await createTenant({ projectId: projectA.id, householdId: householdA1.id, archiveLabel: '测试-勿用-档案甲', name: RAW_NAME, idCard: RAW_ID_CARD, phone: RAW_PHONE, stage: 'PENDING_INITIAL', index: 1 })).id;
  tenantA2Id = (await createTenant({ projectId: projectA.id, householdId: householdA2.id, archiveLabel: '测试-勿用-档案乙', name: '测试-勿用-只读乙', idCard: '110101199003033456', phone: '13800138003', stage: 'APPROVED', index: 2 })).id;
  tenantB1Id = (await createTenant({ projectId: projectB.id, householdId: householdB1.id, archiveLabel: '测试-勿用-档案丙', name: '测试-勿用-只读丙', idCard: '110101199005055678', phone: '13800138004', stage: 'PENDING_INITIAL', index: 3 })).id;
  await prisma.cohabitant.create({
    data: {
      projectId: projectA.id, tenantRefId: tenantA1Id,
      nameCipher: encryptPii(RAW_COHABITANT_NAME), nameBlindIndex: 'bi-sch-n-' + suffix,
      idCardCipher: encryptPii(RAW_COHABITANT_ID_CARD), idCardBlindIndex: 'bi-sch-i-' + suffix,
      phoneCipher: encryptPii(RAW_COHABITANT_PHONE), phoneBlindIndex: 'bi-sch-p-' + suffix, relation: '子女',
    },
  });
  const entrustParty = await prisma.entrustParty.create({ data: { oralName: '测试-勿用-共享读委托方', agreementPartyName: '测试-勿用-共享读协议方' } });
  projectAId = projectA.id;
  projectBId = projectB.id;
  clientToken = await seedExternalSubject({ subjectType: 'CLIENT_READONLY', entrustPartyId: entrustParty.id, projectIds: [projectAId] });
  tenantExternalToken = await seedExternalSubject({ subjectType: 'TENANT', tenantProfileId: tenantA1Id });
});

describe('CLIENT_READONLY 共享读通道（真 PG 集成）', () => {
  it('授权项目内列表只返回统一脱敏字段，不含明文与密文列', async () => {
    const res = await req<ListItem[]>('GET', '/api/v1/projects/' + projectAId + '/tenants', { token: clientToken });
    expect(res.status).toBe(200);
    const items = res.body.data ?? [];
    expect(items.map((item) => item.id).sort()).toEqual([tenantA1Id, tenantA2Id].sort());
    expect(res.body.meta?.pagination).toEqual({ page: 1, pageSize: 20, total: 2 });
    expect(items.find((item) => item.id === tenantA1Id)?.masked).toEqual({ name: maskName(RAW_NAME), idCard: maskIdCard(RAW_ID_CARD), phone: maskPhone(RAW_PHONE) });
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain(RAW_ID_CARD);
    expect(serialized).not.toContain(RAW_PHONE);
    expect(serialized).not.toContain('Cipher');
    expect(serialized).not.toContain('blindIndex');
  });

  it('详情复用脱敏投影：本人、同住人与紧急联系人全部为占位掩码', async () => {
    const res = await req<DetailItem>('GET', '/api/v1/tenants/' + tenantA1Id, { token: clientToken });
    expect(res.status).toBe(200);
    const detail = res.body.data;
    expect(detail?.archiveLabel).toBe('测试-勿用-档案甲');
    expect(detail?.masked).toEqual({ name: maskName(RAW_NAME), idCard: maskIdCard(RAW_ID_CARD), phone: maskPhone(RAW_PHONE) });
    expect(detail?.emergencyContactMasked).toEqual({ name: maskName(RAW_EMERGENCY_NAME), phone: maskPhone(RAW_EMERGENCY_PHONE), relation: '父母' });
    expect(detail?.cohabitants).toHaveLength(1);
    expect(detail?.cohabitants[0]?.masked).toEqual({ name: maskName(RAW_COHABITANT_NAME), idCard: maskIdCard(RAW_COHABITANT_ID_CARD), phone: maskPhone(RAW_COHABITANT_PHONE) });
    expect(detail?.householdOccupancy).toEqual({ hasActiveLease: false, activeContractIds: [] });
    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain(RAW_ID_CARD);
    expect(serialized).not.toContain(RAW_COHABITANT_ID_CARD);
    expect(serialized).not.toContain(RAW_COHABITANT_PHONE);
    expect(serialized).not.toContain('Cipher');
  });

  it('跨项目与不存在资源同构 403，未认证 401', async () => {
    const crossList = await req('GET', '/api/v1/projects/' + projectBId + '/tenants', { token: clientToken });
    const crossDetail = await req('GET', '/api/v1/tenants/' + tenantB1Id, { token: clientToken });
    const missing = await req('GET', '/api/v1/projects/' + randomUUID() + '/tenants', { token: clientToken });
    for (const res of [crossList, crossDetail, missing]) {
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe('AUTH_FORBIDDEN');
      expect(res.body.data).toBeUndefined();
    }
    expect(crossDetail.body.error).toEqual(crossList.body.error);
    expect(missing.body.error).toEqual(crossList.body.error);
    const anonymous = await req('GET', '/api/v1/projects/' + projectAId + '/tenants');
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.error?.code).toBe('AUTH_UNAUTHORIZED');
  });

  it('TENANT 外部主体不能进入共享读通道（401 且零取数）', async () => {
    const res = await req('GET', '/api/v1/projects/' + projectAId + '/tenants', { token: tenantExternalToken });
    expect(res.status).toBe(401);
    expect(res.body.error?.code).toBe('AUTH_UNAUTHORIZED');
    expect(res.body.data).toBeUndefined();
  });

  it('共享通道仅只读：CLIENT_READONLY 写租客与提交审核均 401 且零写入', async () => {
    const tenantCountBefore = await prisma.tenant.count();
    const createRes = await req('POST', '/api/v1/projects/' + projectAId + '/tenants', {
      token: clientToken, headers: { 'Idempotency-Key': '测试-勿用-idem-' + randomUUID() }, body: { registration: { name: '测试-勿用-写入尝试' } },
    });
    expect(createRes.status).toBe(401);
    expect(createRes.body.error?.code).toBe('AUTH_UNAUTHORIZED');
    const reviewRes = await req('POST', '/api/v1/tenants/' + tenantA1Id + '/reviews/initial', {
      token: clientToken, headers: { 'Idempotency-Key': '测试-勿用-idem-' + randomUUID() }, body: { conclusion: 'PASS', expectedVersion: 0 },
    });
    expect(reviewRes.status).toBe(401);
    expect(reviewRes.body.error?.code).toBe('AUTH_UNAUTHORIZED');
    expect(await prisma.tenant.count()).toBe(tenantCountBefore);
    expect(await prisma.tenantReviewRecord.count({ where: { tenantRefId: tenantA1Id } })).toBe(0);
  });
});
