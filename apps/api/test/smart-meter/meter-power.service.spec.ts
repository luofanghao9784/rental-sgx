import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import type { AuditEventInput } from '../../src/audit/audit-log.writer';
import { InMemoryIdempotencyStore } from '../../src/common/concurrency';
import { DomainHttpException } from '../../src/common/http-envelope';
import type { PrismaService } from '../../src/common/prisma.service';
import type { AuditLogWriter } from '../../src/audit/audit-log.writer';
import type { ClockPort } from '@sgx/domain-rules/clock';
import { createFixedClock } from '@sgx/domain-rules/clock';
import type { SmartMeterGatewayPort } from '../../src/notification/notification.rules';
import { MeterPowerService } from '../../src/smart-meter/meter-power.service';
import { meterPowerControlSchema } from '../../src/smart-meter/smart-meter.schemas';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const METER_ID = '44444444-4444-4444-8444-444444444444';
const ROOM_ID = '55555555-5555-4555-8555-555555555555';

interface MeterRow {
  id: string;
  projectId: string;
  roomId: string;
  gatewayMode: 'SIMULATED_STUB' | 'REAL_GATEWAY';
  powerState: 'ON' | 'OFF';
  version: number;
}

interface FakeTx {
  $executeRawUnsafe: (...args: unknown[]) => Promise<unknown>;
  smartMeter: {
    findUnique: () => Promise<MeterRow | null>;
    updateMany: (args: { data: Record<string, unknown> }) => Promise<{ count: number }>;
  };
  meterPowerCommand: {
    create: (args: { data: Record<string, unknown> }) => Promise<Record<string, unknown> & { id: string }>;
  };
}

function buildHarness(overrides: Partial<MeterRow> = {}) {
  let meter: MeterRow = {
    id: METER_ID,
    projectId: PROJECT_ID,
    roomId: ROOM_ID,
    gatewayMode: 'SIMULATED_STUB',
    powerState: 'ON',
    version: 0,
    ...overrides,
  };
  const commands: Array<Record<string, unknown> & { id: string }> = [];
  const gatewayCalls: Array<Record<string, unknown>> = [];
  const audits: AuditEventInput[] = [];
  const tx: FakeTx = {
    $executeRawUnsafe: async () => [{ pg_advisory_xact_lock: null }],
    smartMeter: {
      findUnique: async () => ({ ...meter }),
      updateMany: async ({ data }) => {
        meter = { ...meter, ...(data as Partial<MeterRow>) };
        return { count: 1 };
      },
    },
    meterPowerCommand: {
      create: async ({ data }) => {
        const row = { id: `cmd-${commands.length + 1}`, ...data };
        commands.push(row);
        return row;
      },
    },
  };
  const prisma = {
    $transaction: async <T>(fn: (client: FakeTx) => Promise<T>) => fn(tx),
  };
  const gateway: SmartMeterGatewayPort = {
    readMeter: async () => {
      throw new Error('本用例不应调用 readMeter');
    },
    cutOffPower: async (input) => {
      gatewayCalls.push({ kind: 'CUT_OFF', ...input });
      if (meter.gatewayMode === 'REAL_GATEWAY')
        throw new DomainHttpException(501, 'METER_GATEWAY_NOT_IMPLEMENTED', '真实网关适配尚未上线');
      return { powerState: 'OFF' };
    },
    restorePower: async (input) => {
      gatewayCalls.push({ kind: 'RESTORE', ...input });
      if (meter.gatewayMode === 'REAL_GATEWAY')
        throw new DomainHttpException(501, 'METER_GATEWAY_NOT_IMPLEMENTED', '真实网关适配尚未上线');
      return { powerState: 'ON' };
    },
  };
  const auditWriter = {
    record: async (_client: unknown, event: AuditEventInput) => {
      audits.push(event);
      return { id: 'audit-1', seqNo: 1, occurredAt: new Date(), occurredAtShanghai: '2026-12-08 00:00:00', deltaAmount: null };
    },
  } as unknown as AuditLogWriter;
  const clock: ClockPort = createFixedClock('2026-12-08');
  const service = new MeterPowerService(
    prisma as unknown as PrismaService,
    auditWriter,
    new InMemoryIdempotencyStore(),
    gateway,
    clock,
  );
  return { service, commands, gatewayCalls, audits, getMeter: () => meter };
}

function financeActor(projectIds: string[] = [PROJECT_ID]): InternalActorContext {
  return {
    actorType: 'INTERNAL_STAFF',
    staffId: 'stf-test',
    sessionId: 'sess-internal',
    roles: ['FINANCE'],
    projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds },
    permissions: [],
  };
}

describe('手动控电服务（RQ-009 §6.2，无库单测）', () => {
  it('断电：调用网关 MANUAL 断电、落控电流水、CAS 更新电表并同事务审计', async () => {
    const h = buildHarness();
    const result = await h.service.controlPower(
      METER_ID,
      { action: 'CUT_OFF', reason: '测试-勿用-人工断电', expectedVersion: 0 },
      'idem-power-cutoff-0001',
      financeActor(),
      'req-test-1',
    );
    expect(result).toEqual({ commandId: 'cmd-1', powerState: 'OFF', version: 1 });
    expect(h.gatewayCalls).toEqual([
      { kind: 'CUT_OFF', meterId: METER_ID, reason: 'MANUAL', idempotencyKey: 'idem-power-cutoff-0001' },
    ]);
    expect(h.commands[0]).toMatchObject({
      projectId: PROJECT_ID,
      meterId: METER_ID,
      commandType: 'CUT_OFF',
      triggerReason: 'MANUAL',
      gatewayMode: 'SIMULATED_STUB',
      status: 'SUCCEEDED',
      idempotencyKey: 'idem-power-cutoff-0001',
    });
    expect(h.getMeter()).toMatchObject({ powerState: 'OFF', version: 1 });
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      actionCode: 'meter:power_off',
      resourceType: 'SMART_METER',
      resourceId: METER_ID,
      projectId: PROJECT_ID,
      roomId: ROOM_ID,
      beforeSnapshot: { powerState: 'ON', version: 0 },
      afterSnapshot: { powerState: 'OFF', version: 1 },
      idempotencyKey: 'idem-power-cutoff-0001',
      outcome: 'SUCCESS',
    });
  });

  it('同一幂等键同载荷重放返回原结果，不重复调用网关/流水/审计', async () => {
    const h = buildHarness();
    const input = { action: 'CUT_OFF' as const, reason: '测试-勿用-人工断电', expectedVersion: 0 };
    const key = 'idem-power-replay-0001';
    const first = await h.service.controlPower(METER_ID, input, key, financeActor(), 'req-test-2');
    const replay = await h.service.controlPower(METER_ID, input, key, financeActor(), 'req-test-2');
    expect(replay).toEqual(first);
    expect(h.gatewayCalls).toHaveLength(1);
    expect(h.commands).toHaveLength(1);
    expect(h.audits).toHaveLength(1);
  });

  it('复电：OFF 电表恢复 ON 并审计 meter:power_restore', async () => {
    const h = buildHarness({ powerState: 'OFF', version: 3 });
    const result = await h.service.controlPower(
      METER_ID,
      { action: 'RESTORE', reason: '测试-勿用-人工复电', expectedVersion: 3 },
      'idem-power-restore-001',
      financeActor(),
      'req-test-3',
    );
    expect(result).toEqual({ commandId: 'cmd-1', powerState: 'ON', version: 4 });
    expect(h.getMeter()).toMatchObject({ powerState: 'ON', version: 4 });
    expect(h.audits[0]).toMatchObject({ actionCode: 'meter:power_restore', outcome: 'SUCCESS' });
  });

  it('真实网关未适配时 501 且不落流水/审计', async () => {
    const h = buildHarness({ gatewayMode: 'REAL_GATEWAY' });
    await expect(
      h.service.controlPower(METER_ID, { action: 'CUT_OFF', reason: '测试-勿用-人工断电', expectedVersion: 0 }, 'idem-power-real-0001', financeActor(), 'req-test-4'),
    ).rejects.toMatchObject({ errorCode: 'METER_GATEWAY_NOT_IMPLEMENTED' });
    expect(h.commands).toHaveLength(0);
    expect(h.audits).toHaveLength(0);
    expect(h.getMeter()).toMatchObject({ powerState: 'ON', version: 0 });
  });

  it('version CAS 冲突 409，跨项目 403', async () => {
    const h = buildHarness({ version: 2 });
    await expect(
      h.service.controlPower(METER_ID, { action: 'CUT_OFF', reason: '测试-勿用-人工断电', expectedVersion: 1 }, 'idem-power-cas-0001', financeActor(), 'req-test-5'),
    ).rejects.toMatchObject({ errorCode: 'VERSION_CONFLICT' });
    await expect(
      h.service.controlPower(METER_ID, { action: 'CUT_OFF', reason: '测试-勿用-人工断电', expectedVersion: 2 }, 'idem-power-scope-01', financeActor([OTHER_PROJECT_ID]), 'req-test-5'),
    ).rejects.toMatchObject({ errorCode: 'AUTH_FORBIDDEN' });
  });
});

describe('控电请求校验（RQ-009 §6.2，无库单测）', () => {
  it('接受 CUT_OFF/RESTORE，拒绝未知动作/空原因/负版本/未知字段', () => {
    expect(meterPowerControlSchema.parse({ action: 'CUT_OFF', reason: '测试-勿用-人工断电', expectedVersion: 0 })).toEqual({
      action: 'CUT_OFF',
      reason: '测试-勿用-人工断电',
      expectedVersion: 0,
    });
    expect(meterPowerControlSchema.safeParse({ action: 'POWER_ON', reason: '测试-勿用', expectedVersion: 0 }).success).toBe(false);
    expect(meterPowerControlSchema.safeParse({ action: 'CUT_OFF', reason: '  ', expectedVersion: 0 }).success).toBe(false);
    expect(meterPowerControlSchema.safeParse({ action: 'CUT_OFF', reason: '测试-勿用', expectedVersion: -1 }).success).toBe(false);
    expect(meterPowerControlSchema.safeParse({ action: 'CUT_OFF', reason: '测试-勿用', expectedVersion: 0, extra: true }).success).toBe(false);
  });
});