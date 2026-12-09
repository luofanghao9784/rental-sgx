import 'reflect-metadata';
import { createFixedClock } from '@sgx/domain-rules/clock';
import type { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import type { NotificationChannelPort } from '../../src/notification/notification.rules';
import { MeterAlertService } from '../../src/smart-meter/meter-alert.service';
import type { MeterRecipient, MeterRecipientResolverPort } from '../../src/smart-meter/meter-recipient.port';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const ROOM_ID = '55555555-5555-4555-8555-555555555555';
const METER_ID = '44444444-4444-4444-8444-444444444444';

interface EpisodeRow {
  id: string;
  meterId: string;
  projectId: string;
  roomId: string;
  status: string;
  lowBalanceSentCount: number;
  powerOffSent: boolean;
  version: number;
}

interface DispatchRow {
  id: string;
  dedupKey: string;
  type: string;
  targetType: string;
  targetId: string;
  status: string;
  delivered: boolean;
  recipientId: string;
  payloadSummary: Record<string, string>;
  version: number;
}

function buildHarness(recipient: MeterRecipient | null = { tenantProfileId: 'tenant-1', tenantName: '测试-勿用-租客' }, accepted = true) {
  const clock = createFixedClock('2026-12-08');
  const episodes: EpisodeRow[] = [], dispatches: DispatchRow[] = [], alerts: Array<Record<string, unknown>> = [];
  let episodeSeq = 0, dispatchSeq = 0;
  const tx = {
    meterAlertEpisode: {
      findFirst: async ({ where }: { where: { meterId: string; status: string } }) => episodes.find((e) => e.meterId === where.meterId && e.status === where.status) ?? null,
      create: async ({ data }: { data: Partial<EpisodeRow> }) => {
        const row: EpisodeRow = { id: 'ep-' + (++episodeSeq), lowBalanceSentCount: 0, powerOffSent: false, version: 0, status: 'ACTIVE', meterId: METER_ID, projectId: PROJECT_ID, roomId: ROOM_ID, ...data } as EpisodeRow;
        episodes.push(row); return row;
      },
      update: async ({ where, data }: { where: { id: string }; data: { lowBalanceSentCount?: { increment: number }; powerOffSent?: boolean; status?: string } }) => {
        const row = episodes.find((e) => e.id === where.id)!;
        if (data.lowBalanceSentCount?.increment) row.lowBalanceSentCount += data.lowBalanceSentCount.increment;
        if (data.powerOffSent !== undefined) row.powerOffSent = data.powerOffSent;
        if (data.status) row.status = data.status;
        row.version += 1; return row;
      },
    },
    notificationDispatch: {
      findUnique: async ({ where }: { where: { dedupKey: string } }) => dispatches.find((d) => d.dedupKey === where.dedupKey) ?? null,
      create: async ({ data }: { data: Partial<DispatchRow> }) => {
        const row: DispatchRow = { id: 'dispatch-' + (++dispatchSeq), status: 'PENDING', delivered: false, version: 0, ...data } as DispatchRow;
        dispatches.push(row); return row;
      },
      update: async ({ where, data }: { where: { id: string }; data: { status?: string; delivered?: boolean } }) => {
        const row = dispatches.find((d) => d.id === where.id)!;
        if (data.status) row.status = data.status;
        if (data.delivered !== undefined) row.delivered = data.delivered;
        row.version += 1; return row;
      },
      updateMany: async ({ where, data }: { where: { targetType: string; targetId: string; status: { in: string[] } }; data: { status: string } }) => {
        let count = 0;
        for (const d of dispatches) {
          if (d.targetType === where.targetType && d.targetId === where.targetId && where.status.in.includes(d.status)) { d.status = data.status; count += 1; }
        }
        return { count };
      },
    },
    notificationAlert: { create: async ({ data }: { data: Record<string, unknown> }) => { alerts.push(data); return data; } },
  } as unknown as Prisma.TransactionClient;
  const sent: Array<Record<string, unknown>> = [];
  const channel: NotificationChannelPort = {
    channel: 'IN_APP_TODO',
    send: async (input) => { sent.push({ ...input }); return accepted ? { accepted } : { accepted, errorCode: 'CHANNEL_DOWN' }; },
  };
  const resolver: MeterRecipientResolverPort = { resolveRecipient: async () => recipient };
  const service = new MeterAlertService(clock, resolver, channel);
  return { service, clock, tx, episodes, dispatches, alerts, sent };
}

const target = { id: METER_ID, projectId: PROJECT_ID, roomId: ROOM_ID };

describe('P-04 三次低余额提醒联动（RQ-009 §4.2，无库单测）', () => {
  it('首次低余额：创建 ACTIVE episode 计数 1，落 METER_LOW_BALANCE dispatch 并投递', async () => {
    const h = buildHarness();
    const result = await h.service.recordLowBalance(h.tx, target, '19.99');
    expect(result).toEqual({ dispatchId: 'dispatch-1', lowBalanceSentCount: 1 });
    expect(h.episodes[0]).toMatchObject({ meterId: METER_ID, status: 'ACTIVE', lowBalanceSentCount: 1 });
    expect(h.dispatches[0]).toMatchObject({ type: 'METER_LOW_BALANCE', targetType: 'SMART_METER', targetId: METER_ID, status: 'DELIVERED', delivered: true, recipientId: 'tenant-1', payloadSummary: { balanceYuan: '19.99' } });
    expect(h.dispatches[0].dedupKey).toMatch(/^[0-9a-f]{64}$/);
    expect(h.sent).toEqual([expect.objectContaining({ templateKey: 'METER_LOW_BALANCE', summary: { balanceYuan: '19.99' } })]);
  });

  it('同自然日幂等、跨自然日累计到 3 次后不再提醒', async () => {
    const h = buildHarness();
    await h.service.recordLowBalance(h.tx, target, '19.99');
    await h.service.recordLowBalance(h.tx, target, '19.50');
    expect(h.episodes[0].lowBalanceSentCount).toBe(1);
    expect(h.dispatches).toHaveLength(1);
    h.clock.advanceDays(1);
    await h.service.recordLowBalance(h.tx, target, '15.00');
    h.clock.advanceDays(1);
    await h.service.recordLowBalance(h.tx, target, '10.00');
    expect(h.episodes[0].lowBalanceSentCount).toBe(3);
    expect(h.dispatches).toHaveLength(3);
    h.clock.advanceDays(1);
    const fourth = await h.service.recordLowBalance(h.tx, target, '9.00');
    expect(fourth).toEqual({ dispatchId: null, lowBalanceSentCount: 3 });
    expect(h.dispatches).toHaveLength(3);
  });

  it('余额归零：episode 标记已断电、落 METER_DEPLETED_POWER_OFF dispatch 并生成 WARN 告警', async () => {
    const h = buildHarness();
    const result = await h.service.recordDepleted(h.tx, target, '-1.20');
    expect(result).toEqual({ dispatchId: 'dispatch-1' });
    expect(h.episodes[0]).toMatchObject({ powerOffSent: true, status: 'ACTIVE' });
    expect(h.dispatches[0]).toMatchObject({ type: 'METER_DEPLETED_POWER_OFF', status: 'DELIVERED', payloadSummary: { balanceYuan: '-1.20', action: 'CUT_OFF' } });
    expect(h.alerts[0]).toMatchObject({ type: 'METER_DEPLETED_POWER_OFF', severity: 'WARN', reasonCode: 'NEGATIVE_BALANCE_DEPLETED', projectId: PROJECT_ID });
    await h.service.recordDepleted(h.tx, target, '-2.00');
    expect(h.dispatches).toHaveLength(1);
    expect(h.alerts).toHaveLength(1);
  });

  it('充值跨过阈值：episode 置 RESOLVED 并取消未送达重试；未跨阈值保留监控', async () => {
    const h = buildHarness(undefined, false);
    await h.service.recordLowBalance(h.tx, target, '19.99');
    const kept = await h.service.resolveOnRecharge(h.tx, target, '19.99');
    expect(kept).toEqual({ resolved: false, cancelledCount: 0 });
    expect(h.episodes[0].status).toBe('ACTIVE');
    const resolved = await h.service.resolveOnRecharge(h.tx, target, '20.00');
    expect(resolved).toEqual({ resolved: true, cancelledCount: 1 });
    expect(h.episodes[0].status).toBe('RESOLVED');
    expect(h.dispatches[0].status).toBe('CANCELLED');
  });

  it('收件人解析 fail-closed 为 null 时不落 dispatch、不计数（默认生产行为）', async () => {
    const h = buildHarness(null);
    const result = await h.service.recordLowBalance(h.tx, target, '19.99');
    expect(result).toEqual({ dispatchId: null, lowBalanceSentCount: 0 });
    expect(h.dispatches).toHaveLength(0);
    await h.service.recordDepleted(h.tx, target, '0.00');
    expect(h.dispatches).toHaveLength(0);
    expect(h.episodes[0].powerOffSent).toBe(true);
  });
});
