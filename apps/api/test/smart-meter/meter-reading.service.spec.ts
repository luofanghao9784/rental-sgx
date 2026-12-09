import 'reflect-metadata';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { describe, expect, it } from 'vitest';
import type { AuditEventInput, AuditLogWriter } from '../../src/audit/audit-log.writer';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { InMemoryIdempotencyStore } from '../../src/common/concurrency';
import type { PrismaService } from '../../src/common/prisma.service';
import type { SmartMeterGatewayPort } from '../../src/notification/notification.rules';
import type { MeterAlertService } from '../../src/smart-meter/meter-alert.service';
import { MeterReadingService } from '../../src/smart-meter/meter-reading.service';
import { meterSimulateReadingSchema } from '../../src/smart-meter/smart-meter.schemas';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const METER_ID = '44444444-4444-4444-8444-444444444444';
const ROOM_ID = '55555555-5555-4555-8555-555555555555';
const BUILDING_ID = '66666666-6666-4666-8666-666666666666';

interface MeterRow {
  id: string;
  projectId: string;
  buildingId: string;
  roomId: string;
  gatewayMode: 'SIMULATED_STUB' | 'REAL_GATEWAY';
  balanceYuan: string;
  lastReadingKwh: string;
  powerState: 'ON' | 'OFF';
  version: number;
}

interface FakeTx {
  $executeRawUnsafe: (...args: unknown[]) => Promise<unknown>;
  smartMeter: {
    findUnique: () => Promise<MeterRow | null>;
    updateMany: (args: { data: Record<string, unknown> }) => Promise<{ count: number }>;
  };
  meterTariffRule: { findMany: () => Promise<Array<Record<string, unknown>>> };
  meterReadingRecord: { create: (args: { data: Record<string, unknown> }) => Promise<Record<string, unknown> & { id: string }> };
  meterPowerCommand: { create: (args: { data: Record<string, unknown> }) => Promise<Record<string, unknown> & { id: string }> };
}

function tariffRow(utilityBasePrice: string | null) {
  return { scopeType: 'PROJECT', scopeId: PROJECT_ID, utilityBasePrice, markupPerKwh: '0.1000', lowBalanceThreshold: '20.00' };
}

function buildHarness(overrides: Partial<MeterRow> = {}, rules = [tariffRow('0.5000')]) {
  let meter: MeterRow = {
    id: METER_ID, projectId: PROJECT_ID, buildingId: BUILDING_ID, roomId: ROOM_ID,
    gatewayMode: 'SIMULATED_STUB', balanceYuan: '100.00', lastReadingKwh: '100.0000', powerState: 'ON', version: 0, ...overrides,
  };
  const records: Array<Record<string, unknown> & { id: string }> = [];
  const commands: Array<Record<string, unknown> & { id: string }> = [];
  const gatewayCalls: Array<Record<string, unknown>> = [];
  const alertCalls: Array<Record<string, unknown>> = [];
  const audits: AuditEventInput[] = [];
  const tx: FakeTx = {
    $executeRawUnsafe: async () => [{ pg_advisory_xact_lock: null }],
    smartMeter: {
      findUnique: async () => ({ ...meter }),
      updateMany: async ({ data }) => { meter = { ...meter, ...(data as Partial<MeterRow>) }; return { count: 1 }; },
    },
    meterTariffRule: { findMany: async () => rules },
    meterReadingRecord: { create: async ({ data }) => { const row = { id: 'reading-' + (records.length + 1), ...data }; records.push(row); return row; } },
    meterPowerCommand: { create: async ({ data }) => { const row = { id: 'cmd-' + (commands.length + 1), ...data }; commands.push(row); return row; } },
  };
  const prisma = { $transaction: async <T>(fn: (client: FakeTx) => Promise<T>) => fn(tx) };
  const gateway: SmartMeterGatewayPort = {
    readMeter: async () => { throw new Error('本用例不应调用 readMeter'); },
    cutOffPower: async (input) => { gatewayCalls.push({ kind: 'CUT_OFF', ...input }); return { powerState: 'OFF' }; },
    restorePower: async (input) => { gatewayCalls.push({ kind: 'RESTORE', ...input }); return { powerState: 'ON' }; },
  };
  const auditWriter = {
    record: async (_client: unknown, event: AuditEventInput) => { audits.push(event); return { id: 'audit-1', seqNo: 1, occurredAt: new Date(), occurredAtShanghai: '2026-12-08 00:00:00', deltaAmount: null }; },
  } as unknown as AuditLogWriter;
  const alertService = {
    recordDepleted: async (_tx: unknown, target: Record<string, unknown>, balanceAfter: string) => { alertCalls.push({ kind: 'DEPLETED', ...target, balanceAfter }); return { dispatchId: null }; },
    recordLowBalance: async (_tx: unknown, target: Record<string, unknown>, balanceAfter: string) => { alertCalls.push({ kind: 'LOW_BALANCE', ...target, balanceAfter }); return { dispatchId: null, lowBalanceSentCount: 1 }; },
  } as unknown as MeterAlertService;
  const service = new MeterReadingService(
    prisma as unknown as PrismaService, auditWriter, new InMemoryIdempotencyStore(), gateway, alertService, createFixedClock('2026-12-08'),
  );
  return { service, records, commands, gatewayCalls, alertCalls, audits, getMeter: () => meter, rules };
}

function financeActor(projectIds: string[] = [PROJECT_ID]): InternalActorContext {
  return { actorType: 'INTERNAL_STAFF', staffId: 'stf-test', sessionId: 'sess-internal', roles: ['FINANCE'], projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds }, permissions: [] };
}

function read(h: ReturnType<typeof buildHarness>, currReadingKwh: string, expectedVersion = 0, key = 'idem-reading-0001') {
  return h.service.simulateReading(METER_ID, { currReadingKwh, expectedVersion }, key, financeActor(), 'req-reading');
}

describe('模拟读数扣费服务（RQ-009 §6.2，无库单测）', () => {
  it('按 Decimal 扣费并落读数流水、CAS 更新电表、同事务审计', async () => {
    const h = buildHarness();
    const result = await read(h, '133.3400');
    expect(result).toEqual({
      readingId: 'reading-1', deltaKwh: '33.3400', deductedAmount: '20.00', balanceAfter: '80.00',
      triggeredLowBalance: false, triggeredPowerOff: false, powerState: 'ON', version: 1,
    });
    expect(h.records[0]).toMatchObject({
      projectId: PROJECT_ID, roomId: ROOM_ID, meterId: METER_ID, prevReadingKwh: '100.0000',
      currReadingKwh: '133.3400', deltaKwh: '33.3400', effectiveUnitPrice: '0.6000',
      deductedAmount: '20.00', balanceBefore: '100.00', balanceAfter: '80.00',
      source: 'SIMULATED_STUB', idempotencyKey: 'idem-reading-0001',
    });
    expect(h.getMeter()).toMatchObject({ lastReadingKwh: '133.3400', balanceYuan: '80.00', powerState: 'ON', version: 1 });
    expect(h.audits[0]).toMatchObject({
      actionCode: 'smart_meter:reading_deduct', resourceType: 'SMART_METER', money: { amountBefore: '100.00', amountAfter: '80.00', deltaAmount: '-20.00' }, outcome: 'SUCCESS',
    });
  });

  it('低余额触发提醒标志但不断电；读数为 0 增量只更新读数不扣费', async () => {
    const low = buildHarness({ balanceYuan: '10.00' });
    expect((await read(low, '101.0000')).triggeredLowBalance).toBe(true);
    expect(low.alertCalls).toEqual([{ kind: 'LOW_BALANCE', id: METER_ID, projectId: PROJECT_ID, roomId: ROOM_ID, balanceAfter: '9.40' }]);
    expect(low.gatewayCalls).toHaveLength(0);
    const flat = buildHarness({}, []);
    const flatResult = await read(flat, '100.0000', 0, 'idem-reading-flat-001');
    expect(flatResult).toMatchObject({ deltaKwh: '0.0000', deductedAmount: '0.00', balanceAfter: '100.00', triggeredLowBalance: false });
    expect(flat.records[0]).toMatchObject({ effectiveUnitPrice: '0.0000' });
  });

  it('余额归零断电：调用网关 BALANCE_DEPLETED、落控电命令并置 OFF', async () => {
    const h = buildHarness({ balanceYuan: '1.00' });
    const result = await read(h, '102.0000');
    expect(result).toMatchObject({ deductedAmount: '1.20', balanceAfter: '-0.20', triggeredPowerOff: true, powerState: 'OFF', version: 1 });
    expect(h.gatewayCalls).toEqual([{ kind: 'CUT_OFF', meterId: METER_ID, reason: 'BALANCE_DEPLETED', idempotencyKey: 'idem-reading-0001' }]);
    expect(h.commands[0]).toMatchObject({ commandType: 'CUT_OFF', triggerReason: 'BALANCE_DEPLETED', status: 'SUCCEEDED', gatewayMode: 'SIMULATED_STUB' });
    expect(h.alertCalls).toEqual([{ kind: 'DEPLETED', id: METER_ID, projectId: PROJECT_ID, roomId: ROOM_ID, balanceAfter: '-0.20' }]);
  });

  it('读数回退 400、基准电价待采集 409、非模拟桩 409、CAS 冲突与跨项目 403', async () => {
    const h = buildHarness();
    await expect(read(h, '99.0000')).rejects.toMatchObject({ errorCode: 'METER_READING_REGRESSION' });
    const pending = buildHarness({}, []);
    await expect(read(pending, '101.0000')).rejects.toMatchObject({ errorCode: 'METER_UTILITY_PRICE_PENDING' });
    await expect(read(buildHarness({ gatewayMode: 'REAL_GATEWAY' }), '101.0000')).rejects.toMatchObject({ errorCode: 'METER_STUB_MODE_REQUIRED' });
    await expect(read(buildHarness({ version: 2 }), '101.0000', 1)).rejects.toMatchObject({ errorCode: 'VERSION_CONFLICT' });
    await expect(h.service.simulateReading(METER_ID, { currReadingKwh: '101.0000', expectedVersion: 0 }, 'idem-reading-scope-01', financeActor([OTHER_PROJECT_ID]), 'req-x')).rejects.toMatchObject({ errorCode: 'AUTH_FORBIDDEN' });
    expect(h.records).toHaveLength(0);
  });
});

describe('模拟读数请求校验（RQ-009 §6.2，无库单测）', () => {
  it('接受四位小数读数，拒绝负读数/负版本/未知字段', () => {
    expect(meterSimulateReadingSchema.parse({ currReadingKwh: '133.3400', expectedVersion: 0 })).toEqual({ currReadingKwh: '133.3400', expectedVersion: 0 });
    expect(meterSimulateReadingSchema.safeParse({ currReadingKwh: '-1.0000', expectedVersion: 0 }).success).toBe(false);
    expect(meterSimulateReadingSchema.safeParse({ currReadingKwh: '1.12345', expectedVersion: 0 }).success).toBe(false);
    expect(meterSimulateReadingSchema.safeParse({ currReadingKwh: '1.0000', expectedVersion: -1 }).success).toBe(false);
    expect(meterSimulateReadingSchema.safeParse({ currReadingKwh: '1.0000', expectedVersion: 0, extra: true }).success).toBe(false);
  });
});
