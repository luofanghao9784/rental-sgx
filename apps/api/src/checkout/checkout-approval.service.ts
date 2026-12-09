import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { maskName } from '@sgx/domain-rules/masking';
import { AuditLogWriter } from '../audit/audit-log.writer';
import type { InternalActorContext } from '../auth/auth.constants';
import {
  PgAdvisoryLockAdapter, assertCasUpdated, executeGuardedWrite,
  type IdempotencyStorePort, type PrismaLikeClient,
} from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { assertProjectVisible, auditActorFields, requireInternalActor } from '../room-lifecycle/room-lifecycle.contract-lifecycle';
import { planApprovalAction, type CheckoutApprovalAction } from './checkout-approval';
import type { CheckoutApprovalBody } from './checkout.schemas';
import { CHECKOUT_IDEMPOTENCY_STORE } from './checkout-write.service';

const APPROVAL_ORDER_SELECT = {
  id: true, projectId: true, roomId: true, contractId: true, status: true, currentApprovalNode: true, version: true,
} as const satisfies Prisma.CheckoutOrderSelect;

const APPROVAL_NODE_SELECT = { id: true, nodeOrder: true, roleCode: true, status: true, version: true } as const satisfies Prisma.CheckoutApprovalNodeSelect;

interface IdempotentResult<T> { fingerprint: string; value: T }

export interface CheckoutApprovalPayload {
  checkoutId: string; action: CheckoutApprovalAction; nodeOrder: number;
  nodeStatus: 'APPROVED' | 'REJECTED' | null;
  checkoutStatus: 'IN_APPROVAL' | 'APPROVED' | 'REJECTED';
  currentApprovalNode: number; version: number;
}

function mapApprovalLogError(error: unknown): Error {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    return new DomainHttpException(409, 'APPROVAL_ALREADY_SIGNED', '该审批操作已提交，请刷新后重试');
  }
  return error instanceof Error ? error : new DomainHttpException(400, 'VALIDATION_ERROR', '审批提交失败');
}

@Injectable()
export class CheckoutApprovalService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditWriter: AuditLogWriter,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Inject(CHECKOUT_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }

  async submitApproval(
    checkoutId: string,
    input: CheckoutApprovalBody,
    idempotencyKey: string,
    actorInput: InternalActorContext | undefined,
    requestId: string,
  ): Promise<CheckoutApprovalPayload> {
    const actor = requireInternalActor(actorInput);
    const order = await this.prisma.checkoutOrder.findUnique({ where: { id: checkoutId }, select: APPROVAL_ORDER_SELECT });
    if (!order) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该项目合同');
    assertProjectVisible(actor, order.projectId);
    const expectedFingerprint = JSON.stringify({ kind: 'checkout:approval', checkoutId, ...input });
    const result = await executeGuardedWrite<IdempotentResult<CheckoutApprovalPayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: [{ namespace: 'checkout', resourceId: checkoutId }],
      idempotencyScope: 'checkout:approval',
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => {
        const client = tx.client;
        const current = await client.checkoutOrder.findUnique({ where: { id: checkoutId }, select: APPROVAL_ORDER_SELECT });
        if (!current) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该项目合同');
        const isResubmit = input.action === 'RESUBMIT';
        if (!isResubmit && current.status !== 'IN_APPROVAL') {
          throw new DomainHttpException(409, 'CONFLICT', '退租单当前状态不允许审批');
        }
        if (isResubmit && current.status !== 'REJECTED') {
          throw new DomainHttpException(409, 'CONFLICT', '退租单当前状态不允许重新提交');
        }
        const node = await client.checkoutApprovalNode.findUnique({
          where: { checkoutId_nodeOrder: { checkoutId, nodeOrder: current.currentApprovalNode ?? 0 } },
          select: APPROVAL_NODE_SELECT,
        });
        if (!node) throw new DomainHttpException(409, 'CONFLICT', '退租单审批节点状态异常');
        const plan = planApprovalAction({
          status: current.status,
          currentApprovalNode: current.currentApprovalNode,
          nodeStatus: node.status,
          action: input.action,
          comment: input.comment,
          roles: actor.roles,
        });
        const actedAt = this.clock.now();
        const comment = input.comment?.trim() ?? '';
        if (isResubmit) {
          await client.checkoutApprovalNode.updateMany({
            where: { checkoutId, nodeOrder: { gte: plan.resetRejectedFromNodeOrder ?? plan.nodeOrder }, status: 'REJECTED' },
            data: { status: 'PENDING', actorId: null, actorNameMasked: null, comment: null, actedAt: null, version: { increment: 1 } },
          });
        } else {
          const signed = await client.checkoutApprovalNode.updateMany({
            where: { id: node.id, status: 'PENDING' },
            data: {
              status: plan.nodeDecision ?? 'PENDING', actorId: actor.staffId, actorNameMasked: maskName(actor.staffId),
              comment: comment.length > 0 ? comment : null, actedAt, version: { increment: 1 },
            },
          });
          if (signed.count === 0) throw new DomainHttpException(409, 'APPROVAL_ALREADY_SIGNED', '当前审批节点已签批');
        }
        if (plan.resetNodeOrder !== null) {
          await client.checkoutApprovalNode.updateMany({
            where: { checkoutId, nodeOrder: plan.resetNodeOrder },
            data: { status: 'PENDING', actorId: null, actorNameMasked: null, comment: null, actedAt: null, version: { increment: 1 } },
          });
        }
        try {
          await client.checkoutApprovalLog.create({
            data: {
              projectId: current.projectId, checkoutId, nodeOrder: plan.nodeOrder, action: input.action,
              actorId: actor.staffId, actorNameMasked: maskName(actor.staffId), comment, idempotencyKey: key, occurredAt: actedAt,
            },
          });
        } catch (error) {
          throw mapApprovalLogError(error);
        }
        const bumped = await client.checkoutOrder.updateMany({
          where: { id: checkoutId, version: input.expectedVersion },
          data: { status: plan.checkoutStatus, currentApprovalNode: plan.nextCurrentApprovalNode, version: { increment: 1 } },
        });
        assertCasUpdated(bumped.count, input.expectedVersion, '退租单');
        await this.auditWriter.record(client, {
          actor: auditActorFields(actor),
          actionCode: plan.auditAction,
          resourceType: 'CHECKOUT',
          resourceId: checkoutId,
          projectId: current.projectId,
          roomId: current.roomId,
          beforeSnapshot: { status: current.status, currentApprovalNode: current.currentApprovalNode, nodeStatus: node.status, version: current.version },
          afterSnapshot: {
            status: plan.checkoutStatus, currentApprovalNode: plan.nextCurrentApprovalNode, nodeOrder: plan.nodeOrder,
            nodeStatus: plan.nodeDecision, resetNodeOrder: plan.resetNodeOrder, comment,
          },
          money: null,
          requestId,
          idempotencyKey: key,
          outcome: 'SUCCESS',
        });
        const payload: CheckoutApprovalPayload = {
          checkoutId,
          action: input.action,
          nodeOrder: plan.nodeOrder,
          nodeStatus: plan.nodeDecision,
          checkoutStatus: plan.checkoutStatus,
          currentApprovalNode: plan.nextCurrentApprovalNode,
          version: input.expectedVersion + 1,
        };
        return { fingerprint: expectedFingerprint, value: payload };
      },
    });
    if (result.fingerprint !== expectedFingerprint) {
      throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一 Idempotency-Key 不允许提交不同载荷');
    }
    return result.value;
  }
}