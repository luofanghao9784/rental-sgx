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
import { ExternalAuthModule } from '../../src/external-auth/external-auth.module';
import { HealthController } from '../../src/health.controller';
import { WorkOrderModule } from '../../src/work-order/work-order.module';
import { WorkOrderService } from '../../src/work-order/work-order.service';

const BASE_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const MIGRATOR_BASE_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_DB_URL;
const SCHEMA_NAME = `sgx_test_responsibility_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string) => { const u = new URL(rawUrl); u.searchParams.set('schema', SCHEMA_NAME); return u.toString(); };
const TEST_DB_URL = withSchema(BASE_DB_URL);
const MIGRATOR_DB_URL = withSchema(MIGRATOR_BASE_URL);
const clock = createFixedClock('2026-12-08');

@Module({
  imports: [AuthModule.forRoot(clock), ExternalAuthModule.forRoot({ clock }), WorkOrderModule.forRoot({ clock })],
  controllers: [HealthController],
  providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }],
})
class TestResponsibilityAppModule {}

type Harness = { app: NestFastifyApplication; prisma: PrismaService; migrator: PrismaService };
let harness: Harness;
let projectAId: string, roomAId: string, leasingStaffId: string, leasingToken: string, financeToken: string;

async function req(method: 'GET' | 'POST', url: string, opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await harness.app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  return { status: res.statusCode, body: res.json() as { success?: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } } };
}
const idem = (tag: string) => ({ 'Idempotency-Key': `测试-勿用-idem-${tag}-${randomUUID()}` });
const service = (): WorkOrderService => harness.app.get(WorkOrderService);
const createActor = () => ({ actorType: 'INTERNAL_STAFF' as const, actorId: leasingStaffId, roles: ['LEASING'] });
const createContext = () => ({ projectId: projectAId, actor: createActor(), body: { roomId: roomAId, description: '测试-勿用-租客报修水管漏水' }, idempotencyKey: `测试-勿用-create-${randomUUID()}`, requestId: '测试-勿用-请求' });
const changeContext = (workOrderId: string, body: Record<string, unknown>) => ({ projectId: projectAId, workOrderId, actor: createActor(), body, idempotencyKey: `测试-勿用-change-${randomUUID()}`, requestId: '测试-勿用-请求' });
const judgeContext = (workOrderId: string, body: Record<string, unknown>, overrides: Record<string, unknown> = {}) => ({ projectId: projectAId, workOrderId, actor: createActor(), body, idempotencyKey: `测试-勿用-judge-${randomUUID()}`, requestId: '测试-勿用-请求', ...overrides });
const auditsOf = (workOrderId: string) => harness.prisma.auditLog.findMany({ where: { resourceId: workOrderId }, orderBy: { seqNo: 'asc' } });
const judgeBody = (overrides: Record<string, unknown> = {}) => ({ responsibilityType: 'TENANT_LIABILITY', responsibilityReason: '测试-勿用-租客使用不当导致损坏', expectedVersion: 1, ...overrides });

async function inProgressOrder(): Promise<string> {
  const order = await service().createWorkOrder(createContext() as never);
  await service().acceptWorkOrder(changeContext(order.workOrderId, { expectedVersion: 0 }) as never);
  return order.workOrderId;
}

beforeAll(async () => {
  harness = {} as Harness;
  harness.migrator = new PrismaService({ datasources: { db: { url: MIGRATOR_BASE_URL } } });
  await harness.migrator.$connect();
  await harness.migrator.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${SCHEMA_NAME}"`);
  await harness.migrator.$executeRawUnsafe(`GRANT ALL ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: path.resolve(__dirname, '../..'), env: { ...process.env, DATABASE_URL: MIGRATOR_DB_URL }, stdio: 'pipe' });
  await harness.migrator.$executeRawUnsafe(`GRANT USAGE ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  await harness.migrator.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  process.env.DATABASE_URL = TEST_DB_URL;
  harness.app = await NestFactory.create<NestFastifyApplication>(TestResponsibilityAppModule, new FastifyAdapter({ logger: false, maxParamLength: 2048 }), { logger: false });
  await harness.app.init();
  harness.prisma = harness.app.get(PrismaService);
});

afterAll(async () => {
  if (harness.app) await harness.app.close();
  if (harness.migrator) {
    await harness.migrator.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA_NAME}" CASCADE`);
    await harness.migrator.$disconnect();
  }
});

async function createStaff(roles: string[]): Promise<{ token: string; staffId: string }> {
  const suffix = randomUUID().slice(0, 8);
  const staff = await harness.prisma.staffAccount.create({
    data: {
      username: `测试-勿用-resp-${suffix}`, passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-员工'), nameBlindIndex: `bi-${suffix}`,
      phoneCipher: encryptPii('13800138000'), phoneBlindIndex: `bp-${suffix}`,
      roleBindings: { create: roles.map((roleCode) => ({ roleCode: roleCode as never, createdBy: '测试-勿用-seed' })) },
      projectScopes: { create: [{ projectId: projectAId, createdBy: '测试-勿用-seed' }] },
    },
  });
  const login = await req('POST', '/api/v1/auth/login', { body: { username: staff.username, password: 'SgxTestPass!2026' } });
  expect(login.status).toBe(200);
  return { token: (login.body.data as { accessToken: string }).accessToken, staffId: staff.id };
}

beforeEach(async () => {
  clock.reset();
  await harness.migrator.$executeRawUnsafe(`TRUNCATE TABLE "${SCHEMA_NAME}"."audit_logs"`);
  await harness.prisma.workOrderAttachment.deleteMany();
  await harness.prisma.workOrder.deleteMany();
  await harness.prisma.staffAccount.deleteMany();
  await harness.prisma.project.deleteMany();
  projectAId = randomUUID();
  const project = await harness.prisma.project.create({ data: { id: projectAId, code: `测试-勿用-${randomUUID().slice(0, 8)}`, name: '测试-勿用-项目', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } });
  const building = await harness.prisma.building.create({ data: { projectId: project.id, code: `测试-勿用-B-${randomUUID().slice(0, 6)}`, name: '测试-勿用-楼栋', floorCount: 1, roomsPerFloor: 1 } });
  roomAId = (await harness.prisma.room.create({ data: { projectId: project.id, buildingId: building.id, roomNumber: `测试-勿用-${randomUUID().slice(0, 6)}`, floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' } })).id;
  const leasing = await createStaff(['LEASING']);
  leasingToken = leasing.token;
  leasingStaffId = leasing.staffId;
  financeToken = (await createStaff(['FINANCE'])).token;
});

describe('报修工单责任方判定与维修费（真 PG 集成，RQ-010 AC-4/AC-5）', () => {
  it('IN_PROGRESS 判定记录 who/when/reason/脱敏姓名与维修费，写 repair:judge_responsibility 审计且零账单行', async () => {
    const workOrderId = await inProgressOrder();
    const result = await service().judgeWorkOrder(judgeContext(workOrderId, judgeBody({ repairFeeAmount: '100.005' })) as never);
    expect(result).toMatchObject({ workOrderId, status: 'IN_PROGRESS', responsibilityType: 'TENANT_LIABILITY', responsibilityReason: '测试-勿用-租客使用不当导致损坏', repairFeeAmount: '100.01', version: 2 });
    const row = await harness.prisma.workOrder.findUniqueOrThrow({ where: { id: workOrderId } });
    expect(row.judgedByActorType).toBe('INTERNAL_STAFF');
    expect(row.judgedByActorId).toBe(leasingStaffId);
    expect(row.judgedByNameMasked).toBe(maskName('测试-勿用-员工'));
    expect(row.judgedAt?.toISOString()).toBe(clock.now().toISOString());
    expect(row.repairFeeAmount?.toFixed(2)).toBe('100.01');
    const audits = await auditsOf(workOrderId);
    expect(audits.map((audit) => audit.actionCode)).toEqual(['repair:create', 'repair:accept', 'repair:judge_responsibility']);
    expect(audits[2].afterSnapshot).toMatchObject({ responsibilityType: 'TENANT_LIABILITY', repairFeeAmount: '100.01' });
    expect(await harness.prisma.bill.count()).toBe(0);
    expect(await harness.prisma.billLine.count()).toBe(0);
  });

  it('租客责任与公司承担两条路径完工后 bills/bill_lines 均保持 0（维修费仅业务记录）', async () => {
    for (const [type, fee] of [['TENANT_LIABILITY', '88.5'], ['LANDLORD_LIABILITY', '0']] as const) {
      const workOrderId = await inProgressOrder();
      await service().judgeWorkOrder(judgeContext(workOrderId, judgeBody({ responsibilityType: type, repairFeeAmount: fee })) as never);
      await service().completeWorkOrder(changeContext(workOrderId, { expectedVersion: 2, completionNote: '测试-勿用-完工' }) as never);
      const row = await harness.prisma.workOrder.findUniqueOrThrow({ where: { id: workOrderId } });
      expect(row.status).toBe('COMPLETED');
      expect(row.repairFeeAmount?.toFixed(2)).toBe(type === 'TENANT_LIABILITY' ? '88.50' : '0.00');
      expect(await harness.prisma.bill.count()).toBe(0);
      expect(await harness.prisma.billLine.count()).toBe(0);
    }
  });

  it('判定幂等与改判约束：同键重放/同三元组快照不重复审计，不一致或终态改判 409', async () => {
    const workOrderId = await inProgressOrder();
    const body = judgeBody({ repairFeeAmount: '50' });
    const first = await service().judgeWorkOrder(judgeContext(workOrderId, body) as never);
    const replay = await service().judgeWorkOrder(judgeContext(workOrderId, body) as never);
    expect(replay).toEqual(first);
    expect((await auditsOf(workOrderId)).filter((audit) => audit.actionCode === 'repair:judge_responsibility')).toHaveLength(1);
    const sameTriple = await service().judgeWorkOrder(judgeContext(workOrderId, body) as never);
    expect(sameTriple).toEqual(first);
    await expect(service().judgeWorkOrder(judgeContext(workOrderId, judgeBody({ repairFeeAmount: '60', expectedVersion: 2 })) as never)).rejects.toMatchObject({ errorCode: 'CONFLICT' });
    await service().completeWorkOrder(changeContext(workOrderId, { expectedVersion: 2 }) as never);
    await expect(service().judgeWorkOrder(judgeContext(workOrderId, judgeBody({ expectedVersion: 3 })) as never)).rejects.toMatchObject({ errorCode: 'CONFLICT' });
  });

  it('PENDING 状态不可判定、stale expectedVersion 409 且零写入', async () => {
    const order = await service().createWorkOrder(createContext() as never);
    await expect(service().judgeWorkOrder(judgeContext(order.workOrderId, judgeBody({ expectedVersion: 0 })) as never)).rejects.toMatchObject({ errorCode: 'CONFLICT' });
    expect((await harness.prisma.workOrder.findUniqueOrThrow({ where: { id: order.workOrderId } })).responsibilityType).toBeNull();
    const workOrderId = await inProgressOrder();
    await expect(service().judgeWorkOrder(judgeContext(workOrderId, judgeBody({ expectedVersion: 7 })) as never)).rejects.toMatchObject({ errorCode: 'CONFLICT' });
    expect((await harness.prisma.workOrder.findUniqueOrThrow({ where: { id: workOrderId } })).version).toBe(1);
    expect((await auditsOf(workOrderId)).filter((audit) => audit.actionCode === 'repair:judge_responsibility')).toHaveLength(0);
  });

  it('维修费边界：负数/非数字 400 INVALID_AMOUNT，0 与小数按 Decimal(14,2) 收敛', async () => {
    for (const [input, expected] of [['-1', null], ['abc', null], ['0', '0.00'], ['88.5', '88.50']] as const) {
      const workOrderId = await inProgressOrder();
      if (expected === null) {
        await expect(service().judgeWorkOrder(judgeContext(workOrderId, judgeBody({ repairFeeAmount: input })) as never)).rejects.toMatchObject({ errorCode: 'INVALID_AMOUNT' });
        expect((await harness.prisma.workOrder.findUniqueOrThrow({ where: { id: workOrderId } })).responsibilityType).toBeNull();
      } else {
        const result = await service().judgeWorkOrder(judgeContext(workOrderId, judgeBody({ repairFeeAmount: input })) as never);
        expect(result.repairFeeAmount).toBe(expected);
      }
    }
  });

  it('HTTP 判定路由在矩阵 PENDING 下 fail-closed 403，未认证 401', async () => {
    const workOrderId = await inProgressOrder();
    const url = `/api/v1/projects/${projectAId}/repairs/${workOrderId}/responsibility`;
    for (const token of [leasingToken, financeToken]) {
      const res = await req('POST', url, { token, headers: idem('judge'), body: judgeBody() });
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe('AUTH_FORBIDDEN');
    }
    const anonymous = await req('POST', url, { headers: idem('judge'), body: judgeBody() });
    expect(anonymous.status).toBe(401);
    expect((await harness.prisma.workOrder.findUniqueOrThrow({ where: { id: workOrderId } })).responsibilityType).toBeNull();
  });
});
