import { Inject, Injectable } from '@nestjs/common';
import type { NotificationType } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { maskName } from '@sgx/domain-rules/masking';
import { MAX_LOW_BALANCE_ALERTS, evaluateMeterBalanceStatus } from '@sgx/domain-rules/smart-meter';
import {
  NOTIFICATION_CHANNEL_PORT,
  computeDedupKey,
  type NotificationChannelPort,
} from '../notification/notification.rules';
import { type ConcurrencyLockPort } from '../common/concurrency';
import {
  SMART_METER_RECIPIENT_RESOLVER_PORT,
  type MeterRecipient,
  type MeterRecipientResolverPort,
} from './meter-recipient.port';

const TARGET_TYPE = 'SMART_METER';

/** 事务由调用方的 withAdvisoryLock(ConcurrencyLockPort) 持有，本服务只在锁内追加提醒流水。 */
export type MeterAlertLockPort = ConcurrencyLockPort<Prisma.TransactionClient>;

/** 默认通知渠道实现：站内待办，直接接受（生产由 P-04 渠道适配替换）。 */
export const DEFAULT_METER_NOTIFICATION_CHANNEL: NotificationChannelPort = {
  channel: 'IN_APP_TODO',
  send: async () => ({ accepted: true }),
};
const DEFAULT_MAX_RETRIES = 3;
const RETRY_DELAY_SECONDS = 60;

interface MeterAlertTarget {
  id: string;
  projectId: string;
  roomId: string;
}

/**
 * RQ-009 §4.2 智能电表与 P-04 通知模块的三次提醒联动。
 * 事务边界：本服务所有写方法必须由调用方在已持有 pg_advisory_xact_lock('smart_meter', meterId)
 * 的事务内调用（读服务/充值服务），复用 MeterAlertEpisode 计数与 NotificationDispatch 幂等键。
 * 不新建调度器：低余额最多 MAX_LOW_BALANCE_ALERTS 次、同自然日 dedupKey 幂等、余额 >= 阈值充值后
 * 将 episode 置 RESOLVED 并取消未送达的低余额/欠费重试任务。
 */
@Injectable()
export class MeterAlertService {
  constructor(
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Inject(SMART_METER_RECIPIENT_RESOLVER_PORT) private readonly recipientResolver: MeterRecipientResolverPort,
    @Inject(NOTIFICATION_CHANNEL_PORT) private readonly channel: NotificationChannelPort,
  ) {}

  async recordLowBalance(tx: Prisma.TransactionClient, meter: MeterAlertTarget, balanceYuan: string): Promise<{ dispatchId: string | null; lowBalanceSentCount: number }> {
    const now = this.clock.now(), todayIso = this.clock.todayIso();
    const episode = await this.loadOrCreateEpisode(tx, meter);
    if (episode.lowBalanceSentCount >= MAX_LOW_BALANCE_ALERTS) {
      return { dispatchId: null, lowBalanceSentCount: episode.lowBalanceSentCount };
    }
    const recipient = await this.resolveRecipient(meter);
    if (!recipient) return { dispatchId: null, lowBalanceSentCount: episode.lowBalanceSentCount };
    const dedupKey = computeDedupKey('METER_LOW_BALANCE', TARGET_TYPE, meter.id, todayIso, this.channel.channel);
    if (await tx.notificationDispatch.findUnique({ where: { dedupKey }, select: { id: true } })) {
      return { dispatchId: null, lowBalanceSentCount: episode.lowBalanceSentCount };
    }
    const updated = await tx.meterAlertEpisode.update({
      where: { id: episode.id },
      data: { lowBalanceSentCount: { increment: 1 }, lastTriggeredAt: now, version: { increment: 1 } },
    });
    const dispatchId = await this.createDispatch(tx, meter, 'METER_LOW_BALANCE', recipient, {
      windowKey: todayIso, dedupKey, summary: { balanceYuan }, now,
    });
    return { dispatchId, lowBalanceSentCount: updated.lowBalanceSentCount };
  }

  async recordDepleted(tx: Prisma.TransactionClient, meter: MeterAlertTarget, balanceYuan: string): Promise<{ dispatchId: string | null }> {
    const now = this.clock.now(), todayIso = this.clock.todayIso();
    const episode = await this.loadOrCreateEpisode(tx, meter);
    if (!episode.powerOffSent) {
      await tx.meterAlertEpisode.update({ where: { id: episode.id }, data: { powerOffSent: true, lastTriggeredAt: now, version: { increment: 1 } } });
    }
    const recipient = await this.resolveRecipient(meter);
    if (!recipient) return { dispatchId: null };
    const dedupKey = computeDedupKey('METER_DEPLETED_POWER_OFF', TARGET_TYPE, meter.id, todayIso, this.channel.channel);
    if (await tx.notificationDispatch.findUnique({ where: { dedupKey }, select: { id: true } })) return { dispatchId: null };
    const dispatchId = await this.createDispatch(tx, meter, 'METER_DEPLETED_POWER_OFF', recipient, {
      windowKey: todayIso, dedupKey, summary: { balanceYuan, action: 'CUT_OFF' }, now,
    });
    if (compareNegative(balanceYuan)) {
      await tx.notificationAlert.create({
        data: { dispatchId, projectId: meter.projectId, roomId: meter.roomId, type: 'METER_DEPLETED_POWER_OFF', severity: 'WARN', reasonCode: 'NEGATIVE_BALANCE_DEPLETED' },
      });
    }
    return { dispatchId };
  }

  async resolveOnRecharge(tx: Prisma.TransactionClient, meter: MeterAlertTarget, balanceAfter: string): Promise<{ resolved: boolean; cancelledCount: number }> {
    if (!evaluateMeterBalanceStatus({ balanceYuan: balanceAfter }).shouldResolveAlertEpisode) {
      return { resolved: false, cancelledCount: 0 };
    }
    const episode = await tx.meterAlertEpisode.findFirst({ where: { meterId: meter.id, status: 'ACTIVE' } });
    if (!episode) return { resolved: false, cancelledCount: 0 };
    await tx.meterAlertEpisode.update({ where: { id: episode.id }, data: { status: 'RESOLVED', version: { increment: 1 } } });
    const cancelled = await tx.notificationDispatch.updateMany({
      where: { targetType: TARGET_TYPE, targetId: meter.id, status: { in: ['PENDING', 'FAILED_RETRYING'] } },
      data: { status: 'CANCELLED', version: { increment: 1 } },
    });
    return { resolved: true, cancelledCount: cancelled.count };
  }

  private async loadOrCreateEpisode(tx: Prisma.TransactionClient, meter: MeterAlertTarget) {
    const existing = await tx.meterAlertEpisode.findFirst({ where: { meterId: meter.id, status: 'ACTIVE' } });
    if (existing) return existing;
    return tx.meterAlertEpisode.create({
      data: { projectId: meter.projectId, roomId: meter.roomId, meterId: meter.id, status: 'ACTIVE' },
    });
  }

  private async resolveRecipient(meter: MeterAlertTarget): Promise<MeterRecipient | null> {
    return this.recipientResolver.resolveRecipient({ projectId: meter.projectId, roomId: meter.roomId, meterId: meter.id });
  }

  private async createDispatch(
    tx: Prisma.TransactionClient,
    meter: MeterAlertTarget,
    type: NotificationType,
    recipient: MeterRecipient,
    input: { windowKey: string; dedupKey: string; summary: Record<string, string>; now: Date },
  ): Promise<string> {
    const dispatch = await tx.notificationDispatch.create({
      data: {
        projectId: meter.projectId,
        roomId: meter.roomId,
        type,
        targetType: TARGET_TYPE,
        targetId: meter.id,
        recipientActorType: 'EXTERNAL_SUBJECT',
        recipientId: recipient.tenantProfileId,
        recipientNameMasked: maskName(recipient.tenantName),
        channel: this.channel.channel,
        windowKey: input.windowKey,
        dedupKey: input.dedupKey,
        status: 'SENDING',
        maxRetries: DEFAULT_MAX_RETRIES,
        scheduledAt: input.now,
        payloadSummary: input.summary,
      },
    });
    await this.deliver(tx, dispatch.id, recipient.tenantProfileId, type, input.summary);
    return dispatch.id;
  }

  private async deliver(
    tx: Prisma.TransactionClient,
    dispatchId: string,
    recipientId: string,
    type: NotificationType,
    summary: Record<string, string>,
  ): Promise<void> {
    const now = this.clock.now();
    const result = await this.channel
      .send({ dispatchId, recipientId, templateKey: type, summary })
      .catch(() => ({ accepted: false, errorCode: 'CHANNEL_EXCEPTION' }) as const);
    if (result.accepted) {
      await tx.notificationDispatch.update({
        where: { id: dispatchId },
        data: { status: 'DELIVERED', delivered: true, sentAt: now, version: { increment: 1 } },
      });
      return;
    }
    await tx.notificationDispatch.update({
      where: { id: dispatchId },
      data: {
        status: 'FAILED_RETRYING',
        retryCount: 1,
        lastErrorCode: result.errorCode ?? 'DELIVERY_FAILED',
        nextRetryAt: new Date(now.getTime() + RETRY_DELAY_SECONDS * 1000),
        version: { increment: 1 },
      },
    });
  }
}

function compareNegative(balanceYuan: string): boolean {
  return balanceYuan.trim().startsWith('-');
}
