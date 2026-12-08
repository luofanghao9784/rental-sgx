import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { isMaskedPlaceholder } from '@sgx/domain-rules/masked-placeholder';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuthModule } from '../../src/auth/auth.module';
import { encryptPii, hashPassword } from '../../src/auth/auth-crypto';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { NotificationModule } from '../../src/notification/notification.module';
import { NotificationSchedulerService } from '../../src/notification/notification.service';
import type { NotificationChannelPort, NotificationScanSnapshot, NotificationScannerPort, SmartMeterGatewayPort } from '../../src/notification/notification.rules';

const BASE_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_DB_URL;
const SCHEMA = `sgx_test_notif_${randomUUID().slice(0, 8)}`;
const withSchema = (u: string) => { const p = new URL(u); p.searchParams.set('schema', SCHEMA); return p.toString(); };
const clock = createFixedClock('2026-12-08');

const emptySnapshot = (): NotificationScanSnapshot => ({ rentBills: [], meters: [], contracts: [], checkouts: [], deposits: [] });
let currentSnapshot: NotificationScanSnapshot = emptySnapshot();
let channelBehavior: (id: string) => { accepted: boolean; errorCode?: string } = () => ({ accepted: true });
const sentLog: string[] = [];
const meterActions: Array<{ op: 'CUT_OFF' | 'RESTORE'; meterId: string }> = [];

const mockScanner: NotificationScannerPort = { loadSnapshot: async () => currentSnapshot };
const mockChannel: NotificationChannelPort = {
  channel: 'IN_APP_TODO',
  send: async (input) => {
    sentLog.push(`${input.templateKey}:${input.dispatchId}`);
    const res = channelBehavior(input.dispatchId);
    return res.accepted ? { accepted: true, providerMsgId: `msg-${input.dispatchId.slice(0, 8)}` } : { accepted: false, errorCode: res.errorCode ?? 'CHANNEL_ERR' };
  },
};
const mockMeter: SmartMeterGatewayPort = {
  readBalance: async (meterId) => ({ meterId, balanceYuan: '0.00', powerState: 'OFF', readAtUtc: clock.now().toISOString() }),
  cutOffPower: async (i) => { meterActions.push({ op: 'CUT_OFF', meterId: i.meterId }); return { powerState: 'OFF' }; },
  restorePower: async (i) => { meterActions.push({ op: 'RESTORE', meterId: i.meterId }); return { powerState: 'ON' }; },
};

@Module({
  imports: [AuthModule.forRoot(clock), NotificationModule.forRoot({ clock, channelPort: mockChannel, meterGateway: mockMeter, scannerPort: mockScanner })],
  providers: [PrismaService, { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor }, { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter }],
})
class TestNotifModule {}

let app: NestFastifyApplication, prisma: PrismaService, migrator: PrismaService, scheduler: NotificationSchedulerService;
let projectId: string, otherProjectId: string, roomId: string, adminToken: string, leasingToken: string;

async function req(method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, opts?: { token?: string; body?: unknown; headers?: Record<string, string> }) {
  const headers: Record<string, string> = { ...(opts?.headers ?? {}) };
  if (opts?.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts?.body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.getHttpAdapter().getInstance().inject({ method, url, headers, payload: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined });
  return { status: res.statusCode, body: res.json() };
}

async function seedStaff(role: 'REGIONAL_MANAGER' | 'LEASING', pId: string, mode: 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS') {
  const s = randomUUID().slice(0, 8);
  const username = `测试-勿用-${role}-${s}`;
  await prisma.staffAccount.create({
    data: {
      username, passwordHash: hashPassword('SgxTestPass!2026'),
      nameCipher: encryptPii(`测试-勿用-${role}`), nameBlindIndex: `bn-${s}`,
      phoneCipher: encryptPii('13800138000'), phoneBlindIndex: `bp-${s}`,
      dataScopeMode: mode,
      roleBindings: { create: { roleCode: role, createdBy: '测试-勿用-seed' } },
      projectScopes: mode === 'ASSIGNED_PROJECTS' ? { create: { projectId: pId, createdBy: '测试-勿用-seed' } } : undefined,
    },
  });
  const login = await req('POST', '/api/v1/auth/login', { body: { username, password: 'SgxTestPass!2026' } });
  return login.body.data.accessToken as string;
}

beforeAll(async () => {
  migrator = new PrismaService({ datasources: { db: { url: BASE_MIGRATOR_URL } } });
  await migrator.$connect();
  await migrator.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${SCHEMA}"`);
  await migrator.$executeRawUnsafe(`GRANT ALL ON SCHEMA "${SCHEMA}" TO PUBLIC`);
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: path.resolve(__dirname, '../..'), env: { ...process.env, DATABASE_URL: withSchema(BASE_MIGRATOR_URL) }, stdio: 'pipe' });
  await migrator.$executeRawUnsafe(`GRANT USAGE ON SCHEMA "${SCHEMA}" TO PUBLIC`);
  await migrator.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${SCHEMA}" TO PUBLIC`);
  process.env.DATABASE_URL = withSchema(BASE_DB_URL);
  app = await NestFactory.create<NestFastifyApplication>(TestNotifModule, new FastifyAdapter({ logger: false }), { logger: false });
  await app.init();
  prisma = app.get(PrismaService);
  scheduler = app.get(NotificationSchedulerService);
});

afterAll(async () => {
  if (app) await app.close();
  if (migrator) { await migrator.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`); await migrator.$disconnect(); }
});

beforeEach(async () => {
  clock.reset();
  sentLog.length = 0;
  meterActions.length = 0;
  channelBehavior = () => ({ accepted: true });
  currentSnapshot = emptySnapshot();
  await prisma.notificationAlert.deleteMany();
  await prisma.notificationDispatch.deleteMany();
  await prisma.notificationRuleConfig.deleteMany();
  await prisma.meterAlertEpisode.deleteMany();
  await prisma.staffAccount.deleteMany({ where: { username: { startsWith: '测试-勿用-' } } });
  projectId = randomUUID();
  otherProjectId = randomUUID();
  roomId = randomUUID();
  adminToken = await seedStaff('REGIONAL_MANAGER', projectId, 'ALL_PROJECTS');
  leasingToken = await seedStaff('LEASING', projectId, 'ASSIGNED_PROJECTS');
});

describe('P-04 统一通知调度（真 PG 集成）', () => {
  it('9 类提醒可触发', async () => {
    const meterLow = randomUUID(), meter20 = randomUUID(), meterZero = randomUUID();
    currentSnapshot = {
      rentBills: [
        { id: 'bill-pre', projectId, roomId, dueDate: '2026-12-11', unpaidAmount: '3600.00', status: 'UNPAID', contractTerminated: false, tenantId: 't-1', tenantName: '测试-勿用-张三', leasingStaffId: 'l-1', leasingStaffName: '测试-勿用-李四' },
        { id: 'bill-od', projectId, roomId, dueDate: '2026-12-03', unpaidAmount: '3600.00', status: 'UNPAID', contractTerminated: false, tenantId: 't-2', tenantName: '测试-勿用-王五', leasingStaffId: 'l-1', leasingStaffName: '测试-勿用-李四' },
      ],
      meters: [
        { meterId: meterLow, projectId, roomId, balanceYuan: '19.99', tenantId: 't-1', tenantName: '测试-勿用-张三', checkoutClosed: false },
        { meterId: meter20, projectId, roomId, balanceYuan: '20.00', tenantId: 't-2', tenantName: '测试-勿用-王五', checkoutClosed: false },
        { meterId: meterZero, projectId, roomId, balanceYuan: '0.00', tenantId: 't-3', tenantName: '测试-勿用-赵六', checkoutClosed: false },
      ],
      contracts: [
        { id: 'ctr-exp', projectId, roomId, signedDate: '2026-12-01', endDate: '2026-12-09', status: 'ACTIVE', renewed: false, checkoutInitiated: false, filingStatus: 'PENDING', leasingStaffId: 'l-1', leasingStaffName: '测试-勿用-李四' },
      ],
      checkouts: [
        { id: 'chk-1', projectId, roomId, contractEndDate: '2026-12-20', applyDate: '2026-12-08', inspectedDate: '2026-12-02', isRoomSwap: false, refundStatus: 'PENDING', status: 'OPEN', leasingStaffId: 'l-1', leasingStaffName: '测试-勿用-李四', financeStaffId: 'f-1', financeStaffName: '测试-勿用-财务' },
      ],
      deposits: [
        { id: 'dep-1', projectId, roomId, deductedDate: '2026-12-05', currentAmount: '600.00', agreedAmount: '1000.00', contractTerminated: false, tenantId: 't-1', tenantName: '测试-勿用-张三' },
      ],
    };

    const scan = await req('POST', '/api/v1/notifications/scan', { token: adminToken, headers: { 'idempotency-key': 'scan-all-9-types-0001' }, body: { projectId } });
    expect(scan.status).toBe(200);
    expect(scan.body.data.triggeredCount).toBe(9);
    expect(meterActions).toEqual([{ op: 'CUT_OFF', meterId: meterZero }]);

    const list = await req('GET', `/api/v1/notifications/dispatches?projectId=${projectId}&page=1&pageSize=20`, { token: adminToken });
    expect(list.status).toBe(200);
    const items = list.body.data as Array<Record<string, unknown>>;
    expect(items).toHaveLength(9);
    const types = new Set(items.map((i) => i.type));
    expect(types.size).toBe(9);
    for (const item of items) {
      expect(item.delivered).toBe(true);
      expect(item.retryCount).toBe(0);
      expect(typeof item.channel).toBe('string');
      expect(typeof item.scheduledAt).toBe('string');
      expect(typeof item.targetId).toBe('string');
      expect(isMaskedPlaceholder(String(item.recipientNameMasked))).toBe(true);
    }
    expect(items.some((i) => i.targetId === meter20)).toBe(false);

    // 电费 < 20.00 最多提醒 3 次，充值后复电
    for (const d of ['2026-12-09', '2026-12-10', '2026-12-11']) {
      clock.freeze(d);
      await scheduler.scanProject(projectId, { types: ['METER_LOW_BALANCE'] });
    }
    const lowCount = await prisma.notificationDispatch.count({ where: { targetId: meterLow, type: 'METER_LOW_BALANCE' } });
    expect(lowCount).toBe(3);

    currentSnapshot.meters = [{ meterId: meterZero, projectId, roomId, balanceYuan: '50.00', tenantId: 't-3', tenantName: '测试-勿用-赵六', checkoutClosed: false }];
    await scheduler.scanProject(projectId, { types: ['METER_DEPLETED_POWER_OFF'] });
    expect(meterActions).toContainEqual({ op: 'RESTORE', meterId: meterZero });
  });

  it('同窗口幂等', async () => {
    currentSnapshot.contracts = [{ id: 'ctr-idem', projectId, roomId, signedDate: '2026-12-01', endDate: '2026-12-09', status: 'ACTIVE', renewed: false, checkoutInitiated: false, filingStatus: 'REGISTERED', leasingStaffId: 'l-1', leasingStaffName: '测试-勿用-李四' }];
    clock.freeze('2026-12-07T15:59:59Z'); // Shanghai 2026-12-07
    const r1 = await scheduler.scanProject(projectId);
    const r2 = await scheduler.scanProject(projectId);
    expect(r1.triggeredCount).toBe(1);
    expect(r2.triggeredCount).toBe(0);
    expect(r2.skippedIdempotentCount).toBe(1);

    clock.freeze('2026-12-07T16:00:00Z'); // Shanghai 2026-12-08 跨零点
    const r3 = await scheduler.scanProject(projectId);
    expect(r3.triggeredCount).toBe(1);
    expect(sentLog).toHaveLength(2);
  });

  it('失败重试且告警', async () => {
    await prisma.notificationRuleConfig.create({
      data: { projectId, type: 'RENT_PRE_DUE', enabled: true, channel: 'IN_APP_TODO', params: { maxRetries: 3, retryDelaySeconds: 0 }, updatedBy: '测试-勿用-seed' },
    });
    currentSnapshot.rentBills = [{ id: 'bill-fail', projectId, roomId, dueDate: '2026-12-11', unpaidAmount: '1200.00', status: 'UNPAID', contractTerminated: false, tenantId: 't-1', tenantName: '测试-勿用-张三', leasingStaffId: 'l-1', leasingStaffName: '测试-勿用-李四' }];
    channelBehavior = () => ({ accepted: false, errorCode: 'SMS_TIMEOUT' });

    await scheduler.scanProject(projectId);
    let d = await prisma.notificationDispatch.findFirstOrThrow({ where: { targetId: 'bill-fail' } });
    expect(d.status).toBe('FAILED_RETRYING');
    expect(d.retryCount).toBe(1);

    await scheduler.processRetries(projectId);
    await scheduler.processRetries(projectId);
    d = await prisma.notificationDispatch.findFirstOrThrow({ where: { targetId: 'bill-fail' } });
    expect(d.status).toBe('DEAD_LETTER');
    expect(d.retryCount).toBe(3);

    const alerts = await req('GET', `/api/v1/notifications/alerts?projectId=${projectId}`, { token: adminToken });
    expect(alerts.status).toBe(200);
    expect(alerts.body.data).toHaveLength(1);
    expect(alerts.body.data[0].status).toBe('OPEN');

    const ack = await req('PATCH', `/api/v1/notifications/alerts/${alerts.body.data[0].id}/ack`, { token: adminToken, headers: { 'idempotency-key': 'ack-alert-key-0001' }, body: { expectedVersion: 0 } });
    expect(ack.status).toBe(200);
    expect(ack.body.data.status).toBe('ACKNOWLEDGED');
  });

  it('状态恢复后停止', async () => {
    currentSnapshot.contracts = [{ id: 'ctr-rec', projectId, roomId, signedDate: '2026-12-01', endDate: '2027-06-01', status: 'ACTIVE', renewed: false, checkoutInitiated: false, filingStatus: 'PENDING', leasingStaffId: 'l-1', leasingStaffName: '测试-勿用-李四' }];
    channelBehavior = () => ({ accepted: false, errorCode: 'TIMEOUT' });
    await scheduler.scanProject(projectId);
    let d = await prisma.notificationDispatch.findFirstOrThrow({ where: { targetId: 'ctr-rec' } });
    expect(d.status).toBe('FAILED_RETRYING');

    // 住建备案状态恢复为已录入
    currentSnapshot.contracts[0].filingStatus = 'REGISTERED';
    const res = await scheduler.scanProject(projectId);
    expect(res.stoppedCount).toBe(1);
    d = await prisma.notificationDispatch.findFirstOrThrow({ where: { targetId: 'ctr-rec' } });
    expect(d.status).toBe('CANCELLED');
  });

  it('权限隔离与脱敏守卫', async () => {
    expect((await req('POST', '/api/v1/notifications/scan', { body: { projectId } })).body.error.code).toBe('AUTH_UNAUTHORIZED');
    expect((await req('POST', '/api/v1/notifications/scan', { token: leasingToken, headers: { 'idempotency-key': 'leasing-forbidden-001' }, body: { projectId } })).body.error.code).toBe('AUTH_FORBIDDEN');
    expect((await req('POST', '/api/v1/notifications/scan', { token: adminToken, body: { projectId } })).body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await req('GET', `/api/v1/notifications/alerts?projectId=${otherProjectId}`, { token: leasingToken })).body.error.code).toBe('AUTH_FORBIDDEN');
    expect((await req('PATCH', `/api/v1/notifications/alerts/${randomUUID()}/ack`, { token: leasingToken, headers: { 'idempotency-key': 'ack-cross-project-001' }, body: { expectedVersion: 0 } })).body.error.code).toBe('AUTH_FORBIDDEN');
    const { assertNoSensitivePayload } = await import('../../src/notification/notification.rules');
    expect(() => assertNoSensitivePayload({ phone: '13800138000' })).toThrow('通知摘要禁止包含明文手机号、证件号或密钥');
    expect(() => assertNoSensitivePayload({ auth: 'Bearer secret_tok' })).toThrow('通知摘要禁止包含明文手机号、证件号或密钥');
  });
});
