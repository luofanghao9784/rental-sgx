import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Module } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { maskName } from '@sgx/domain-rules/masking';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuthModule } from '../../src/auth/auth.module';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { GlobalHttpExceptionFilter, ResponseEnvelopeInterceptor } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import type { UnifiedActorContext } from '../../src/external-auth/external-auth.constants';
import type { NotificationChannelPort } from '../../src/notification/notification.rules';
import { MeterReadingService } from '../../src/smart-meter/meter-reading.service';
import { MeterRechargeService } from '../../src/smart-meter/meter-recharge.service';
import { MeterTariffService } from '../../src/smart-meter/meter-tariff.service';
import type { MeterRecipient, MeterRecipientResolverPort } from '../../src/smart-meter/meter-recipient.port';
import { SmartMeterModule } from '../../src/smart-meter/smart-meter.module';

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = `sgx_test_smeter_loop_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const u = new URL(rawUrl);
  u.searchParams.set('schema', schema);
  return u.toString();
};
const TEST_DB_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
const MIGRATOR_DB_URL = withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME);
const clock = createFixedClock('2026-12-08');
const SEED_PREFIX = '测试-勿用';

const tenantProfileId = `${SEED_PREFIX}-tenant-${randomUUID().slice(0, 8)}`;
const recipient: MeterRecipient = { tenantProfileId, tenantName: `${SEED_PREFIX}-租客` };
const recipientResolver: MeterRecipientResolverPort = {
  async resolveRecipient(): Promise<MeterRecipient> {
    return recipient;
  },
};
const sent: Array<{ templateKey: string; summary: Record<string, string> }> = [];
const notificationChannel: NotificationChannelPort = {
  channel: 'IN_APP_TODO',
  async send(input) {
    sent.push({ templateKey: input.templateKey, summary: input.summary });
    return input.templateKey === 'METER_DEPLETED_POWER_OFF'
      ? { accepted: false, errorCode: 'CHANNEL_DOWN' }
      : { accepted: true };
  },
};

@Module({
  imports: [AuthModule.forRoot(clock), SmartMeterModule.forRoot({ clock, recipientResolver, notificationChannel })],
  providers: [
    PrismaService,
    { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
    { provide: APP_FILTER, useClass: GlobalHttpExceptionFilter },
  ],
})
class TestClosedLoopModule {}

let app: NestFastifyApplication;
let prisma: PrismaService;
let migratorPrisma: PrismaService;

interface ProjectTree { projectId: string; buildingId: string; roomId: string }

async function createProjectTree(suffix = randomUUID().slice(0, 8)): Promise<ProjectTree> {
  const project = await prisma.project.create({
    data: {
      code: `${SEED_PREFIX}-PRJ-${suffix}`,
      name: `${SEED_PREFIX}-项目-${suffix}`,
      contractedAreaSqm: '1000.00',
      handoverDate: new Date('2026-12-01'),
    },
  });
  const building = await prisma.building.create({
    data: { projectId: project.id, code: `${SEED_PREFIX}-B-${suffix}`, name: `${SEED_PREFIX}-楼栋-${suffix}`, floorCount: 1, roomsPerFloor: 1 },
  });
  const room = await prisma.room.create({
    data: { projectId: project.id, buildingId: building.id, roomNumber: '101', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '25.00' },
  });
  return { projectId: project.id, buildingId: building.id, roomId: room.id };
}

async function createMeter(tree: ProjectTree): Promise<{ id: string }> {
  return prisma.smartMeter.create({
    data: {
      projectId: tree.projectId,
      buildingId: tree.buildingId,
      roomId: tree.roomId,
      meterNo: `${SEED_PREFIX}-MTR-${randomUUID().slice(0, 8)}`,
      vendorCode: 'SIMULATED',
      gatewayMode: 'SIMULATED_STUB',
      balanceYuan: '0.00',
      lastReadingKwh: '0.0000',
    },
  });
}

function internalActor(staffId: string, projectId: string): InternalActorContext {
  return {
    actorType: 'INTERNAL_STAFF',
    staffId,
    sessionId: `${SEED_PREFIX}-session-${staffId}`,
    roles: ['FINANCE'],
    projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [projectId] },
    permissions: [],
  };
}

function unifiedActor(staffId: string, projectId: string): UnifiedActorContext {
  return { ...internalActor(staffId, projectId), actorId: staffId };
}

beforeAll(async () => {
  migratorPrisma = new PrismaService({ datasources: { db: { url: BASE_MIGRATOR_DB_URL } } });
  await migratorPrisma.$connect();
  await migratorPrisma.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${SCHEMA_NAME}"`);
  await migratorPrisma.$executeRawUnsafe(`GRANT ALL ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: path.resolve(__dirname, '../..'),
    env: { ...process.env, DATABASE_URL: MIGRATOR_DB_URL },
    stdio: 'pipe',
  });
  await migratorPrisma.$executeRawUnsafe(`GRANT USAGE ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  await migratorPrisma.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  await migratorPrisma.$executeRawUnsafe(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  process.env.DATABASE_URL = TEST_DB_URL;
  app = await NestFactory.create<NestFastifyApplication>(TestClosedLoopModule, new FastifyAdapter({ logger: false }), { logger: false });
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

beforeEach(() => {
  clock.reset();
  sent.length = 0;
});

describe('智能电表闭环（RQ-009 §4.2/§4.3/§7，真 PG 集成）', () => {
  it('电价配置→充值→读数扣费→三次提醒→归零断电→充值复电闭环', async () => {
    const tree = await createProjectTree();
    const meter = await createMeter(tree);
    const finance = internalActor(randomUUID(), tree.projectId);
    const tariffService = app.get(MeterTariffService);
    const rechargeService = app.get(MeterRechargeService);
    const readingService = app.get(MeterReadingService);

    const rule = await tariffService.updateTariff(
      tree.projectId,
      { scopeType: 'PROJECT', scopeId: tree.projectId, utilityBasePrice: '0.5000', markupPerKwh: '0.1000', lowBalanceThreshold: '20.00', expectedVersion: 0 },
      'idem-closed-tariff-0001',
      finance,
      'req-closed-loop',
    );
    expect(rule.version).toBe(0);
    expect(rule.effectiveTariff.effectiveUnitPrice).toBe('0.6000');
    expect(rule.effectiveTariff.pendingCollectionFields).toEqual([]);

    const rechargeOne = await rechargeService.recharge(
      meter.id,
      { amount: '100.00', channel: 'WECHAT', expectedVersion: 0 },
      'idem-closed-recharge-0001',
      unifiedActor(finance.staffId, tree.projectId),
      'req-closed-loop',
    );
    expect(rechargeOne.balanceBefore).toBe('0.00');
    expect(rechargeOne.balanceAfter).toBe('100.00');
    expect(rechargeOne.powerRestored).toBe(false);
    expect(rechargeOne.powerState).toBe('ON');
    expect(rechargeOne.version).toBe(1);

    const dayOne = await readingService.simulateReading(
      meter.id,
      { currReadingKwh: '150.0000', expectedVersion: 1 },
      'idem-closed-read-0001',
      finance,
      'req-closed-loop',
    );
    const { readingId: firstReadingId, ...dayOneView } = dayOne;
    expect(firstReadingId).toMatch(/^[0-9a-f-]{36}$/);
    expect(dayOneView).toEqual({
      deltaKwh: '150.0000',
      deductedAmount: '90.00',
      balanceAfter: '10.00',
      triggeredLowBalance: true,
      triggeredPowerOff: false,
      powerState: 'ON',
      version: 2,
    });
    expect(sent).toEqual([{ templateKey: 'METER_LOW_BALANCE', summary: { balanceYuan: '10.00' } }]);
    const episodeAfterFirst = await prisma.meterAlertEpisode.findFirstOrThrow({ where: { meterId: meter.id, status: 'ACTIVE' } });
    expect(episodeAfterFirst.lowBalanceSentCount).toBe(1);
    expect(episodeAfterFirst.lastTriggeredAt?.toISOString()).toBe(clock.now().toISOString());
    const dispatchAfterFirst = await prisma.notificationDispatch.findFirstOrThrow({ where: { targetId: meter.id, type: 'METER_LOW_BALANCE' } });
    expect(dispatchAfterFirst.status).toBe('DELIVERED');
    expect(dispatchAfterFirst.delivered).toBe(true);
    expect(dispatchAfterFirst.recipientId).toBe(tenantProfileId);
    expect(dispatchAfterFirst.recipientNameMasked).toBe(maskName(recipient.tenantName));
    expect(dispatchAfterFirst.recipientNameMasked).not.toBe(recipient.tenantName);
    expect(dispatchAfterFirst.windowKey).toBe('2026-12-08');
    expect(dispatchAfterFirst.payloadSummary).toEqual({ balanceYuan: '10.00' });

    const sameDay = await readingService.simulateReading(
      meter.id,
      { currReadingKwh: '151.0000', expectedVersion: 2 },
      'idem-closed-read-0002',
      finance,
      'req-closed-loop',
    );
    expect(sameDay.balanceAfter).toBe('9.40');
    expect(sameDay.triggeredLowBalance).toBe(true);
    const episodeSameDay = await prisma.meterAlertEpisode.findFirstOrThrow({ where: { meterId: meter.id, status: 'ACTIVE' } });
    expect(episodeSameDay.lowBalanceSentCount).toBe(1);
    expect(await prisma.notificationDispatch.count({ where: { targetId: meter.id, type: 'METER_LOW_BALANCE' } })).toBe(1);

    let expectedVersion = 3;
    let expectedBalance = '9.40';
    for (const day of ['2026-12-09', '2026-12-10']) {
      clock.advanceDays(1);
      expectedBalance = day === '2026-12-09' ? '8.80' : '8.20';
      const reading = await readingService.simulateReading(
        meter.id,
        { currReadingKwh: `${151 + Number(day.slice(-2)) - 8}.0000`, expectedVersion },
        `idem-closed-read-${day}`,
        finance,
        'req-closed-loop',
      );
      expect(reading.balanceAfter).toBe(expectedBalance);
      expectedVersion += 1;
    }
    expect(expectedBalance).toBe('8.20');
    expect(await prisma.notificationDispatch.count({ where: { targetId: meter.id, type: 'METER_LOW_BALANCE' } })).toBe(3);
    expect((await prisma.meterAlertEpisode.findFirstOrThrow({ where: { meterId: meter.id, status: 'ACTIVE' } })).lowBalanceSentCount).toBe(3);

    clock.advanceDays(1);
    const fourthDay = await readingService.simulateReading(
      meter.id,
      { currReadingKwh: '154.0000', expectedVersion },
      'idem-closed-read-2026-12-11',
      finance,
      'req-closed-loop',
    );
    expect(fourthDay.balanceAfter).toBe('7.60');
    expect(fourthDay.triggeredLowBalance).toBe(true);
    expect(await prisma.notificationDispatch.count({ where: { targetId: meter.id, type: 'METER_LOW_BALANCE' } })).toBe(3);
    expectedVersion += 1;

    clock.advanceDays(1);
    const depleted = await readingService.simulateReading(
      meter.id,
      { currReadingKwh: '169.0000', expectedVersion },
      'idem-closed-read-2026-12-12',
      finance,
      'req-closed-loop',
    );
    expect(depleted.deltaKwh).toBe('15.0000');
    expect(depleted.deductedAmount).toBe('9.00');
    expect(depleted.balanceAfter).toBe('-1.40');
    expect(depleted.triggeredPowerOff).toBe(true);
    expect(depleted.powerState).toBe('OFF');
    expect(depleted.version).toBe(7);
    const meterOff = await prisma.smartMeter.findUniqueOrThrow({ where: { id: meter.id } });
    expect(meterOff.powerState).toBe('OFF');
    expect(toMoneyStr(meterOff.balanceYuan.toString())).toBe('-1.40');
    const cutOffCommands = await prisma.meterPowerCommand.findMany({ where: { meterId: meter.id } });
    expect(cutOffCommands).toHaveLength(1);
    expect(cutOffCommands[0]).toMatchObject({ commandType: 'CUT_OFF', triggerReason: 'BALANCE_DEPLETED', gatewayMode: 'SIMULATED_STUB', status: 'SUCCEEDED', idempotencyKey: 'idem-closed-read-2026-12-12' });
    const depletedDispatch = await prisma.notificationDispatch.findFirstOrThrow({ where: { targetId: meter.id, type: 'METER_DEPLETED_POWER_OFF' } });
    expect(depletedDispatch.status).toBe('FAILED_RETRYING');
    expect(depletedDispatch.retryCount).toBe(1);
    expect(depletedDispatch.nextRetryAt?.toISOString()).toBe(new Date(clock.now().getTime() + 60_000).toISOString());
    expect(depletedDispatch.payloadSummary).toEqual({ balanceYuan: '-1.40', action: 'CUT_OFF' });
    const alert = await prisma.notificationAlert.findFirstOrThrow({ where: { dispatchId: depletedDispatch.id } });
    expect(alert).toMatchObject({ type: 'METER_DEPLETED_POWER_OFF', severity: 'WARN', reasonCode: 'NEGATIVE_BALANCE_DEPLETED', status: 'OPEN' });
    expect((await prisma.meterAlertEpisode.findFirstOrThrow({ where: { meterId: meter.id, status: 'ACTIVE' } })).powerOffSent).toBe(true);
    expect(sent).toEqual([
      { templateKey: 'METER_LOW_BALANCE', summary: { balanceYuan: '10.00' } },
      { templateKey: 'METER_LOW_BALANCE', summary: { balanceYuan: '8.80' } },
      { templateKey: 'METER_LOW_BALANCE', summary: { balanceYuan: '8.20' } },
      { templateKey: 'METER_DEPLETED_POWER_OFF', summary: { balanceYuan: '-1.40', action: 'CUT_OFF' } },
    ]);

    const restore = await rechargeService.recharge(
      meter.id,
      { amount: '50.00', channel: 'WECHAT', expectedVersion: 7 },
      'idem-closed-recharge-0002',
      unifiedActor(finance.staffId, tree.projectId),
      'req-closed-loop',
    );
    expect(restore.balanceBefore).toBe('-1.40');
    expect(restore.balanceAfter).toBe('48.60');
    expect(restore.powerRestored).toBe(true);
    expect(restore.powerState).toBe('ON');
    expect(restore.version).toBe(8);
    const meterOn = await prisma.smartMeter.findUniqueOrThrow({ where: { id: meter.id } });
    expect(meterOn.powerState).toBe('ON');
    expect(toMoneyStr(meterOn.balanceYuan.toString())).toBe('48.60');
    const commands = await prisma.meterPowerCommand.findMany({ where: { meterId: meter.id } });
    expect(commands).toHaveLength(2);
    expect(commands[1]).toMatchObject({ commandType: 'RESTORE', triggerReason: 'RECHARGED', status: 'SUCCEEDED', idempotencyKey: 'idem-closed-recharge-0002' });
    const resolvedEpisode = await prisma.meterAlertEpisode.findFirstOrThrow({ where: { meterId: meter.id, status: 'RESOLVED' } });
    expect(resolvedEpisode.lowBalanceSentCount).toBe(3);
    expect(resolvedEpisode.powerOffSent).toBe(true);
    const cancelledDispatch = await prisma.notificationDispatch.findUniqueOrThrow({ where: { id: depletedDispatch.id } });
    expect(cancelledDispatch.status).toBe('CANCELLED');

    const replay = await rechargeService.recharge(
      meter.id,
      { amount: '50.00', channel: 'WECHAT', expectedVersion: 7 },
      'idem-closed-recharge-0002',
      unifiedActor(finance.staffId, tree.projectId),
      'req-closed-loop',
    );
    expect(replay.rechargeId).toBe(restore.rechargeId);
    expect(await prisma.meterRechargeRecord.count({ where: { meterId: meter.id } })).toBe(2);
    expect(await prisma.meterReadingRecord.count({ where: { meterId: meter.id } })).toBe(6);
    expect(await prisma.auditLog.count({ where: { projectId: tree.projectId, actionCode: 'smart_meter:tariff_update' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { projectId: tree.projectId, actionCode: 'smart_meter:recharge' } })).toBe(2);
    expect(await prisma.auditLog.count({ where: { projectId: tree.projectId, actionCode: 'smart_meter:reading_deduct' } })).toBe(6);
    expect(await prisma.auditLog.count({ where: { projectId: tree.projectId } })).toBe(9);
  });
});
