import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { createFixedClock, type ClockPort } from '@sgx/domain-rules/clock';
import { encryptPii, hashPassword } from '../../src/auth/auth-crypto';
import { AuthModule } from '../../src/auth/auth.module';
import { BillingModule } from '../../src/billing/billing.module';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';

export const BASE_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
export const MIGRATOR_BASE_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_DB_URL;
export const TEST_CLOCK = createFixedClock('2026-12-08');

export const withSchema = (rawUrl: string, schemaName: string): string => {
  const url = new URL(rawUrl);
  url.searchParams.set('schema', schemaName);
  return url.toString();
};

@Module({
  imports: [AuthModule.forRoot(TEST_CLOCK), BillingModule.forRoot({ clock: TEST_CLOCK })],
  providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }],
})
export class BillingPgTestModule {}

export interface BillingHarness {
  readonly schemaName: string;
  readonly prisma: PrismaService;
  readonly migrator: PrismaService;
  readonly app: NestFastifyApplication;
}

export async function createBillingHarness(schemaName: string): Promise<BillingHarness> {
  const migrator = new PrismaService({ datasources: { db: { url: MIGRATOR_BASE_URL } } });
  await migrator.$connect();
  await migrator.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${schemaName}"`);
  await migrator.$executeRawUnsafe(`GRANT ALL ON SCHEMA "${schemaName}" TO PUBLIC`);
  const migratorUrl = withSchema(MIGRATOR_BASE_URL, schemaName);
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: path.resolve(__dirname, '../..'), env: { ...process.env, DATABASE_URL: migratorUrl }, stdio: 'pipe' });
  await migrator.$executeRawUnsafe(`GRANT USAGE ON SCHEMA "${schemaName}" TO PUBLIC`);
  await migrator.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${schemaName}" TO PUBLIC`);
  process.env.DATABASE_URL = withSchema(BASE_DB_URL, schemaName);
  const app = await NestFactory.create<NestFastifyApplication>(BillingPgTestModule, new FastifyAdapter({ logger: false }), { logger: false });
  await app.init();
  const prisma = app.get(PrismaService);
  return { schemaName, prisma, migrator, app };
}

export async function disposeBillingHarness(harness: BillingHarness | undefined): Promise<void> {
  if (!harness) return;
  await harness.app.close();
  await harness.migrator.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${harness.schemaName}" CASCADE`);
  await harness.migrator.$disconnect();
}

export async function resetBillingData(harness: BillingHarness): Promise<void> {
  TEST_CLOCK.reset();
  await harness.migrator.$executeRawUnsafe(`TRUNCATE TABLE "${harness.schemaName}"."audit_logs"`);
  await harness.prisma.billWaiver.deleteMany();
  await harness.prisma.collection.deleteMany();
  await harness.prisma.billLine.deleteMany();
  await harness.prisma.bill.deleteMany();
  await harness.prisma.contract.deleteMany();
  await harness.prisma.contractParameterConfig.deleteMany();
  await harness.prisma.tenant.deleteMany();
  await harness.prisma.tenantHousehold.deleteMany();
  await harness.prisma.entrustParty.deleteMany();
  await harness.prisma.room.deleteMany();
  await harness.prisma.building.deleteMany();
  await harness.prisma.project.deleteMany();
  await harness.prisma.staffAccount.deleteMany();
}

export interface BillingScenario {
  readonly projectId: string;
  readonly roomId: string;
  readonly tenantRefId: string;
  readonly entrustPartyId: string;
  readonly contractId: string;
  readonly contractNo: string;
}

/** 测试-勿用 报修/账单场景：项目+楼栋+房间+委托方+户+租客+合同+签约参数（月租 1200/押金 1000/定金 500/季付/提前 15 天）。 */
export async function seedBillingScenario(prisma: PrismaService, suffix = randomUUID().slice(0, 8)): Promise<BillingScenario> {
  const project = await prisma.project.create({ data: { code: `测试-勿用-BILL-${suffix}`, name: `测试-勿用-账单项目-${suffix}`, contractedAreaSqm: '1000.00', handoverDate: new Date('2026-01-01') } });
  const building = await prisma.building.create({ data: { projectId: project.id, code: `测试-勿用-B-${suffix}`, name: `测试-勿用-楼栋-${suffix}`, floorCount: 1, roomsPerFloor: 8 } });
  const room = await prisma.room.create({ data: { projectId: project.id, buildingId: building.id, roomNumber: `测试-勿用-15-01-01-${suffix}`, floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '75.00' } });
  const entrustParty = await prisma.entrustParty.create({ data: { oralName: `测试-勿用-委托方-${suffix}`, agreementPartyName: `测试-勿用-运营方-${suffix}` } });
  const household = await prisma.tenantHousehold.create({ data: { projectId: project.id, householdKeyCipher: encryptPii('测试-勿用-户'), householdBlindIndex: `hb-${suffix}` } });
  const tenant = await prisma.tenant.create({
    data: {
      projectId: project.id, householdId: household.id, archiveLabel: `测试-勿用-归档-${suffix}`,
      nameCipher: encryptPii('测试-勿用-租客'), nameBlindIndex: `nb-${suffix}`,
      idCardCipher: encryptPii('110101199001011234'), idCardBlindIndex: `ib-${suffix}`,
      phoneCipher: encryptPii('13800138000'), phoneBlindIndex: `pb-${suffix}`,
      gender: 'MALE', birthDate: new Date('1990-01-01'), maritalStatus: 'UNMARRIED', workCity: 'TEST',
      ownsHighTechZoneProperty: false, emergencyNameCipher: encryptPii('测试-勿用-紧急联系人'), emergencyPhoneCipher: encryptPii('13900139000'), emergencyRelation: '朋友',
      stage: 'APPROVED',
    },
  });
  const contractNo = `测试-勿用-HT-${suffix}`;
  const contract = await prisma.contract.create({
    data: {
      contractNo, projectId: project.id, roomId: room.id, tenantRefId: tenant.id, entrustPartyId: entrustParty.id,
      leaseMode: 'INDIVIDUAL', lessorNameSnapshot: '测试-勿用-出租方', signDate: new Date('2026-03-10'), startDate: new Date('2026-03-10'), endDate: new Date('2027-03-09'),
      monthlyRent: '1200.00', leaseTermMonths: 12, paymentMethod: 'QUARTERLY', payAheadDays: 15, depositAmount: '1000.00', overdueDailyRate: '0.0200',
      terminationOverdueDays: 10, depositRefundDays: 7, roundPartialMonthUp: true, parameterConfigVersion: 0, status: 'ACTIVE',
    },
  });
  await prisma.contractParameterConfig.create({
    data: {
      projectId: project.id, lessorName: '测试-勿用-出租方', entrustPartyId: entrustParty.id, leaseTermMonths: 12, paymentMethod: 'QUARTERLY', payAheadDays: 15,
      depositAmount: '1000.00', overdueDailyRate: '0.0200', terminationOverdueDays: 10, depositRefundDays: 7, roundPartialMonthUp: true, earnestAmount: '500.00',
    },
  });
  return { projectId: project.id, roomId: room.id, tenantRefId: tenant.id, entrustPartyId: entrustParty.id, contractId: contract.id, contractNo };
}

export interface HttpResult {
  readonly status: number;
  readonly body: { success?: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } };
}

export async function request(app: NestFastifyApplication, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, options: { token?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<HttpResult> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  const response = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: options.body === undefined ? undefined : JSON.stringify(options.body) });
  return { status: response.statusCode, body: response.json() as HttpResult['body'] };
}

export function idempotencyKey(tag: string): Record<string, string> {
  return { 'Idempotency-Key': `idem-测试-勿用-${tag}-${randomUUID()}` };
}

export async function createStaffToken(app: NestFastifyApplication, prisma: PrismaService, roles: Array<'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER'>, projectIds: string[], scopeMode: 'ASSIGNED_PROJECTS' | 'ALL_PROJECTS' = 'ASSIGNED_PROJECTS'): Promise<{ token: string; staffId: string }> {
  const suffix = randomUUID().slice(0, 8);
  const staff = await prisma.staffAccount.create({
    data: {
      username: `测试-勿用-billing-${suffix}`, passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-员工'), nameBlindIndex: `bi-${suffix}`, phoneCipher: encryptPii('13800138000'), phoneBlindIndex: `bp-${suffix}`,
      dataScopeMode: scopeMode,
      roleBindings: { create: roles.map((roleCode) => ({ roleCode, createdBy: '测试-勿用-seed' })) },
      projectScopes: { create: projectIds.map((projectId) => ({ projectId, createdBy: '测试-勿用-seed' })) },
    },
  });
  const login = await request(app, 'POST', '/api/v1/auth/login', { body: { username: staff.username, password: 'SgxTestPass!2026' } });
  if (login.status !== 200) throw new Error(`登录失败: ${login.status} ${JSON.stringify(login.body)}`);
  return { token: (login.body.data as { accessToken: string }).accessToken, staffId: staff.id };
}

export type { ClockPort };
