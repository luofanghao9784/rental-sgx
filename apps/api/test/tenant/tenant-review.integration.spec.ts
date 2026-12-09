import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { maskName } from '@sgx/domain-rules/masking';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { encryptPii, hashPassword } from '../../src/auth/auth-crypto';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { AuthModule } from '../../src/auth/auth.module';
import { evaluatePermission } from '../../src/auth/permission-matrix';
import { DomainHttpException, GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { HealthController } from '../../src/health.controller';
import { TenantModule } from '../../src/tenant/tenant.module';
import { TenantReviewAuthorizer } from '../../src/tenant/tenant-review.authorizer';

type StaffRole = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER';
type DataScopeMode = 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS';
type TenantStage = 'PENDING_INITIAL' | 'PENDING_FINAL' | 'APPROVED' | 'REJECTED';
type ReviewBody = { conclusion: 'PASS' | 'REJECT'; opinion?: string; externalRefNo?: string; expectedVersion: number };
type ReviewData = { tenantId: string; stage: TenantStage; version: number; reviewRecord: { id: string; reviewStage: string; conclusion: string; reviewerRole: string; reviewerNameMasked: string; opinion: string } };
type ApiBody<T> = { success?: boolean; data?: T; error?: { code: string; message: string } };

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = 'sgx_test_tenant_review_' + randomUUID().slice(0, 8);
const withSchema = (rawUrl: string, schema: string) => { const url = new URL(rawUrl); url.searchParams.set('schema', schema); return url.toString(); };
const clock = createFixedClock('2026-12-08');
const IDEMPOTENCY = () => '测试-勿用-idem-' + randomUUID();

/** 测试注入：生产 P-01 矩阵 tenant:final_review 四角色均 PENDING，此处仅对 LEASING 放开终审以覆盖成功/并发路径；其余仍按真实矩阵 fail-closed。 */
const testReviewAuthorizer = {
  assertAllowed: (operationCode: string, actor: InternalActorContext | undefined) => {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
    if (operationCode === 'tenant:final_review' && actor.roles.includes('LEASING')) return;
    if (evaluatePermission(operationCode, actor.roles) !== 'ALLOW') throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前角色无权执行该审核操作');
  },
};

@Module({
  imports: [AuthModule.forRoot(clock), TenantModule.forRoot({ clock })],
  controllers: [HealthController],
  providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }],
})
class TenantReviewAppModule {}

let app: NestFastifyApplication;
let prisma: PrismaService;
let migratorPrisma: PrismaService;
let projectAId = '';
let projectBId = '';
let tenantInitialId = '';
let tenantFinalId = '';
let tenantOccupiedId = '';

async function injectOn<T = ReviewData>(target: NestFastifyApplication, method: 'GET' | 'POST', url: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string> }): Promise<{ status: number; body: ApiBody<T> }> {
  const headers: Record<string, string> = { ...opts?.headers };
  if (opts?.token) headers.authorization = 'Bearer ' + opts.token;
  if (opts?.body !== undefined) headers['content-type'] = 'application/json';
  const res = await target.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts?.body === undefined ? undefined : JSON.stringify(opts.body) });
  return { status: res.statusCode, body: res.json() as ApiBody<T> };
}
const req = <T = ReviewData>(method: 'GET' | 'POST', url: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string> }) => injectOn<T>(app, method, url, opts);

async function createAndLogin(roleCodes: StaffRole[], projectIds: string[], dataScopeMode: DataScopeMode = 'ASSIGNED_PROJECTS') {
  const suffix = randomUUID().slice(0, 8);
  const staff = await prisma.staffAccount.create({
    data: {
      username: '测试-勿用-review-' + suffix, passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-审核人'), nameBlindIndex: 'bi-rn-' + suffix,
      phoneCipher: encryptPii('13800138000'), phoneBlindIndex: 'bi-rp-' + suffix, dataScopeMode,
      roleBindings: { create: roleCodes.map((roleCode) => ({ roleCode, createdBy: '测试-勿用-seed' })) },
      projectScopes: { create: projectIds.map((projectId) => ({ projectId, createdBy: '测试-勿用-seed' })) },
    },
  });
  const login = await req<{ accessToken: string }>('POST', '/api/v1/auth/login', { body: { username: staff.username, password: 'SgxTestPass!2026' } });
  expect(login.status).toBe(200);
  return { token: login.body.data?.accessToken ?? '', staffId: staff.id };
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

const reviewUrl = (tenantId: string, stage: 'initial' | 'final') => '/api/v1/tenants/' + tenantId + '/reviews/' + stage;
const reviewBody = (overrides: Partial<ReviewBody> = {}): ReviewBody => ({ conclusion: 'PASS', expectedVersion: 0, ...overrides });
const writeHeaders = (key: string = IDEMPOTENCY()) => ({ 'idempotency-key': key });
const auditCount = async (actionCode: string, resourceId: string) => prisma.auditLog.count({ where: { actionCode, resourceId } });

beforeAll(async () => {
  migratorPrisma = new PrismaService({ datasources: { db: { url: BASE_MIGRATOR_DB_URL } } });
  await migratorPrisma.$connect();
  await migratorPrisma.$executeRawUnsafe('CREATE SCHEMA IF NOT EXISTS "' + SCHEMA_NAME + '"');
  await migratorPrisma.$executeRawUnsafe('GRANT ALL ON SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: path.resolve(__dirname, '../..'), env: { ...process.env, DATABASE_URL: withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME) }, stdio: 'pipe' });
  await migratorPrisma.$executeRawUnsafe('GRANT USAGE ON SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
  await migratorPrisma.$executeRawUnsafe('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
  process.env.DATABASE_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
  const moduleRef = await Test.createTestingModule({ imports: [TenantReviewAppModule] })
    .overrideProvider(TenantReviewAuthorizer).useValue(testReviewAuthorizer).compile();
  app = moduleRef.createNestApplication(new FastifyAdapter({ logger: false }), { logger: false });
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
  const projectA = await prisma.project.create({ data: { code: '测试-勿用-RA-' + suffix, name: '测试-勿用-审核项目A', contractedAreaSqm: '5000.00', handoverDate: new Date('2026-12-01') } });
  const projectB = await prisma.project.create({ data: { code: '测试-勿用-RB-' + suffix, name: '测试-勿用-审核项目B', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } });
  projectAId = projectA.id;
  projectBId = projectB.id;
  const householdAlone = await prisma.tenantHousehold.create({ data: { projectId: projectA.id, householdKeyCipher: encryptPii('测试-勿用-独立户'), householdBlindIndex: 'bi-alone-' + suffix } });
  const householdFinal = await prisma.tenantHousehold.create({ data: { projectId: projectA.id, householdKeyCipher: encryptPii('测试-勿用-终审户'), householdBlindIndex: 'bi-final-' + suffix } });
  const householdOccupied = await prisma.tenantHousehold.create({ data: { projectId: projectA.id, householdKeyCipher: encryptPii('测试-勿用-占用户'), householdBlindIndex: 'bi-occup-' + suffix } });
  tenantInitialId = (await createTenant({ projectId: projectA.id, householdId: householdAlone.id, label: '测试-勿用-待初审', stage: 'PENDING_INITIAL', index: 1 })).id;
  tenantFinalId = (await createTenant({ projectId: projectA.id, householdId: householdFinal.id, label: '测试-勿用-待终审', stage: 'PENDING_FINAL', index: 2 })).id;
  tenantOccupiedId = (await createTenant({ projectId: projectA.id, householdId: householdOccupied.id, label: '测试-勿用-占用户待终审', stage: 'PENDING_FINAL', index: 3 })).id;
  await createTenant({ projectId: projectA.id, householdId: householdOccupied.id, label: '测试-勿用-占用户已通过', stage: 'APPROVED', index: 4 });
});

describe('两级审核状态机 API（真 PG 集成）', () => {
  it('初审通过推进 PENDING_FINAL 并落库复核记录与审计（家庭不加版本）', async () => {
    const { token, staffId } = await createAndLogin(['LEASING'], [projectAId]);
    const res = await req('POST', reviewUrl(tenantInitialId, 'initial'), { token, body: reviewBody({ opinion: '测试-勿用-初审通过' }), headers: writeHeaders() });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ tenantId: tenantInitialId, stage: 'PENDING_FINAL', version: 1 });
    expect(res.body.data?.reviewRecord).toMatchObject({ reviewStage: 'INITIAL', conclusion: 'PASS', reviewerRole: 'LEASING', opinion: '测试-勿用-初审通过' });
    expect(res.body.data?.reviewRecord.reviewerNameMasked).toBe(maskName(staffId));
    expect((await prisma.tenant.findUnique({ where: { id: tenantInitialId } }))?.stage).toBe('PENDING_FINAL');
    expect(await prisma.tenantReviewRecord.count({ where: { tenantRefId: tenantInitialId } })).toBe(1);
    expect(await auditCount('tenant:initial_review', tenantInitialId)).toBe(1);
    const audit = await prisma.auditLog.findFirst({ where: { actionCode: 'tenant:initial_review', resourceId: tenantInitialId } });
    expect(audit?.actorRolesSnapshot).toEqual(['LEASING']);
    expect(audit?.amountBefore).toBeNull();
    expect((await prisma.tenantHousehold.findFirst({ where: { tenants: { some: { id: tenantInitialId } } } }))?.version).toBe(0);
  });

  it('初审驳回直接终止且驳回必须填写意见（400 零写入）', async () => {
    const { token } = await createAndLogin(['LEASING'], [projectAId]);
    const missing = await req('POST', reviewUrl(tenantInitialId, 'initial'), { token, body: reviewBody({ conclusion: 'REJECT' }), headers: writeHeaders() });
    expect(missing.status).toBe(400);
    expect(missing.body.error?.code).toBe('VALIDATION_ERROR');
    expect(await prisma.tenantReviewRecord.count({ where: { tenantRefId: tenantInitialId } })).toBe(0);
    const rejected = await req('POST', reviewUrl(tenantInitialId, 'initial'), { token, body: reviewBody({ conclusion: 'REJECT', opinion: ' 测试-勿用-资料不齐 ' }), headers: writeHeaders() });
    expect(rejected.status).toBe(200);
    expect(rejected.body.data).toMatchObject({ stage: 'REJECTED', version: 1 });
    expect((await prisma.tenantReviewRecord.findFirst({ where: { tenantRefId: tenantInitialId } }))?.opinion).toBe('测试-勿用-资料不齐');
  });

  it('状态机顺序错误返回 409 REVIEW_ORDER_INVALID 且零写入', async () => {
    const { token } = await createAndLogin(['LEASING'], [projectAId]);
    const earlyFinal = await req('POST', reviewUrl(tenantInitialId, 'final'), { token, body: reviewBody(), headers: writeHeaders() });
    expect(earlyFinal.status).toBe(409);
    expect(earlyFinal.body.error?.code).toBe('REVIEW_ORDER_INVALID');
    const lateInitial = await req('POST', reviewUrl(tenantFinalId, 'initial'), { token, body: reviewBody(), headers: writeHeaders() });
    expect(lateInitial.status).toBe(409);
    expect(lateInitial.body.error?.code).toBe('REVIEW_ORDER_INVALID');
    expect(await prisma.tenantReviewRecord.count({ where: { tenantRefId: { in: [tenantInitialId, tenantFinalId] } } })).toBe(0);
    expect((await prisma.tenant.findUnique({ where: { id: tenantInitialId } }))?.version).toBe(0);
    expect((await prisma.tenant.findUnique({ where: { id: tenantFinalId } }))?.version).toBe(0);
  });

  it('权限与范围：FINANCE 初审 403、跨项目 403 同构、未认证 401', async () => {
    const { token: finance } = await createAndLogin(['FINANCE'], [projectAId]);
    const denied = await req('POST', reviewUrl(tenantInitialId, 'initial'), { token: finance, body: reviewBody(), headers: writeHeaders() });
    expect(denied.status).toBe(403);
    expect(denied.body.error?.code).toBe('AUTH_FORBIDDEN');
    const { token: cross } = await createAndLogin(['LEASING'], [projectBId]);
    const crossProject = await req('POST', reviewUrl(tenantInitialId, 'initial'), { token: cross, body: reviewBody(), headers: writeHeaders() });
    const anonymous = await req('POST', reviewUrl(tenantInitialId, 'initial'), { body: reviewBody(), headers: writeHeaders() });
    expect(crossProject.status).toBe(403);
    expect(crossProject.body.error?.code).toBe('AUTH_FORBIDDEN');
    expect(crossProject.body.error?.message).toBe('当前账号无权访问该项目资源');
    expect(anonymous.status).toBe(401);
    expect(await prisma.tenantReviewRecord.count({ where: { tenantRefId: tenantInitialId } })).toBe(0);
  });

  it('初审通过后终审通过推进 APPROVED、家庭版本 +1、双审计同事务', async () => {
    const { token } = await createAndLogin(['LEASING'], [projectAId]);
    const initial = await req('POST', reviewUrl(tenantInitialId, 'initial'), { token, body: reviewBody(), headers: writeHeaders() });
    expect(initial.status).toBe(200);
    const final = await req('POST', reviewUrl(tenantInitialId, 'final'), { token, body: reviewBody({ expectedVersion: 1, externalRefNo: '测试-勿用-外部编号' }), headers: writeHeaders() });
    expect(final.status).toBe(200);
    expect(final.body.data).toMatchObject({ tenantId: tenantInitialId, stage: 'APPROVED', version: 2 });
    expect(final.body.data?.reviewRecord).toMatchObject({ reviewStage: 'FINAL', conclusion: 'PASS', reviewerRole: 'LEASING' });
    expect(await auditCount('tenant:final_review', tenantInitialId)).toBe(1);
    const household = await prisma.tenantHousehold.findFirst({ where: { tenants: { some: { id: tenantInitialId } } } });
    expect(household?.version).toBe(1);
    expect((await prisma.tenantReviewRecord.findFirst({ where: { tenantRefId: tenantInitialId, reviewStage: 'FINAL' } }))?.externalRefNo).toBe('测试-勿用-外部编号');
  });

  it('一家庭一间：终审通过被家庭占用阻断 409 且保持 PENDING_FINAL，驳回不受阻断', async () => {
    const { token } = await createAndLogin(['LEASING'], [projectAId]);
    const blocked = await req('POST', reviewUrl(tenantOccupiedId, 'final'), { token, body: reviewBody(), headers: writeHeaders() });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error?.code).toBe('HOUSEHOLD_ALREADY_HAS_ROOM');
    expect((await prisma.tenant.findUnique({ where: { id: tenantOccupiedId } }))?.stage).toBe('PENDING_FINAL');
    expect(await prisma.tenantReviewRecord.count({ where: { tenantRefId: tenantOccupiedId } })).toBe(0);
    expect((await prisma.tenantHousehold.findFirst({ where: { tenants: { some: { id: tenantOccupiedId } } } }))?.version).toBe(0);
    const rejected = await req('POST', reviewUrl(tenantOccupiedId, 'final'), { token, body: reviewBody({ conclusion: 'REJECT', opinion: '测试-勿用-终审驳回' }), headers: writeHeaders() });
    expect(rejected.status).toBe(200);
    expect(rejected.body.data?.stage).toBe('REJECTED');
    expect((await prisma.tenantHousehold.findFirst({ where: { tenants: { some: { id: tenantOccupiedId } } } }))?.version).toBe(0);
  });

  it('幂等重放返回首次结果且仅写一次，同键异载荷 409', async () => {
    const { token } = await createAndLogin(['LEASING'], [projectAId]);
    const key = IDEMPOTENCY();
    const first = await req('POST', reviewUrl(tenantFinalId, 'final'), { token, body: reviewBody(), headers: writeHeaders(key) });
    expect(first.status).toBe(200);
    const replay = await req('POST', reviewUrl(tenantFinalId, 'final'), { token, body: reviewBody(), headers: writeHeaders(key) });
    expect(replay.status).toBe(200);
    expect(replay.body.data).toEqual(first.body.data);
    expect(await prisma.tenantReviewRecord.count({ where: { tenantRefId: tenantFinalId } })).toBe(1);
    expect(await auditCount('tenant:final_review', tenantFinalId)).toBe(1);
    const conflict = await req('POST', reviewUrl(tenantFinalId, 'final'), { token, body: reviewBody({ conclusion: 'REJECT', opinion: '测试-勿用-异载荷' }), headers: writeHeaders(key) });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error?.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });

  it('版本过期返回 409 CONFLICT 且零写入', async () => {
    const { token } = await createAndLogin(['LEASING'], [projectAId]);
    const stale = await req('POST', reviewUrl(tenantFinalId, 'final'), { token, body: reviewBody({ expectedVersion: 7 }), headers: writeHeaders() });
    expect(stale.status).toBe(409);
    expect(stale.body.error?.code).toBe('CONFLICT');
    expect((await prisma.tenant.findUnique({ where: { id: tenantFinalId } }))?.stage).toBe('PENDING_FINAL');
    expect(await prisma.tenantReviewRecord.count({ where: { tenantRefId: tenantFinalId } })).toBe(0);
  });

  it('同一租客并发终审（两不同幂等键）恰一笔成功，另一笔 409 且版本只 +1', async () => {
    const { token } = await createAndLogin(['LEASING'], [projectAId]);
    const [left, right] = await Promise.all([
      req('POST', reviewUrl(tenantFinalId, 'final'), { token, body: reviewBody(), headers: writeHeaders() }),
      req('POST', reviewUrl(tenantFinalId, 'final'), { token, body: reviewBody(), headers: writeHeaders() }),
    ]);
    const statuses = [left.status, right.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    const failed = left.status === 409 ? left : right;
    expect(failed.body.error?.code).toBe('CONFLICT');
    expect(await prisma.tenantReviewRecord.count({ where: { tenantRefId: tenantFinalId } })).toBe(1);
    expect(await prisma.tenant.findUnique({ where: { id: tenantFinalId } })).toMatchObject({ stage: 'APPROVED', version: 1 });
  });

  it('同 household 两个 PENDING_FINAL 并发终审至多一笔成功，失败方 409 HOUSEHOLD_ALREADY_HAS_ROOM 且保持 PENDING_FINAL', async () => {
    const suffix = randomUUID().slice(0, 8);
    const household = await prisma.tenantHousehold.create({ data: { projectId: projectAId, householdKeyCipher: encryptPii('测试-勿用-并发户'), householdBlindIndex: 'bi-race-' + suffix } });
    const first = await createTenant({ projectId: projectAId, householdId: household.id, label: '测试-勿用-并发甲', stage: 'PENDING_FINAL', index: 11 });
    const second = await createTenant({ projectId: projectAId, householdId: household.id, label: '测试-勿用-并发乙', stage: 'PENDING_FINAL', index: 12 });
    const { token } = await createAndLogin(['LEASING'], [projectAId]);
    const [left, right] = await Promise.all([
      req('POST', reviewUrl(first.id, 'final'), { token, body: reviewBody(), headers: writeHeaders() }),
      req('POST', reviewUrl(second.id, 'final'), { token, body: reviewBody(), headers: writeHeaders() }),
    ]);
    const responses = [left, right];
    const successCount = responses.filter((res) => res.status === 200).length;
    expect(successCount).toBeLessThanOrEqual(1);
    for (const failed of responses.filter((res) => res.status !== 200)) {
      expect(failed.status).toBe(409);
      expect(failed.body.error?.code).toBe('HOUSEHOLD_ALREADY_HAS_ROOM');
    }
    const stages = await prisma.tenant.findMany({ where: { id: { in: [first.id, second.id] } }, select: { id: true, stage: true } });
    expect(stages.filter((row) => row.stage === 'APPROVED')).toHaveLength(successCount);
    expect(stages.filter((row) => row.stage === 'PENDING_FINAL')).toHaveLength(2 - successCount);
    expect(await prisma.tenantReviewRecord.count({ where: { tenantRefId: { in: [first.id, second.id] } } })).toBe(successCount);
    expect((await prisma.tenantHousehold.findUnique({ where: { id: household.id } }))?.version).toBe(successCount);
  });

  it('终审生产授权器默认 fail-closed：未注入放行时 LEASING 终审 403 且零写入', async () => {
    const { token } = await createAndLogin(['LEASING'], [projectAId]);
    const strictModule = await Test.createTestingModule({ imports: [TenantReviewAppModule] }).compile();
    const strictApp: NestFastifyApplication = strictModule.createNestApplication(new FastifyAdapter({ logger: false }), { logger: false });
    await strictApp.init();
    try {
      const denied = await injectOn(strictApp, 'POST', reviewUrl(tenantFinalId, 'final'), { token, body: reviewBody(), headers: writeHeaders() });
      expect(denied.status).toBe(403);
      expect(denied.body.error?.code).toBe('AUTH_FORBIDDEN');
    } finally {
      await strictApp.close();
    }
    expect((await prisma.tenant.findUnique({ where: { id: tenantFinalId } }))?.stage).toBe('PENDING_FINAL');
    expect(await prisma.tenantReviewRecord.count({ where: { tenantRefId: tenantFinalId } })).toBe(0);
  });
});
