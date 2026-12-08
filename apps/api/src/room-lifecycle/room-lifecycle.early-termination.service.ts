import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { maskName } from '@sgx/domain-rules/masking';
import { evaluateEarlyTermination, transitionRoomStatus, type RoomStatus } from '@sgx/domain-rules/room-lifecycle';
import { AuditLogWriter } from '../audit/audit-log.writer';
import type { InternalActorContext } from '../auth/auth.constants';
import { PgAdvisoryLockAdapter, assertCasUpdated, assertExpectedVersion, executeGuardedWrite, type IdempotencyStorePort, type PrismaLikeClient } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import {
  CONTRACT_LIFECYCLE_SELECT, assertOperationAllowed, assertProjectVisible, auditActorFields, requireInternalActor,
  toDbDate, toIsoDate, type ContractSnapshot, type EarlyTerminationPayload,
} from './room-lifecycle.contract-lifecycle';
import { CHECKOUT_TRIGGER_PORT, type CheckoutTriggerPort } from './room-lifecycle.contract.ports';
import type { EarlyTerminationInput } from './room-lifecycle.contract.schemas';
import { throwRoomLifecycleException } from './room-lifecycle.errors';
import { ROOM_LIFECYCLE_IDEMPOTENCY_STORE } from './room-lifecycle.status.service';

const TERMINATION_ROOM_SELECT = {
  id: true, projectId: true, status: true, version: true, readiness: true, roomNumber: true,
  roomPricing: { select: { unitPrice: true } },
} as const satisfies Prisma.RoomSelect;

const TRIGGER_RECORD_SELECT = {
  id: true, contractId: true, roomId: true, applyDate: true, expectedDate: true, noticeDays: true,
  earlyTermination: true, settlementBranch: true, houseIssueReason: true, amountPendingConfirm: true,
  version: true, createdAt: true,
} as const satisfies Prisma.CheckoutTriggerRecordSelect;

interface IdempotentResult<T> { fingerprint: string; value: T; }

@Injectable()
export class RoomLifecycleEarlyTerminationService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditWriter: AuditLogWriter,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Inject(ROOM_LIFECYCLE_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
    @Inject(CHECKOUT_TRIGGER_PORT) private readonly checkoutTrigger: CheckoutTriggerPort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }

  /** RQ-004 §6.1 / §4.3-6：POST /contracts/:contractId/early-termination，单房锁 + CAS + 触发记录 + 同事务审计。 */
  async earlyTermination(
    contractId: string,
    input: EarlyTerminationInput,
    idempotencyKey: string | undefined,
    actorInput: InternalActorContext | undefined,
    requestId: string,
  ): Promise<EarlyTerminationPayload> {
    const actor = requireInternalActor(actorInput);
    assertOperationAllowed('checkout:initiate', actor);
    const lookup = await this.prisma.contract.findUnique({ where: { id: contractId }, select: { projectId: true, roomId: true } });
    if (!lookup) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该合同');
    assertProjectVisible(actor, lookup.projectId);
    const expectedFingerprint = JSON.stringify({ kind: 'contract:early_termination', contractId, ...input });
    const result = await executeGuardedWrite<IdempotentResult<EarlyTerminationPayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: [{ namespace: 'room', resourceId: lookup.roomId }],
      idempotencyScope: 'room-lifecycle:early-termination',
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => {
        const client = tx.client;
        const contract = await client.contract.findUnique({ where: { id: contractId }, select: CONTRACT_LIFECYCLE_SELECT });
        if (!contract) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该合同');
        assertProjectVisible(actor, contract.projectId);
        if (contract.status !== 'ACTIVE') throw new DomainHttpException(409, 'CONTRACT_TERMINATED', '合同当前状态 ' + contract.status + ' 不允许发起提前退租');
        const room = await client.room.findUnique({ where: { id: contract.roomId }, select: TERMINATION_ROOM_SELECT });
        if (!room || room.projectId !== contract.projectId) throw new DomainHttpException(409, 'CONFLICT', '合同关联房间与项目不一致');
        assertExpectedVersion(input.expectedContractVersion, contract.version, '合同');
        assertExpectedVersion(input.expectedRoomVersion, room.version, '房间');
        const evaluation = this.evaluateTermination(contract, room, input);
        const occurredAt = this.clock.now();
        const trigger = await client.checkoutTriggerRecord.create({
          data: {
            projectId: contract.projectId, contractId: contract.id, roomId: room.id,
            applyDate: toDbDate(evaluation.applyDate), expectedDate: toDbDate(input.expectedDate),
            noticeDays: evaluation.noticeDays, earlyTermination: evaluation.earlyTermination,
            settlementBranch: evaluation.settlementBranch, houseIssueReason: evaluation.houseIssueReason,
            amountPendingConfirm: evaluation.amountPendingConfirm,
            triggeredByActorType: 'INTERNAL_STAFF', triggeredByActorId: actor.staffId, version: 0,
          },
          select: TRIGGER_RECORD_SELECT,
        });
        const roomVersion = input.expectedRoomVersion + 1;
        const roomCas = await client.room.updateMany({
          where: { id: room.id, version: input.expectedRoomVersion },
          data: { status: evaluation.nextRoomStatus, version: { increment: 1 } },
        });
        assertCasUpdated(roomCas.count, input.expectedRoomVersion, '房间');
        const history = await client.roomStatusHistory.create({
          data: {
            projectId: contract.projectId, roomId: room.id,
            fromStatus: room.status as RoomStatus, toStatus: evaluation.nextRoomStatus, eventType: evaluation.roomStatusEvent,
            contractId: contract.id, checkoutId: trigger.id,
            actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorNameMasked: maskName(actor.staffId),
            reason: input.reason, idempotencyKey: key, occurredAt,
          },
        });
        await this.auditWriter.record(client, {
          actor: auditActorFields(actor),
          actionCode: 'checkout:early_terminate_trigger',
          resourceType: 'CONTRACT',
          resourceId: contract.id,
          projectId: contract.projectId,
          roomId: room.id,
          beforeSnapshot: { contractStatus: contract.status, roomStatus: room.status, roomVersion: room.version },
          afterSnapshot: { triggerRecordId: trigger.id, settlementBranch: evaluation.settlementBranch, earlyTermination: evaluation.earlyTermination, amountPendingConfirm: evaluation.amountPendingConfirm },
          money: null,
          requestId,
          idempotencyKey: key,
          outcome: 'SUCCESS',
          reason: input.reason,
        });
        await this.auditWriter.record(client, {
          actor: auditActorFields(actor),
          actionCode: 'room:status_change',
          resourceType: 'ROOM',
          resourceId: room.id,
          projectId: contract.projectId,
          roomId: room.id,
          beforeSnapshot: { status: room.status, version: room.version },
          afterSnapshot: { status: evaluation.nextRoomStatus, version: roomVersion, historyId: history.id },
          money: null,
          requestId,
          idempotencyKey: key,
          outcome: 'SUCCESS',
          reason: '提前退租触发，房间转退租中',
        });
        await this.checkoutTrigger.notifyEarlyTermination({
          projectId: contract.projectId, contractId: contract.id, roomId: room.id, triggerRecordId: trigger.id,
        });
        const value: EarlyTerminationPayload = {
          trigger: {
            triggerRecordId: trigger.id,
            contractId: trigger.contractId,
            roomId: trigger.roomId,
            applyDate: toIsoDate(trigger.applyDate),
            expectedDate: toIsoDate(trigger.expectedDate),
            noticeDays: trigger.noticeDays,
            earlyTermination: trigger.earlyTermination,
            settlementBranch: trigger.settlementBranch,
            houseIssueReason: trigger.houseIssueReason,
            amountPendingConfirm: trigger.amountPendingConfirm,
            pendingConfirmLabel: evaluation.pendingConfirmLabel,
            version: trigger.version,
            createdAt: trigger.createdAt.toISOString(),
          },
          warningMessage: evaluation.warningMessage,
          roomStatus: evaluation.nextRoomStatus,
          roomVersion,
        };
        return { fingerprint: expectedFingerprint, value };
      },
    });
    if (result.fingerprint !== expectedFingerprint) {
      throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一 Idempotency-Key 不允许提交不同载荷');
    }
    return result.value;
  }

  private evaluateTermination(
    contract: ContractSnapshot,
    room: { status: string; readiness: boolean; roomPricing: { unitPrice: unknown } | null },
    input: EarlyTerminationInput,
  ) {
    const houseIssueReason = (input.houseIssueReason ?? '').trim();
    const reasonType = houseIssueReason ? 'HOUSE_ISSUE' : 'TENANT_REASON';
    try {
      const evaluation = evaluateEarlyTermination({
        contractEndDate: toIsoDate(contract.endDate), reasonType, houseIssueReason: houseIssueReason || undefined,
      }, this.clock);
      const transition = transitionRoomStatus({
        fromStatus: room.status as RoomStatus, event: 'EARLY_TERMINATE',
        furnitureConfigured: room.readiness, priced: room.roomPricing?.unitPrice != null,
      });
      return { ...evaluation, houseIssueReason: houseIssueReason || null, nextRoomStatus: transition.toStatus };
    } catch (error) {
      return throwRoomLifecycleException(error);
    }
  }
}
