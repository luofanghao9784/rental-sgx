import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, WorkOrder } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { AuditLogWriter, type AuditEventInput } from '../audit/audit-log.writer';
import { decryptPii } from '../auth/auth-crypto';
import { maskName } from '@sgx/domain-rules/masking';
import { InMemoryIdempotencyStore, PG_ADVISORY_XACT_LOCK_SQL } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { FileAssetBindingService } from '../files/file-asset-binding.service';
import {
  assertJudgementAllowed,
  assertJudgementConsistent,
  assertWorkOrderCompletable,
  assertWorkOrderTransition,
  formatWorkOrderNo,
  normalizeRepairFeeAmount,
  type JudgementSnapshot,
} from './work-order.state';
import type { AcceptWorkOrderBody, CompleteWorkOrderBody, CreateWorkOrderBody, JudgeResponsibilityBody, ListWorkOrdersQuery } from './work-order.schemas';

export interface WorkOrderActor {
  readonly actorType: 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT';
  readonly actorId: string;
  readonly roles: readonly string[];
  readonly displayName?: string;
}

export interface CreateWorkOrderContext {
  readonly projectId: string;
  readonly actor: WorkOrderActor;
  readonly body: CreateWorkOrderBody;
  readonly idempotencyKey: string;
  readonly requestId: string;
}

export interface ChangeWorkOrderContext {
  readonly projectId: string;
  readonly workOrderId: string;
  readonly actor: WorkOrderActor;
  readonly body: AcceptWorkOrderBody & CompleteWorkOrderBody;
  readonly idempotencyKey: string;
  readonly requestId: string;
}

export interface JudgeWorkOrderContext {
  readonly projectId: string;
  readonly workOrderId: string;
  readonly actor: WorkOrderActor;
  readonly body: JudgeResponsibilityBody;
  readonly idempotencyKey: string;
  readonly requestId: string;
}

export interface WorkOrderListResult {
  readonly items: WorkOrderSummary[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export interface WorkOrderSummary {
  readonly workOrderId: string;
  readonly orderNo: string;
  readonly status: WorkOrder['status'];
  readonly source: WorkOrder['source'];
  readonly projectId: string;
  readonly buildingId: string;
  readonly roomId: string;
  readonly description: string;
  readonly responsibilityType: WorkOrder['responsibilityType'];
  readonly responsibilityReason: string | null;
  readonly judgedByNameMasked: string | null;
  readonly judgedAt: string | null;
  readonly repairFeeAmount: string | null;
  readonly version: number;
  readonly submittedAt: string;
  readonly acceptedAt: string | null;
  readonly completedAt: string | null;
}

function toSummary(order: WorkOrder): WorkOrderSummary {
  return {
    workOrderId: order.id, orderNo: order.orderNo, status: order.status, source: order.source,
    projectId: order.projectId, buildingId: order.buildingId, roomId: order.roomId,
    description: order.description, responsibilityType: order.responsibilityType,
    responsibilityReason: order.responsibilityReason, judgedByNameMasked: order.judgedByNameMasked,
    judgedAt: order.judgedAt?.toISOString() ?? null,
    repairFeeAmount: order.repairFeeAmount === null ? null : toMoneyStr(order.repairFeeAmount),
    version: order.version, submittedAt: order.submittedAt.toISOString(),
    acceptedAt: order.acceptedAt?.toISOString() ?? null, completedAt: order.completedAt?.toISOString() ?? null,
  };
}

/** RQ-010 报修工单核心服务：三态闭环 + 项目范围校验 + 锁/CAS + 同事务 P-03 审计 + P-02 附件绑定。 */
@Injectable()
export class WorkOrderService {
  private readonly idempotency = new InMemoryIdempotencyStore();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    private readonly audit: AuditLogWriter,
    private readonly binding: FileAssetBindingService,
  ) {}

  async createWorkOrder(ctx: CreateWorkOrderContext): Promise<WorkOrderSummary> {
    const room = await this.prisma.room.findUnique({ where: { id: ctx.body.roomId }, select: { projectId: true, buildingId: true } });
    if (!room || room.projectId !== ctx.projectId) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该项目资源');
    const source = ctx.actor.actorType === 'INTERNAL_STAFF' ? 'INTERNAL_STAFF' : 'WECHAT_TENANT';
    const existing = await this.prisma.workOrder.findFirst({
      where: { projectId: ctx.projectId, submittedByActorType: ctx.actor.actorType, submittedByActorId: ctx.actor.actorId, idempotencyKey: ctx.idempotencyKey },
    });
    if (existing) {
      if (existing.roomId !== ctx.body.roomId || existing.description !== ctx.body.description) {
        throw new DomainHttpException(409, 'CONFLICT', '同一幂等键携带了不同的工单内容或目标参数');
      }
      return toSummary(existing);
    }
    const now = this.clock.now();
    const workOrderId = randomUUID();
    const orderNo = formatWorkOrderNo(now, randomUUID().replace(/-/g, '').slice(0, 8));
    return this.withAdvisoryLock(workOrderId, async (tx) => {
      const created = await tx.workOrder.create({
        data: {
          id: workOrderId, orderNo, source: source as WorkOrder['source'], projectId: ctx.projectId,
          buildingId: room.buildingId, roomId: ctx.body.roomId, contractId: ctx.body.contractId ?? null,
          tenantProfileId: ctx.body.tenantProfileId ?? null, description: ctx.body.description,
          submittedByActorType: ctx.actor.actorType, submittedByActorId: ctx.actor.actorId,
          submittedAt: now, idempotencyKey: ctx.idempotencyKey,
        },
      });
      for (const fileId of ctx.body.reportFileIds ?? []) {
        await this.binding.assertAndBindFile(tx, { fileId, projectId: ctx.projectId, roomId: ctx.body.roomId, expectedBizType: 'REPAIR_PHOTO', bizRefId: workOrderId });
        await tx.workOrderAttachment.create({ data: { workOrderId, projectId: ctx.projectId, fileId, stage: 'REPORT' } });
      }
      await this.audit.record(tx, this.auditEvent(ctx.actor, await this.resolveActorName(ctx.actor), 'repair:create', workOrderId, ctx.projectId, ctx.body.roomId, null, { orderNo, status: 'PENDING_ACCEPTANCE', source }, ctx.requestId, ctx.idempotencyKey, null));
      return toSummary(created);
    });
  }

  async acceptWorkOrder(ctx: ChangeWorkOrderContext): Promise<WorkOrderSummary> {
    const scope = `work_order:accept:${ctx.workOrderId}`;
    const replay = await this.idempotency.find<WorkOrderSummary>(scope, ctx.idempotencyKey);
    if (replay) return replay.result;
    const now = this.clock.now();
    const actorName = await this.resolveActorName(ctx.actor);
    const result = await this.withAdvisoryLock(ctx.workOrderId, async (tx) => {
      const order = await this.requireScopedOrder(tx, ctx.projectId, ctx.workOrderId);
      assertWorkOrderTransition(order.status, 'ACCEPT');
      const updated = await tx.workOrder.updateMany({
        where: { id: ctx.workOrderId, projectId: ctx.projectId, status: 'PENDING_ACCEPTANCE', version: ctx.body.expectedVersion },
        data: { status: 'IN_PROGRESS', acceptedAt: now, version: { increment: 1 } },
      });
      if (updated.count !== 1) throw new DomainHttpException(409, 'CONFLICT', '工单版本冲突，请刷新后重试');
      const next = await this.requireScopedOrder(tx, ctx.projectId, ctx.workOrderId);
      await this.audit.record(tx, this.auditEvent(ctx.actor, actorName, 'repair:accept', ctx.workOrderId, ctx.projectId, next.roomId, { status: order.status }, { status: next.status, acceptedAt: next.acceptedAt?.toISOString() ?? null }, ctx.requestId, ctx.idempotencyKey, null));
      return toSummary(next);
    });
    await this.idempotency.save({ scope, key: ctx.idempotencyKey, result, createdAtMs: now.getTime() });
    return result;
  }

  async completeWorkOrder(ctx: ChangeWorkOrderContext): Promise<WorkOrderSummary> {
    const scope = `work_order:complete:${ctx.workOrderId}`;
    const replay = await this.idempotency.find<WorkOrderSummary>(scope, ctx.idempotencyKey);
    if (replay) return replay.result;
    const now = this.clock.now();
    const actorName = await this.resolveActorName(ctx.actor);
    const result = await this.withAdvisoryLock(ctx.workOrderId, async (tx) => {
      const order = await this.requireScopedOrder(tx, ctx.projectId, ctx.workOrderId);
      assertWorkOrderCompletable(order.status, order.responsibilityType);
      const updated = await tx.workOrder.updateMany({
        where: { id: ctx.workOrderId, projectId: ctx.projectId, status: 'IN_PROGRESS', version: ctx.body.expectedVersion },
        data: { status: 'COMPLETED', completedAt: now, completionNote: ctx.body.completionNote ?? null, version: { increment: 1 } },
      });
      if (updated.count !== 1) throw new DomainHttpException(409, 'CONFLICT', '工单版本冲突，请刷新后重试');
      for (const fileId of ctx.body.completionFileIds ?? []) {
        await this.binding.assertAndBindFile(tx, { fileId, projectId: ctx.projectId, roomId: order.roomId, expectedBizType: 'REPAIR_PHOTO', bizRefId: ctx.workOrderId });
        await tx.workOrderAttachment.create({ data: { workOrderId: ctx.workOrderId, projectId: ctx.projectId, fileId, stage: 'COMPLETION' } });
      }
      const next = await this.requireScopedOrder(tx, ctx.projectId, ctx.workOrderId);
      await this.audit.record(tx, this.auditEvent(ctx.actor, actorName, 'repair:complete', ctx.workOrderId, ctx.projectId, next.roomId, { status: order.status }, { status: next.status, completedAt: next.completedAt?.toISOString() ?? null, completionNote: next.completionNote ?? null }, ctx.requestId, ctx.idempotencyKey, null));
      return toSummary(next);
    });
    await this.idempotency.save({ scope, key: ctx.idempotencyKey, result, createdAtMs: now.getTime() });
    return result;
  }

  async judgeWorkOrder(ctx: JudgeWorkOrderContext): Promise<WorkOrderSummary> {
    const scope = `work_order:judge:${ctx.workOrderId}`;
    const replay = await this.idempotency.find<WorkOrderSummary>(scope, ctx.idempotencyKey);
    if (replay) return replay.result;
    const now = this.clock.now();
    const actorName = await this.resolveActorName(ctx.actor);
    const judgedByNameMasked = maskName(actorName);
    const fee = normalizeRepairFeeAmount(ctx.body.repairFeeAmount);
    const next: JudgementSnapshot = { responsibilityType: ctx.body.responsibilityType, responsibilityReason: ctx.body.responsibilityReason, repairFeeAmount: fee };
    const result = await this.withAdvisoryLock(ctx.workOrderId, async (tx) => {
      const order = await this.requireScopedOrder(tx, ctx.projectId, ctx.workOrderId);
      assertJudgementAllowed(order.status);
      if (order.responsibilityType !== null) {
        assertJudgementConsistent(
          { responsibilityType: order.responsibilityType, responsibilityReason: order.responsibilityReason ?? '', repairFeeAmount: order.repairFeeAmount === null ? null : toMoneyStr(order.repairFeeAmount) },
          next,
        );
        return toSummary(order);
      }
      const updated = await tx.workOrder.updateMany({
        where: { id: ctx.workOrderId, projectId: ctx.projectId, status: 'IN_PROGRESS', version: ctx.body.expectedVersion },
        data: {
          responsibilityType: ctx.body.responsibilityType,
          responsibilityReason: ctx.body.responsibilityReason,
          judgedByActorType: ctx.actor.actorType,
          judgedByActorId: ctx.actor.actorId,
          judgedByNameMasked,
          judgedAt: now,
          repairFeeAmount: fee,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) throw new DomainHttpException(409, 'CONFLICT', '工单版本冲突，请刷新后重试');
      const after = await this.requireScopedOrder(tx, ctx.projectId, ctx.workOrderId);
      await this.audit.record(tx, this.auditEvent(ctx.actor, actorName, 'repair:judge_responsibility', ctx.workOrderId, ctx.projectId, after.roomId, { status: order.status }, { status: after.status, responsibilityType: after.responsibilityType, responsibilityReason: after.responsibilityReason, repairFeeAmount: fee, judgedByNameMasked, judgedAt: now.toISOString() }, ctx.requestId, ctx.idempotencyKey, ctx.body.responsibilityReason));
      return toSummary(after);
    });
    await this.idempotency.save({ scope, key: ctx.idempotencyKey, result, createdAtMs: now.getTime() });
    return result;
  }

  async getWorkOrder(projectId: string, workOrderId: string): Promise<WorkOrderSummary> {
    const order = await this.prisma.workOrder.findFirst({ where: { id: workOrderId, projectId } });
    if (!order) throw new DomainHttpException(404, 'WORK_ORDER_NOT_FOUND', '工单不存在');
    return toSummary(order);
  }

  async listWorkOrders(projectId: string, query: ListWorkOrdersQuery): Promise<WorkOrderListResult> {
    const where: Prisma.WorkOrderWhereInput = { projectId, ...(query.status ? { status: query.status } : {}) };
    const [orders, total] = await this.prisma.$transaction([
      this.prisma.workOrder.findMany({ where, orderBy: { submittedAt: 'desc' }, skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
      this.prisma.workOrder.count({ where }),
    ]);
    return { items: orders.map(toSummary), total, page: query.page, pageSize: query.pageSize };
  }

  private async requireScopedOrder(tx: Prisma.TransactionClient, projectId: string, workOrderId: string): Promise<WorkOrder> {
    const order = await tx.workOrder.findFirst({ where: { id: workOrderId, projectId } });
    if (!order) throw new DomainHttpException(404, 'WORK_ORDER_NOT_FOUND', '工单不存在');
    return order;
  }

  private async resolveActorName(actor: WorkOrderActor): Promise<string> {
    if (actor.actorType !== 'INTERNAL_STAFF') return actor.displayName ?? '';
    const staff = await this.prisma.staffAccount.findUnique({ where: { id: actor.actorId }, select: { nameCipher: true } });
    return staff ? decryptPii(staff.nameCipher) : '';
  }

  private auditEvent(actor: WorkOrderActor, actorName: string, actionCode: string, workOrderId: string, projectId: string, roomId: string, beforeSnapshot: Record<string, unknown> | null, afterSnapshot: Record<string, unknown>, requestId: string, idempotencyKey: string, reason: string | null): AuditEventInput {
    return {
      actor: { actorType: actor.actorType, actorId: actor.actorId, actorName, actorRoles: [...actor.roles] },
      actionCode, resourceType: 'REPAIR', resourceId: workOrderId, projectId, roomId,
      beforeSnapshot, afterSnapshot, money: null, requestId, idempotencyKey, outcome: 'SUCCESS', reason,
    };
  }

  private withAdvisoryLock<T>(workOrderId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(PG_ADVISORY_XACT_LOCK_SQL, 'work_order', workOrderId);
      return work(tx);
    });
  }
}
