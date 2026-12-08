import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Controller, Get, Module, applyDecorators } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import type { DataScopeMode, InternalRoleCode } from '@prisma/client';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { encryptPii, hashPassword } from '../../src/auth/auth-crypto';
import type { ProjectDataScope } from '../../src/auth/auth.constants';
import { AuthModule } from '../../src/auth/auth.module';
import { MATRIX_ROLES, PERMISSION_MATRIX, type PermissionMatrixEntry } from '../../src/auth/permission-matrix';
import { ProjectScopeSource, RequirePermission } from '../../src/auth/rbac.guards';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { HealthController } from '../../src/health.controller';
import { assertPermissionMatrixIntegrity, runPermissionMatrixSuite, type OperationProbe } from '../helpers/permission-matrix-runner';

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = `sgx_test_matrix_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const u = new URL(rawUrl);
  u.searchParams.set('schema', schema);
  return u.toString();
};
const TEST_DB_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
const MIGRATOR_DB_URL = withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME);
const clock = createFixedClock('2026-12-08');
const PROJECT_A_ID = randomUUID();
const PROJECT_B_ID = randomUUID();
const TEST_ROLES: readonly InternalRoleCode[] = MATRIX_ROLES;

// 已登记的受保护操作码（与下方探针路由一一对应），用于检测「新增受保护操作未登记矩阵/probe」。
const REGISTERED_OPERATION_CODES: readonly string[] = [
  'room:read', 'room:write', 'pricing:write', 'tenant:write', 'tenant:initial_review', 'tenant:final_review',
  'contract:write', 'paper_contract:manage', 'billing:generate', 'billing:collect', 'billing:waive',
  'checkout:inspect', 'checkout:approve:node1', 'checkout:approve:node2', 'checkout:approve:node3', 'checkout:approve:node4',
  'checkout:refund', 'repair:handle', 'performance:manage', 'entrust:report_export', 'document:view_original', 'staff:manage', 'project:create',
];

const handledOperations: string[] = [];
function handle(operationCode: string) {
  handledOperations.push(operationCode);
  return { operationCode };
}
const probePath = (operationCode: string) => operationCode.replace(/:/g, '/');
const scopedProbe = (operationCode: string) => applyDecorators(Get(probePath(operationCode)), RequirePermission(operationCode), ProjectScopeSource({ kind: 'PROJECT', from: 'query', key: 'projectId' }));
const plainProbe = (operationCode: string) => applyDecorators(Get(probePath(operationCode)), RequirePermission(operationCode));

@Controller('api/v1/permission-probe')
class PermissionProbeController {
  @scopedProbe('room:read') roomRead() { return handle('room:read'); }
  @scopedProbe('room:write') roomWrite() { return handle('room:write'); }
  @scopedProbe('pricing:write') pricingWrite() { return handle('pricing:write'); }
  @scopedProbe('tenant:write') tenantWrite() { return handle('tenant:write'); }
  @scopedProbe('tenant:initial_review') tenantInitialReview() { return handle('tenant:initial_review'); }
  @scopedProbe('tenant:final_review') tenantFinalReview() { return handle('tenant:final_review'); }
  @scopedProbe('contract:write') contractWrite() { return handle('contract:write'); }
  @scopedProbe('paper_contract:manage') paperContractManage() { return handle('paper_contract:manage'); }
  @scopedProbe('billing:generate') billingGenerate() { return handle('billing:generate'); }
  @scopedProbe('billing:collect') billingCollect() { return handle('billing:collect'); }
  @scopedProbe('billing:waive') billingWaive() { return handle('billing:waive'); }
  @scopedProbe('checkout:inspect') checkoutInspect() { return handle('checkout:inspect'); }
  @scopedProbe('checkout:approve:node1') checkoutApproveNode1() { return handle('checkout:approve:node1'); }
  @scopedProbe('checkout:approve:node2') checkoutApproveNode2() { return handle('checkout:approve:node2'); }
  @scopedProbe('checkout:approve:node3') checkoutApproveNode3() { return handle('checkout:approve:node3'); }
  @scopedProbe('checkout:approve:node4') checkoutApproveNode4() { return handle('checkout:approve:node4'); }
  @scopedProbe('checkout:refund') checkoutRefund() { return handle('checkout:refund'); }
  @scopedProbe('repair:handle') repairHandle() { return handle('repair:handle'); }
  @scopedProbe('performance:manage') performanceManage() { return handle('performance:manage'); }
  @scopedProbe('entrust:report_export') entrustReportExport() { return handle('entrust:report_export'); }
  @scopedProbe('document:view_original') documentViewOriginal() { return handle('document:view_original'); }
  @plainProbe('staff:manage') staffManage() { return handle('staff:manage'); }
  @plainProbe('project:create') projectCreate() { return handle('project:create'); }
}

@Module({ imports: [AuthModule.forRoot(clock)], controllers: [HealthController, PermissionProbeController], providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }] })
class TestPermissionMatrixAppModule {}

let app: NestFastifyApplication, prisma: PrismaService, migratorPrisma: PrismaService;

type ProbeResponse = { statusCode: number; body: unknown };

async function request(method: 'GET' | 'POST', url: string, token?: string, body?: unknown): Promise<ProbeResponse> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: body !== undefined ? JSON.stringify(body) : undefined });
  return { statusCode: res.statusCode, body: res.json() };
}

async function createStaff(roleCode: InternalRoleCode, projectIds: readonly string[], dataScopeMode: DataScopeMode) {
  const s = randomUUID().slice(0, 8);
  return prisma.staffAccount.create({
    data: {
      username: `测试-勿用-matrix-${s}`,
      passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-矩阵'),
      nameBlindIndex: `bi-mn-${s}`,
      phoneCipher: encryptPii('13800138000'),
      phoneBlindIndex: `bi-mp-${s}`,
      dataScopeMode,
      roleBindings: { create: [{ roleCode, createdBy: '测试-勿用-seed' }] },
      projectScopes: { create: projectIds.map((projectId) => ({ projectId, createdBy: '测试-勿用-seed' })) },
    },
  });
}

async function issueActor(role: InternalRoleCode, scope: ProjectDataScope): Promise<{ token: string }> {
  const staff = await createStaff(role, scope.projectIds, scope.mode);
  const login = await request('POST', '/api/v1/auth/login', undefined, { username: staff.username, password: 'SgxTestPass!2026' });
  expect(login.statusCode).toBe(200);
  return { token: (login.body as { data: { accessToken: string } }).data.accessToken };
}

async function snapshotWriteState(): Promise<Record<string, number | string>> {
  return { handlerInvocations: handledOperations.length, roleBindingCount: await prisma.staffRoleBinding.count() };
}

const probes: readonly OperationProbe[] = PERMISSION_MATRIX.map((entry) => ({
  operationCode: entry.operationCode,
  expectedAllowStatuses: [200],
  expectedDenyCode: 'AUTH_FORBIDDEN',
  snapshotWriteState,
  invoke: async ({ actorToken, projectId, targetState = 'EXISTING' }) => {
    const targetProjectId = targetState === 'MISSING' ? randomUUID() : projectId;
    const query = entry.requiresProjectScope ? `?projectId=${targetProjectId}` : '';
    return request('GET', `/api/v1/permission-probe/${probePath(entry.operationCode)}${query}`, actorToken);
  },
}));

const EXTRA_MATRIX_ENTRY: PermissionMatrixEntry = {
  operationCode: 'inventory:write',
  domainIssue: '#0',
  decisions: { LEASING: 'PENDING', FINANCE: 'PENDING', BUSINESS_MANAGER: 'PENDING', REGIONAL_MANAGER: 'PENDING' },
  requiresProjectScope: true,
};

describe('assertPermissionMatrixIntegrity（无库）', () => {
  it('矩阵、已登记受保护操作与 probe 三者不一致时确定性失败', () => {
    expect(() => assertPermissionMatrixIntegrity(PERMISSION_MATRIX, TEST_ROLES, [...REGISTERED_OPERATION_CODES, 'inventory:write'], probes)).toThrow(/inventory:write/);
    expect(() => assertPermissionMatrixIntegrity([...PERMISSION_MATRIX, EXTRA_MATRIX_ENTRY], TEST_ROLES, REGISTERED_OPERATION_CODES, probes)).toThrow(/inventory:write/);
    expect(() => assertPermissionMatrixIntegrity(PERMISSION_MATRIX, TEST_ROLES, REGISTERED_OPERATION_CODES, probes.filter((probe) => probe.operationCode !== 'staff:manage'))).toThrow(/staff:manage/);
  });
});

describe('权限矩阵参数化（真 PG 集成）', () => {
  beforeAll(async () => {
    migratorPrisma = new PrismaService({ datasources: { db: { url: BASE_MIGRATOR_DB_URL } } });
    await migratorPrisma.$connect();
    await migratorPrisma.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${SCHEMA_NAME}"`);
    await migratorPrisma.$executeRawUnsafe(`GRANT ALL ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
    execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: path.resolve(__dirname, '../..'), env: { ...process.env, DATABASE_URL: MIGRATOR_DB_URL }, stdio: 'pipe' });
    await migratorPrisma.$executeRawUnsafe(`GRANT USAGE ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
    await migratorPrisma.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
    process.env.DATABASE_URL = TEST_DB_URL;
    app = await NestFactory.create<NestFastifyApplication>(TestPermissionMatrixAppModule, new FastifyAdapter({ logger: false }), { logger: false });
    await app.init();
    prisma = app.get(PrismaService);
    assertPermissionMatrixIntegrity(PERMISSION_MATRIX, TEST_ROLES, REGISTERED_OPERATION_CODES, probes);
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
    handledOperations.length = 0;
    await prisma.staffAccount.deleteMany({ where: { username: { startsWith: '测试-勿用-' } } });
    await prisma.project.deleteMany({ where: { code: { startsWith: '测试-勿用-' } } });
    const s = randomUUID().slice(0, 8);
    await prisma.project.create({ data: { id: PROJECT_A_ID, code: `测试-勿用-PA-${s}`, name: '测试-勿用-项目A', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } });
    await prisma.project.create({ data: { id: PROJECT_B_ID, code: `测试-勿用-PB-${s}`, name: '测试-勿用-项目B', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } });
  });

  runPermissionMatrixSuite({ roles: TEST_ROLES, matrix: PERMISSION_MATRIX, probes, issueActor, projectAId: PROJECT_A_ID, projectBId: PROJECT_B_ID });
});
