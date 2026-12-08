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
import { DomainHttpException, GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { HealthController } from '../../src/health.controller';
import { PropertyModule } from '../../src/property/property.module';
import { assertNoVacantDays, projectCreateSchema } from '../../src/property/property-write.schemas';

type StaffRole = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER';
type DataScopeMode = 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS';

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = `sgx_test_property_write_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const url = new URL(rawUrl);
  url.searchParams.set('schema', schema);
  return url.toString();
};
const clock = createFixedClock('2026-12-08');
const VALID_PROJECT_BODY = {
  code: '测试-勿用-NEW-PROJECT',
  name: '测试-勿用-新建项目',
  contractedAreaSqm: '32015.20',
  handoverDate: '2026-12-31',
};

@Module({
  imports: [AuthModule.forRoot(clock), PropertyModule.forRoot({ clock })],
  controllers: [HealthController],
  providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }],
})
class PropertyWriteAppModule {}

let app: NestFastifyApplication;
let prisma: PrismaService;
let migratorPrisma: PrismaService;
let projectAId: string;

async function req(method: 'GET' | 'POST', url: string, opts?: { token?: string; body?: unknown; idempotencyKey?: string }) {
  const headers: Record<string, string> = {};
  if (opts?.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts?.body !== undefined) headers['content-type'] = 'application/json';
  if (opts?.idempotencyKey !== undefined) headers['idempotency-key'] = opts.idempotencyKey;
  const res = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts?.body === undefined ? undefined : JSON.stringify(opts.body) });
  return { status: res.statusCode, body: res.json() as { data?: unknown; error?: { code: string; message: string } } };
}

async function createAndLogin(roleCodes: StaffRole[], projectIds: string[], dataScopeMode: DataScopeMode) {
  const suffix = randomUUID().slice(0, 8);
  const staff = await prisma.staffAccount.create({
    data: {
      username: `测试-勿用-property-write-${suffix}`,
      passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-档案'),
      nameBlindIndex: `bi-pw-n-${suffix}`,
      phoneCipher: encryptPii('13800138000'),
      phoneBlindIndex: `bi-pw-p-${suffix}`,
      dataScopeMode,
      roleBindings: { create: roleCodes.map((roleCode) => ({ roleCode, createdBy: '测试-勿用-seed' })) },
      projectScopes: { create: projectIds.map((projectId) => ({ projectId, createdBy: '测试-勿用-seed' })) },
    },
  });
  const login = await req('POST', '/api/v1/auth/login', { body: { username: staff.username, password: 'SgxTestPass!2026' } });
  expect(login.status).toBe(200);
  return (login.body.data as { accessToken: string }).accessToken;
}

beforeAll(async () => {
  migratorPrisma = new PrismaService({ datasources: { db: { url: BASE_MIGRATOR_DB_URL } } });
  await migratorPrisma.$connect();
  await migratorPrisma.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${SCHEMA_NAME}"`);
  await migratorPrisma.$executeRawUnsafe(`GRANT ALL ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: path.resolve(__dirname, '../..'), env: { ...process.env, DATABASE_URL: withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME) }, stdio: 'pipe' });
  await migratorPrisma.$executeRawUnsafe(`GRANT USAGE ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  await migratorPrisma.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  process.env.DATABASE_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
  app = await NestFactory.create<NestFastifyApplication>(PropertyWriteAppModule, new FastifyAdapter({ logger: false }), { logger: false });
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
  await prisma.staffAccount.deleteMany({ where: { username: { startsWith: '测试-勿用-' } } });
  await prisma.project.deleteMany({ where: { code: { startsWith: '测试-勿用-' } } });
  const suffix = randomUUID().slice(0, 8);
  const projectA = await prisma.project.create({ data: { code: `测试-勿用-PA-${suffix}`, name: '测试-勿用-项目A', contractedAreaSqm: '32015.20', handoverDate: new Date('2026-12-31') } });
  projectAId = projectA.id;
});

describe('RQ-002 建项目：project:create 为待确认单元格（PENDING fail-closed），强制 ALL_PROJECTS', () => {
  it('POST /projects：四类内部角色均 403 AUTH_FORBIDDEN（含 ALL_PROJECTS），ASSIGNED_PROJECTS 亦 403，且项目表零写入', async () => {
    const countsBefore = await prisma.project.count();
    for (const role of ['LEASING', 'FINANCE', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER'] as const) {
      const token = await createAndLogin([role], [], 'ALL_PROJECTS');
      const res = await req('POST', '/api/v1/projects', { token, body: VALID_PROJECT_BODY, idempotencyKey: randomUUID() });
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe('AUTH_FORBIDDEN');
      expect(res.body.data).toBeUndefined();
    }
    const assignedToken = await createAndLogin(['LEASING'], [projectAId], 'ASSIGNED_PROJECTS');
    const assigned = await req('POST', '/api/v1/projects', { token: assignedToken, body: VALID_PROJECT_BODY, idempotencyKey: randomUUID() });
    expect(assigned.status).toBe(403);
    expect(assigned.body.error?.code).toBe('AUTH_FORBIDDEN');
    expect(await prisma.project.count()).toBe(countsBefore);
    expect(await prisma.project.findFirst({ where: { code: VALID_PROJECT_BODY.code } })).toBeNull();
  });

  it('未认证访问 POST /projects 返回 401 AUTH_UNAUTHORIZED', async () => {
    const res = await req('POST', '/api/v1/projects', { body: VALID_PROJECT_BODY, idempotencyKey: randomUUID() });
    expect(res.status).toBe(401);
    expect(res.body.error?.code).toBe('AUTH_UNAUTHORIZED');
  });

  it('契约：projectCreateSchema 拒绝 JSON number/非法日期/未知字段，接受十进制字符串；assertNoVacantDays 递归拦截', () => {
    const parsed = projectCreateSchema.parse(VALID_PROJECT_BODY);
    expect(parsed.contractedAreaSqm).toBe('32015.20');
    expect(() => projectCreateSchema.parse({ ...VALID_PROJECT_BODY, contractedAreaSqm: 32015.2 })).toThrow();
    expect(() => projectCreateSchema.parse({ ...VALID_PROJECT_BODY, handoverDate: '2026-02-30' })).toThrow();
    expect(() => projectCreateSchema.parse({ ...VALID_PROJECT_BODY, unknownField: 'x' })).toThrow();
    for (const payload of [{ vacantDays: 1 }, { vacant_days: 1 }, { nested: [{ VacantDays: 1 }] }]) {
      let thrown: unknown;
      try { assertNoVacantDays(payload); } catch (error) { thrown = error; }
      expect(thrown).toBeInstanceOf(DomainHttpException);
      expect((thrown as DomainHttpException).errorCode).toBe('VACANT_DAYS_READONLY');
    }
    let cleanThrow: unknown = null;
    try { assertNoVacantDays(VALID_PROJECT_BODY); } catch (error) { cleanThrow = error; }
    expect(cleanThrow).toBeNull();
  });
});
