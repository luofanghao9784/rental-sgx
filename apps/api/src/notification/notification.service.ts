import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { NotificationChannel, NotificationType, Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { compareMoney } from '@sgx/domain-rules/money';
import type { ProjectDataScope } from '../auth/auth.constants';
import { PgAdvisoryLockAdapter, type PrismaLikeTransaction } from '../common/concurrency/advisory-lock';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import {
  computeDedupKey, evaluateSnapshot, NOTIFICATION_CHANNEL_PORT, NOTIFICATION_SCANNER_PORT, SMART_METER_GATEWAY_PORT,
  type NotificationChannelPort, type NotificationScannerPort, type SmartMeterGatewayPort,
} from './notification.rules';

@Injectable()
export class NotificationSchedulerService {
  private readonly locks: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Inject(NOTIFICATION_CHANNEL_PORT) private readonly channel: NotificationChannelPort,
    @Inject(SMART_METER_GATEWAY_PORT) private readonly meterGateway: SmartMeterGatewayPort,
    @Inject(NOTIFICATION_SCANNER_PORT) private readonly scanner: NotificationScannerPort,
  ) {
    this.locks = new PgAdvisoryLockAdapter({
      $transaction: <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
        prisma.$transaction((rawTx) =>
          fn(new Proxy(rawTx, { get: (t, p, r) => (p === '$queryRawUnsafe' ? undefined : Reflect.get(t, p, r)) }) as Prisma.TransactionClient & PrismaLikeTransaction),
        ),
    });
  }

  async scanProject(projectId: string, opts?: { types?: NotificationType[]; dryRun?: boolean }) {
    const todayIso = this.clock.todayIso(), now = this.clock.now();
    const snapshot = await this.scanner.loadSnapshot(projectId, todayIso);
    return this.locks.withAdvisoryLock({ namespace: 'notification', resourceId: projectId }, async ({ client: tx }) => {
      const rules = await tx.notificationRuleConfig.findMany({ where: { projectId } });
      const ruleMap = new Map(rules.map((r) => [r.type, r]));
      const filingGrace = (ruleMap.get('HOUSING_FILING_UNREGISTERED')?.params as { filingGraceDays?: number } | undefined)?.filingGraceDays ?? 1;
      const { candidates, activeTargetKeys } = evaluateSnapshot(snapshot, todayIso, filingGrace);

      const pending = await tx.notificationDispatch.findMany({ where: { projectId, status: { in: ['PENDING', 'FAILED_RETRYING'] }, ...(opts?.types?.length ? { type: { in: opts.types } } : {}) } });
      let stoppedCount = 0;
      for (const d of pending) {
        if (!activeTargetKeys.has(`${d.type}|${d.targetType}|${d.targetId}`)) {
          await tx.notificationDispatch.update({ where: { id: d.id }, data: { status: 'CANCELLED', version: { increment: 1 } } });
          stoppedCount += 1;
        }
      }

      for (const m of snapshot.meters) {
        if (m.checkoutClosed || compareMoney(m.balanceYuan, '20.00') >= 0) {
          const ep = await tx.meterAlertEpisode.findFirst({ where: { meterId: m.meterId, status: 'ACTIVE' } });
          if (ep) {
            if (ep.powerOffSent && !m.checkoutClosed && compareMoney(m.balanceYuan, '0.00') > 0) {
              await this.meterGateway.restorePower({ meterId: m.meterId, reason: 'RECHARGED', idempotencyKey: `restore-${m.meterId}-${todayIso}` });
            }
            await tx.meterAlertEpisode.update({ where: { id: ep.id }, data: { status: 'RESOLVED', version: { increment: 1 } } });
          }
        }
      }

      let triggeredCount = 0, skippedIdempotentCount = 0;
      for (const c of candidates) {
        if (opts?.types?.length && !opts.types.includes(c.type)) continue;
        const rule = ruleMap.get(c.type);
        if (rule && !rule.enabled) continue;
        const params = (rule?.params ?? {}) as { maxRetries?: number; retryDelaySeconds?: number };
        const maxRetries = params.maxRetries ?? 3, ch: NotificationChannel = rule?.channel ?? this.channel.channel;
        const dedupKey = computeDedupKey(c.type, c.targetType, c.targetId, todayIso, ch);
        if (await tx.notificationDispatch.findUnique({ where: { dedupKey }, select: { id: true } })) { skippedIdempotentCount += 1; continue; }

        if (c.type === 'METER_LOW_BALANCE' || c.type === 'METER_DEPLETED_POWER_OFF') {
          const ep = (await tx.meterAlertEpisode.findFirst({ where: { meterId: c.targetId, status: 'ACTIVE' } }))
            ?? (await tx.meterAlertEpisode.create({ data: { projectId, roomId: c.roomId, meterId: c.targetId, status: 'ACTIVE' } }));
          if (c.type === 'METER_LOW_BALANCE') {
            if (ep.lowBalanceSentCount >= 3) { skippedIdempotentCount += 1; continue; }
            await tx.meterAlertEpisode.update({ where: { id: ep.id }, data: { lowBalanceSentCount: { increment: 1 }, lastTriggeredAt: now, version: { increment: 1 } } });
          } else if (!ep.powerOffSent) {
            await this.meterGateway.cutOffPower({ meterId: c.targetId, reason: 'BALANCE_DEPLETED', idempotencyKey: `cutoff-${c.targetId}-${todayIso}` });
            await tx.meterAlertEpisode.update({ where: { id: ep.id }, data: { powerOffSent: true, lastTriggeredAt: now, version: { increment: 1 } } });
          }
        }
        triggeredCount += 1;
        if (opts?.dryRun) continue;

        const dispatch = await tx.notificationDispatch.create({
          data: {
            projectId, roomId: c.roomId, type: c.type, targetType: c.targetType, targetId: c.targetId,
            recipientActorType: c.recipientActorType, recipientId: c.recipientId, recipientNameMasked: c.recipientNameMasked,
            channel: ch, windowKey: todayIso, dedupKey, status: 'SENDING', maxRetries, scheduledAt: now, payloadSummary: c.summary,
          },
        });
        await this.deliverDispatch(tx, dispatch.id, c.recipientId, c.type, c.summary, 0, maxRetries, params.retryDelaySeconds ?? 60, projectId, c.roomId);
        if (c.type === 'METER_DEPLETED_POWER_OFF' && compareMoney(c.summary.balanceYuan, '0.00') < 0) {
          await tx.notificationAlert.create({ data: { dispatchId: dispatch.id, projectId, roomId: c.roomId, type: c.type, severity: 'WARN', reasonCode: 'NEGATIVE_BALANCE_DEPLETED' } });
        }
      }
      return { batchId: randomUUID(), scannedAt: this.clock.nowShanghaiIso(), triggeredCount, skippedIdempotentCount, stoppedCount };
    });
  }

  async processRetries(projectId: string) {
    const now = this.clock.now();
    return this.locks.withAdvisoryLock({ namespace: 'notification', resourceId: projectId }, async ({ client: tx }) => {
      const ruleMap = new Map((await tx.notificationRuleConfig.findMany({ where: { projectId } })).map((r) => [r.type, r]));
      const due = await tx.notificationDispatch.findMany({ where: { projectId, status: 'FAILED_RETRYING', delivered: false, OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }] } });
      for (const d of due) {
        const delay = ((ruleMap.get(d.type)?.params ?? {}) as { retryDelaySeconds?: number }).retryDelaySeconds ?? 60;
        await this.deliverDispatch(tx, d.id, d.recipientId, d.type, d.payloadSummary as Record<string, string>, d.retryCount, d.maxRetries, delay, d.projectId, d.roomId);
      }
      return { retriedCount: due.length };
    });
  }

  private async deliverDispatch(
    tx: Prisma.TransactionClient, dispatchId: string, recipientId: string, type: NotificationType,
    summary: Record<string, string>, currentRetry: number, maxRetries: number, delaySec: number, projectId: string, roomId: string | null,
  ) {
    const now = this.clock.now();
    const res = await this.channel.send({ dispatchId, recipientId, templateKey: type, summary }).catch(() => ({ accepted: false, errorCode: 'CHANNEL_EXCEPTION' }));
    if (res.accepted) {
      await tx.notificationDispatch.update({ where: { id: dispatchId }, data: { status: 'DELIVERED', delivered: true, sentAt: now, version: { increment: 1 } } });
      return;
    }
    const nextRetry = currentRetry + 1, dead = nextRetry >= maxRetries;
    await tx.notificationDispatch.update({
      where: { id: dispatchId },
      data: { status: dead ? 'DEAD_LETTER' : 'FAILED_RETRYING', retryCount: nextRetry, lastErrorCode: res.errorCode ?? 'DELIVERY_FAILED', nextRetryAt: dead ? null : new Date(now.getTime() + delaySec * 1000), version: { increment: 1 } },
    });
    if (dead) await tx.notificationAlert.create({ data: { dispatchId, projectId, roomId, type, severity: 'CRITICAL', reasonCode: res.errorCode ?? 'MAX_RETRIES_EXCEEDED' } });
  }

  private scopeWhere(scope: ProjectDataScope, projectId?: string) {
    if (projectId) {
      if (scope.mode === 'ASSIGNED_PROJECTS' && !scope.projectIds.includes(projectId)) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该项目通知数据');
      return { projectId };
    }
    return scope.mode === 'ASSIGNED_PROJECTS' ? { projectId: { in: scope.projectIds } } : {};
  }

  async listDispatches(scope: ProjectDataScope, q: { projectId?: string; type?: NotificationType; page: number; pageSize: number }) {
    const where: Prisma.NotificationDispatchWhereInput = { ...this.scopeWhere(scope, q.projectId), ...(q.type ? { type: q.type } : {}) };
    const [items, total] = await Promise.all([this.prisma.notificationDispatch.findMany({ where, orderBy: { scheduledAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }), this.prisma.notificationDispatch.count({ where })]);
    return { items, total };
  }

  async listAlerts(scope: ProjectDataScope, q: { projectId?: string; page: number; pageSize: number }) {
    const where: Prisma.NotificationAlertWhereInput = this.scopeWhere(scope, q.projectId);
    const [items, total] = await Promise.all([this.prisma.notificationAlert.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }), this.prisma.notificationAlert.count({ where })]);
    return { items, total };
  }

  async ackAlert(alertId: string, staffId: string, scope: ProjectDataScope, expectedVersion: number) {
    return this.locks.withAdvisoryLock({ namespace: 'notification-alert', resourceId: alertId }, async ({ client: tx }) => {
      const alert = await tx.notificationAlert.findUnique({ where: { id: alertId } });
      if (!alert || (scope.mode === 'ASSIGNED_PROJECTS' && !scope.projectIds.includes(alert.projectId))) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权确认该告警');
      const updated = await tx.notificationAlert.updateMany({ where: { id: alertId, version: expectedVersion }, data: { status: 'ACKNOWLEDGED', ackedBy: staffId, ackedAt: this.clock.now(), version: { increment: 1 } } });
      if (updated.count === 0) throw new DomainHttpException(409, 'VERSION_CONFLICT', '告警状态已变更');
      return { alertId, status: 'ACKNOWLEDGED' as const, version: expectedVersion + 1 };
    });
  }
}
