import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { maskName } from '@sgx/domain-rules/masking';
import { transitionRoomStatus, type RoomStatus, type RoomStatusEvent } from '@sgx/domain-rules/room-lifecycle';
import { AuditLogWriter } from '../audit/audit-log.writer';
import type { InternalActorContext } from '../auth/auth.constants';
import { FAIL_CLOSED_MULTI_ROLE_STRATEGY } from '../auth/permission-matrix';
import { PgAdvisoryLockAdapter, assertCasUpdated, assertExpectedVersion, executeGuardedWrite, type IdempotencyStorePort, type PrismaLikeClient } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { throwRoomLifecycleException } from './room-lifecycle.errors';
import { evaluateTbdRoomLifecyclePermission } from './room-lifecycle.permissions';
import { CHECKOUT_SETTLEMENT_READ_PORT, type CheckoutSettlementReadPort } from './room-lifecycle.ports';
import type { StatusTransitionInput } from './room-lifecycle.schemas';

/** 幂等记录存储注入令牌：当前 main 无持久化幂等表，先与 property 模块一致用进程内存储（见 PR「风险与回滚」）。 */
export const ROOM_LIFECYCLE_IDEMPOTENCY_STORE = Symbol('sgx:room-lifecycle:idempotencyStore');

interface IdempotentResult<T> { fingerprint: string; value: T; }

interface RoomSnapshot {
  id: string;
  projectId: string;
  status: string;
  version: number;
  readiness: boolean;
  roomPricing: { unitPrice: unknown } | null;
}

export interface StatusTransitionPayload {
  roomId: string;
  from: RoomStatus;
  to: RoomStatus;
  status: RoomStatus;
  eventType: RoomStatusEvent;
  version: number;
  occurredAt: string;
}

export interface StatusHistoryPayload {
  from: RoomStatus;
  to: RoomStatus;
  eventType: string;
  actor: { actorType: string; actorId: string; nameMasked: string };
  reason: string;
  at: string;
}

// 幂等指纹只做「同一 Idempotency-Key 的载荷是否一致」的相等比较，无需密码学摘要。
const fingerprint = (payload: unknown): string => JSON.stringify(payload);

function requireActor(actor: InternalActorContext | undefined): InternalActorContext {
  if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
  return actor;
}

function assertStatusTransitionAllowed(actor: InternalActorContext): void {
  if (evaluateTbdRoomLifecyclePermission('room:status_transition', actor.roles, FAIL_CLOSED_MULTI_ROLE_STRATEGY) !== 'ALLOW') {
    throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前角色无权执行房态流转');
  }
}

function assertProjectVisible(actor: InternalActorContext, projectId: string): void {
  // 跨项目与不存在统一 403（RQ-004 §6.2：禁止用 404 暴露房间存在性）。
  if (actor.projectScope.mode === 'ALL_PROJECTS' || actor.projectScope.projectIds.includes(projectId)) return;
  throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该项目房间');
}

@Injectable()
export class RoomLifecycleStatusService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditWriter: AuditLogWriter,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Inject(ROOM_LIFECYCLE_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
    @Inject(CHECKOUT_SETTLEMENT_READ_PORT) private readonly checkoutSettlement: CheckoutSettlementReadPort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }

  /** RQ-004 §6.1：POST /rooms/:roomId/status-transitions，共锁 room + version CAS + 同事务审计。 */
  async transitionStatus(
    roomId: string,
    input: StatusTransitionInput,
    idempotencyKey: string | undefined,
    actorInput: InternalActorContext | undefined,
    requestId: string,
  ): Promise<StatusTransitionPayload> {
    const actor = requireActor(actorInput);
    assertStatusTransitionAllowed(actor);
    const expectedFingerprint = fingerprint({ kind: 'room:status_transition', roomId, ...input });
    const result = await executeGuardedWrite<IdempotentResult<StatusTransitionPayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'room', resourceId: roomId },
      idempotencyScope: 'room-lifecycle:status-transition',
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => {
        const room = await tx.client.room.findUnique({
          where: { id: roomId },
          select: { id: true, projectId: true, status: true, version: true, readiness: true, roomPricing: { select: { unitPrice: true } } },
        });
        if (!room) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该房间');
        assertProjectVisible(actor, room.projectId);
        assertExpectedVersion(input.expectedVersion, room.version, '房间');
        const transition = await this.resolveTransition(room, input);
        const occurredAt = this.clock.now();
        const version = input.expectedVersion + 1;
        const cas = await tx.client.room.updateMany({
          where: { id: roomId, version: input.expectedVersion },
          data: { status: transition.toStatus, version: { increment: 1 } },
        });
        assertCasUpdated(cas.count, input.expectedVersion, '房间');
        const history = await tx.client.roomStatusHistory.create({
          data: {
            projectId: room.projectId,
            roomId,
            fromStatus: transition.fromStatus,
            toStatus: transition.toStatus,
            eventType: input.eventType,
            contractId: input.contractId ?? null,
            checkoutId: input.checkoutId ?? null,
            actorType: 'INTERNAL_STAFF',
            actorId: actor.staffId,
            actorNameMasked: maskName(actor.staffId),
            reason: input.reason,
            idempotencyKey: key,
            occurredAt,
          },
        });
        const value: StatusTransitionPayload = {
          roomId,
          from: transition.fromStatus,
          to: transition.toStatus,
          status: transition.toStatus,
          eventType: input.eventType,
          version,
          occurredAt: occurredAt.toISOString(),
        };
        await this.auditWriter.record(tx.client, {
          actor: { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles },
          actionCode: 'room:status_change',
          resourceType: 'ROOM',
          resourceId: roomId,
          projectId: room.projectId,
          roomId,
          beforeSnapshot: { status: room.status, version: room.version },
          afterSnapshot: { status: transition.toStatus, version, historyId: history.id },
          money: null,
          requestId,
          idempotencyKey: key,
          outcome: 'SUCCESS',
          reason: input.reason,
        });
        return { fingerprint: expectedFingerprint, value };
      },
    });
    if (result.fingerprint !== expectedFingerprint) {
      throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一 Idempotency-Key 不允许提交不同载荷');
    }
    return result.value;
  }

  /** RQ-004 §6.1：GET /rooms/:roomId/status-history，按 occurredAt 升序返回可回放历史。 */
  async listStatusHistory(roomId: string, actorInput: InternalActorContext | undefined): Promise<StatusHistoryPayload[]> {
    const actor = requireActor(actorInput);
    const room = await this.prisma.room.findUnique({ where: { id: roomId }, select: { projectId: true } });
    if (!room) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该房间');
    assertProjectVisible(actor, room.projectId);
    const rows = await this.prisma.roomStatusHistory.findMany({
      where: { roomId },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      select: {
        fromStatus: true, toStatus: true, eventType: true,
        actorType: true, actorId: true, actorNameMasked: true, reason: true, occurredAt: true,
      },
    });
    return rows.map((row) => ({
      from: row.fromStatus as RoomStatus,
      to: row.toStatus as RoomStatus,
      eventType: row.eventType,
      actor: { actorType: row.actorType, actorId: row.actorId, nameMasked: row.actorNameMasked },
      reason: row.reason,
      at: row.occurredAt.toISOString(),
    }));
  }

  private async resolveTransition(room: RoomSnapshot, input: StatusTransitionInput) {
    let checkoutApprovedAndSettled: boolean | undefined;
    if (input.eventType === 'COMPLETE_CHECKOUT') {
      if (!input.checkoutId) throw new DomainHttpException(409, 'ROOM_STATUS_TRANSITION_INVALID', '退租单未完成审批与结算，禁止直回可租');
      checkoutApprovedAndSettled = await this.checkoutSettlement.isApprovedAndSettled({ projectId: room.projectId, roomId: room.id, checkoutId: input.checkoutId });
    }
    try {
      return transitionRoomStatus({
        fromStatus: room.status as RoomStatus,
        event: input.eventType as RoomStatusEvent,
        furnitureConfigured: room.readiness,
        priced: room.roomPricing?.unitPrice != null,
        checkoutApprovedAndSettled,
      });
    } catch (error) {
      return throwRoomLifecycleException(error);
    }
  }
}
