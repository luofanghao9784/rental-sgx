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
import { ExternalAuthModule } from '../../src/external-auth/external-auth.module';
import { FilesModule } from '../../src/files/files.module';
import { InMemoryObjectStorage } from '../../src/files/object-storage.memory';
import { HealthController } from '../../src/health.controller';
import { WorkOrderModule } from '../../src/work-order/work-order.module';
import { WorkOrderService } from '../../src/work-order/work-order.service';

const BASE_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const MIGRATOR_BASE_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_DB_URL;
const SCHEMA_NAME = `sgx_test_repair_flow_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string) => { const u = new URL(rawUrl); u.searchParams.set('schema', SCHEMA_NAME); return u.toString(); };
const TEST_DB_URL = withSchema(BASE_DB_URL);
const MIGRATOR_DB_URL = withSchema(MIGRATOR_BASE_URL);
const clock = createFixedClock('2026-12-08');
const storage = new InMemoryObjectStorage();
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('测试-勿用-报修照片')]);

@Module({
  imports: [AuthModule.forRoot(clock), ExternalAuthModule.forRoot({ clock }), FilesModule.forRoot({ clock, storagePort: storage }), WorkOrderModule.forRoot({ clock })],
  controllers: [HealthController],
  providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }],
})
class TestWorkOrderAppModule {}

type Harness = { app: NestFastifyApplication; prisma: PrismaService; migrator: PrismaService };
let harness: Harness;
let projectAId: string, projectBId: string, roomAId: string, roomBId: string;
let leasingToken: string, leasingStaffId: string;

async function req(method: 'GET' | 'POST', url: string, opts: { token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await harness.app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  return { status: res.statusCode, body: res.json() as { success?: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } } };
}
const idem = (tag: string) => ({ 'Idempotency-Key': `测试-勿用-idem-${tag}-${randomUUID()}` });
const repairsUrl = (projectId: string) => `/api/v1/projects/${projectId}/repairs`;
const service = (): WorkOrderService => harness.app.get(WorkOrderService);
const createActor = () => ({ actorType: 'INTERNAL_STAFF' as const, actorId: leasingStaffId, roles: ['LEASING'] });
const createContext = (overrides: Record<string, unknown> = {}) => ({
  projectId: projectAId,
  actor: createActor(),
  body: { roomId: roomAId, description: '测试-勿用-租客报修水龙头漏水', ...overrides },
  idempotencyKey: `测试-勿用-create-${randomUUID()}`,
  requestId: '测试-勿用-请求',
});
const auditsOf = (workOrderId: string) =>
  harness.prisma.auditLog.findMany({ where: { resourceId: workOrderId }, orderBy: { seqNo: 'asc' } });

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
  harness.app = await NestFactory.create<NestFastifyApplication>(TestWorkOrderAppModule, new FastifyAdapter({ logger: false, maxParamLength: 2048 }), { logger: false });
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

async function createStaff(roles: string[], projectIds: string[]): Promise<{ token: string; staffId: string }> {
  const suffix = randomUUID().slice(0, 8);
  const staff = await harness.prisma.staffAccount.create({
    data: {
      username: `测试-勿用-repair-${suffix}`, passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii('测试-勿用-员工'), nameBlindIndex: `bi-${suffix}`,
      phoneCipher: encryptPii('13800138000'), phoneBlindIndex: `bp-${suffix}`,
      roleBindings: { create: roles.map((roleCode) => ({ roleCode: roleCode as never, createdBy: '测试-勿用-seed' })) },
      projectScopes: { create: projectIds.map((projectId) => ({ projectId, createdBy: '测试-勿用-seed' })) },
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
  await harness.prisma.fileAsset.deleteMany();
  await harness.prisma.externalSubjectAccount.deleteMany();
  await harness.prisma.staffAccount.deleteMany();
  await harness.prisma.project.deleteMany();
  projectAId = randomUUID();
  projectBId = randomUUID();
  for (const projectId of [projectAId, projectBId]) {
    const project = await harness.prisma.project.create({ data: { id: projectId, code: `测试-勿用-${randomUUID().slice(0, 8)}`, name: '测试-勿用-项目', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-01') } });
    const building = await harness.prisma.building.create({ data: { projectId: project.id, code: `测试-勿用-B-${randomUUID().slice(0, 6)}`, name: '测试-勿用-楼栋', floorCount: 1, roomsPerFloor: 1 } });
    const room = await harness.prisma.room.create({ data: { projectId: project.id, buildingId: building.id, roomNumber: `测试-勿用-${randomUUID().slice(0, 6)}`, floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' } });
    if (projectId === projectAId) roomAId = room.id; else roomBId = room.id;
  }
  const leasing = await createStaff(['LEASING'], [projectAId]);
  leasingToken = leasing.token;
  leasingStaffId = leasing.staffId;
});

describe('报修工单三态闭环与项目范围（真 PG 集成，RQ-010 AC-1~4）', () => {
  it('内部代录建单：PENDING_ACCEPTANCE/version0/repair:create 审计；同键重放同单不重复审计，异载荷 409', async () => {
    const ctx = createContext();
    const first = await service().createWorkOrder(ctx as never);
    expect(first).toMatchObject({ status: 'PENDING_ACCEPTANCE', source: 'INTERNAL_STAFF', projectId: projectAId, roomId: roomAId, version: 0 });
    expect(first.submittedAt).toBe(clock.now().toISOString());
    expect((await auditsOf(first.workOrderId)).map((audit) => audit.actionCode)).toEqual(['repair:create']);
    const replay = await service().createWorkOrder(ctx as never);
    expect(replay.workOrderId).toBe(first.workOrderId);
    expect(await harness.prisma.workOrder.count()).toBe(1);
    expect(await auditsOf(first.workOrderId)).toHaveLength(1);
    await expect(service().createWorkOrder(createContext({ description: '测试-勿用-另一内容' }) as never)).resolves.toBeDefined();
    const conflict = service().createWorkOrder({ ...ctx, body: { ...ctx.body, description: '测试-勿用-篡改内容' } } as never);
    await expect(conflict).rejects.toMatchObject({ errorCode: 'CONFLICT' });
    expect(await harness.prisma.workOrder.count()).toBe(2);
  });

  it('受理→责任判定→完工闭环：时间/版本/审计齐全，未判责任方不可完工', async () => {
    const created = await service().createWorkOrder(createContext() as never);
    const accepted = await req('POST', `${repairsUrl(projectAId)}/${created.workOrderId}/accept`, { token: leasingToken, headers: idem('accept'), body: { expectedVersion: 0 } });
    expect(accepted.status).toBe(200);
    expect(accepted.body.data).toMatchObject({ status: 'IN_PROGRESS', version: 1, acceptedAt: clock.now().toISOString() });
    const blocked = await req('POST', `${repairsUrl(projectAId)}/${created.workOrderId}/complete`, { token: leasingToken, headers: idem('complete-early'), body: { expectedVersion: 1 } });
    expect(blocked.status).toBe(400);
    expect(blocked.body.error?.code).toBe('RESPONSIBILITY_REQUIRED');
    const judged = await service().judgeWorkOrder({ projectId: projectAId, workOrderId: created.workOrderId, actor: createActor() as never, body: { responsibilityType: 'TENANT_LIABILITY', responsibilityReason: '测试-勿用-租客使用不当', repairFeeAmount: '100.005', expectedVersion: 1 }, idempotencyKey: '测试-勿用-judge-1', requestId: '测试-勿用-请求' } as never);
    expect(judged).toMatchObject({ responsibilityType: 'TENANT_LIABILITY', repairFeeAmount: '100.01', version: 2 });
    const completed = await req('POST', `${repairsUrl(projectAId)}/${created.workOrderId}/complete`, { token: leasingToken, headers: idem('complete'), body: { expectedVersion: 2, completionNote: '测试-勿用-已更换水龙头' } });
    expect(completed.status).toBe(200);
    expect(completed.body.data).toMatchObject({ status: 'COMPLETED', version: 3, completedAt: clock.now().toISOString() });
    expect((await auditsOf(created.workOrderId)).map((audit) => audit.actionCode)).toEqual(['repair:create', 'repair:accept', 'repair:judge_responsibility', 'repair:complete']);
    expect(await harness.prisma.bill.count()).toBe(0);
    expect(await harness.prisma.billLine.count()).toBe(0);
  });

  it('非法状态流转与版本冲突一律 409 且零写入', async () => {
    const created = await service().createWorkOrder(createContext() as never);
    const acceptEarly = await req('POST', `${repairsUrl(projectAId)}/${created.workOrderId}/accept`, { token: leasingToken, headers: idem('accept'), body: { expectedVersion: 1 } });
    expect(acceptEarly.status).toBe(409);
    expect(acceptEarly.body.error?.code).toBe('CONFLICT');
    const completePending = await req('POST', `${repairsUrl(projectAId)}/${created.workOrderId}/complete`, { token: leasingToken, headers: idem('complete'), body: { expectedVersion: 0 } });
    expect(completePending.status).toBe(409);
    await expect(service().judgeWorkOrder({ projectId: projectAId, workOrderId: created.workOrderId, actor: createActor() as never, body: { responsibilityType: 'LANDLORD_LIABILITY', responsibilityReason: '测试-勿用-公司责任', expectedVersion: 0 }, idempotencyKey: '测试-勿用-judge-x', requestId: '测试-勿用-请求' } as never)).rejects.toMatchObject({ errorCode: 'CONFLICT' });
    expect((await harness.prisma.workOrder.findUniqueOrThrow({ where: { id: created.workOrderId } })).version).toBe(0);
    expect(await auditsOf(created.workOrderId)).toHaveLength(1);
  });

  it('并发受理同一工单：advisory lock + CAS 一成功一 409，版本只加一次', async () => {
    const created = await service().createWorkOrder(createContext() as never);
    const [left, right] = await Promise.all([
      req('POST', `${repairsUrl(projectAId)}/${created.workOrderId}/accept`, { token: leasingToken, headers: idem('accept-a'), body: { expectedVersion: 0 } }),
      req('POST', `${repairsUrl(projectAId)}/${created.workOrderId}/accept`, { token: leasingToken, headers: idem('accept-b'), body: { expectedVersion: 0 } }),
    ]);
    expect([left.status, right.status].sort()).toEqual([200, 409]);
    const row = await harness.prisma.workOrder.findUniqueOrThrow({ where: { id: created.workOrderId } });
    expect(row.version).toBe(1);
    expect(row.status).toBe('IN_PROGRESS');
  });

  it('共享写接口幂等键缺失/过短 400，且零写入（D1 下 create 路由先被 RBAC fail-closed）', async () => {
    const created = await service().createWorkOrder(createContext() as never);
    const missingKey = await req('POST', `${repairsUrl(projectAId)}/${created.workOrderId}/accept`, { token: leasingToken, body: { expectedVersion: 0 } });
    expect(missingKey.status).toBe(400);
    expect(missingKey.body.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const shortKey = await req('POST', `${repairsUrl(projectAId)}/${created.workOrderId}/accept`, { token: leasingToken, headers: { 'Idempotency-Key': '测试-勿用-短' }, body: { expectedVersion: 0 } });
    expect(shortKey.status).toBe(400);
    expect(shortKey.body.error?.code).toBe('IDEMPOTENCY_KEY_TOO_SHORT');
    expect((await harness.prisma.workOrder.findUniqueOrThrow({ where: { id: created.workOrderId } })).version).toBe(0);
  });

  it('共享路由 D1 fail-closed：repair:read/create_internal PENDING 时 HTTP 403；未认证 401；跨项目作用域 403 且 404 无侧信道', async () => {
    const created = await service().createWorkOrder(createContext() as never);
    const list = await req('GET', repairsUrl(projectAId), { token: leasingToken });
    expect(list.status).toBe(403);
    expect(list.body.error?.code).toBe('AUTH_FORBIDDEN');
    const createHttp = await req('POST', repairsUrl(projectAId), { token: leasingToken, headers: idem('http-create'), body: { roomId: roomAId, description: '测试-勿用-报修' } });
    expect(createHttp.status).toBe(403);
    const unauth = await req('GET', repairsUrl(projectAId));
    expect(unauth.status).toBe(401);
    expect(unauth.body.error?.code).toBe('AUTH_UNAUTHORIZED');
    const crossScope = await req('POST', `${repairsUrl(projectBId)}/${created.workOrderId}/accept`, { token: leasingToken, headers: idem('cross'), body: { expectedVersion: 0 } });
    expect(crossScope.status).toBe(403);
    expect(crossScope.body.error?.code).toBe('AUTH_FORBIDDEN');
    const missingScoped = await req('POST', `${repairsUrl(projectBId)}/${randomUUID()}/accept`, { token: leasingToken, headers: idem('cross-missing'), body: { expectedVersion: 0 } });
    expect(missingScoped.status).toBe(403);
    expect(missingScoped.body.error?.code).toBe(crossScope.body.error?.code);
    const missingAuthorized = await req('POST', `${repairsUrl(projectAId)}/${randomUUID()}/accept`, { token: leasingToken, headers: idem('missing'), body: { expectedVersion: 0 } });
    expect(missingAuthorized.status).toBe(404);
    expect(missingAuthorized.body.error?.code).toBe('WORK_ORDER_NOT_FOUND');
    const foreignOrder = await service().createWorkOrder({ ...createContext(), projectId: projectBId, body: { roomId: roomBId, description: '测试-勿用-B项目报修' } } as never);
    const foreignAccept = await req('POST', `${repairsUrl(projectAId)}/${foreignOrder.workOrderId}/accept`, { token: leasingToken, headers: idem('foreign'), body: { expectedVersion: 0 } });
    expect(foreignAccept.status).toBe(404);
    expect(foreignAccept.body.error?.code).toBe('WORK_ORDER_NOT_FOUND');
  });

  it('审计写入失败时建单事务整体回滚并返回 500 AUDIT_WRITE_FAILED', async () => {
    await harness.migrator.$executeRawUnsafe(`ALTER TABLE "${SCHEMA_NAME}"."audit_logs" RENAME TO "audit_logs_off"`);
    try {
      await expect(service().createWorkOrder(createContext() as never)).rejects.toMatchObject({ errorCode: 'AUDIT_WRITE_FAILED' });
      expect(await harness.prisma.workOrder.count()).toBe(0);
    } finally {
      await harness.migrator.$executeRawUnsafe(`ALTER TABLE "${SCHEMA_NAME}"."audit_logs_off" RENAME TO "audit_logs"`);
    }
  });

  it('附件经 P-02 绑定：CLEAN 照片建单成功并落附件行，PENDING 403，跨单据重复绑定 409', async () => {
    const upload = (tag: string) => req('POST', `/api/v1/projects/${projectAId}/files`, { token: leasingToken, headers: idem(tag), body: { fileName: '测试-勿用-报修照片.jpg', mimeType: 'image/jpeg', bizType: 'REPAIR_PHOTO', roomId: roomAId, contentBase64: JPEG.toString('base64') } });
    const clean = await upload('file-clean');
    expect(clean.status).toBe(201);
    const cleanFileId = (clean.body.data as { fileId: string }).fileId;
    const scan = await req('POST', `/api/v1/files/${cleanFileId}/scan-result`, { token: leasingToken, headers: idem('scan'), body: { status: 'CLEAN', engine: '测试-勿用-引擎' } });
    expect(scan.status).toBe(200);
    const attached = await service().createWorkOrder(createContext({ reportFileIds: [cleanFileId] }) as never);
    const attachments = await harness.prisma.workOrderAttachment.findMany({ where: { workOrderId: attached.workOrderId } });
    expect(attachments).toHaveLength(1);
    expect(attachments[0]).toMatchObject({ fileId: cleanFileId, stage: 'REPORT', projectId: projectAId });
    expect((await harness.prisma.fileAsset.findUniqueOrThrow({ where: { id: cleanFileId } })).bizRefId).toBe(attached.workOrderId);

    const pending = await upload('file-pending');
    const pendingFileId = (pending.body.data as { fileId: string }).fileId;
    await expect(service().createWorkOrder(createContext({ reportFileIds: [pendingFileId] }) as never)).rejects.toMatchObject({ errorCode: 'FILE_SCAN_PENDING' });
    expect(await harness.prisma.workOrder.count()).toBe(1);

    const stolen = service().createWorkOrder(createContext({ reportFileIds: [cleanFileId] }) as never);
    await expect(stolen).rejects.toMatchObject({ errorCode: 'CONFLICT' });
    expect(await harness.prisma.workOrderAttachment.count()).toBe(1);
  });
});
