import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { maskName } from '@sgx/domain-rules/masking';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { evaluateContractRenewal } from '@sgx/domain-rules/room-lifecycle';
import { AuditLogWriter } from '../audit/audit-log.writer';
import type { InternalActorContext } from '../auth/auth.constants';
import { PgAdvisoryLockAdapter, assertCasUpdated, assertExpectedVersion, executeGuardedWrite, type IdempotencyStorePort, type PrismaLikeClient } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import {
  CONTRACT_LIFECYCLE_SELECT,
  RENEWAL_TERM_MONTHS,
  assertContractRenewable,
  assertOperationAllowed,
  assertProjectVisible,
  assertUnitPriceUnchanged,
  auditActorFields,
  nextRenewalContractNo,
  requireInternalActor,
  resolveRenewalRoomTransition,
  toDbDate,
  toIsoDate,
  type ContractRenewalPayload,
  type ContractSnapshot,
} from './room-lifecycle.contract-lifecycle';
import { DEPOSIT_REFUND_READ_PORT, type DepositRefundReadPort } from './room-lifecycle.contract.ports';
import type { ContractRenewalInput } from './room-lifecycle.contract.schemas';
import { throwRoomLifecycleException } from './room-lifecycle.errors';
import { ROOM_LIFECYCLE_IDEMPOTENCY_STORE } from './room-lifecycle.status.service';

const RENEWAL_ROOM_SELECT = {
  id: true, projectId: true, status: true, version: true, readiness: true,
  roomPricing: { select: { unitPrice: true } },
} as const satisfies Prisma.RoomSelect;

interface IdempotentResult<T> { fingerprint: string; value: T; }

@Injectable()
export class RoomLifecycleRenewalService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditWriter: AuditLogWriter,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Inject(ROOM_LIFECYCLE_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
    @Inject(DEPOSIT_REFUND_READ_PORT) private readonly depositRefund: DepositRefundReadPort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }

  /** RQ-004 §6.1：POST /contracts/:contractId/renew，共锁 room + 合同/房间双 CAS + 同事务审计。 */
  async renewContract(
    contractId: string,
    input: ContractRenewalInput,
    idempotencyKey: string | undefined,
    actorInput: InternalActorContext | undefined,
    requestId: string,
  ): Promise<ContractRenewalPayload> {
    const actor = requireInternalActor(actorInput);
    assertOperationAllowed('contract:renew', actor);
    const lookup = await this.prisma.contract.findUnique({ where: { id: contractId }, select: { projectId: true, roomId: true } });
    if (!lookup) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该合同');
    assertProjectVisible(actor, lookup.projectId);
    const expectedFingerprint = JSON.stringify({ kind: 'contract:renew', contractId, ...input });
    const result = await executeGuardedWrite<IdempotentResult<ContractRenewalPayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'room', resourceId: lookup.roomId },
      idempotencyScope: 'room-lifecycle:contract-renew',
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => {
        const client = tx.client;
        const contract = await client.contract.findUnique({ where: { id: contractId }, select: CONTRACT_LIFECYCLE_SELECT });
        if (!contract) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该合同');
        assertProjectVisible(actor, contract.projectId);
        const room = await client.room.findUnique({ where: { id: contract.roomId }, select: RENEWAL_ROOM_SELECT });
        if (!room || room.projectId !== contract.projectId) throw new DomainHttpException(409, 'CONFLICT', '合同关联房间与项目不一致');
        assertExpectedVersion(input.expectedContractVersion, contract.version, '合同');
        assertExpectedVersion(input.expectedRoomVersion, room.version, '房间');
        assertContractRenewable(contract);
        assertUnitPriceUnchanged(contract, input.newUnitPrice);
        const depositRefunded = await this.depositRefund.isDepositRefunded({ contractId: contract.id, projectId: contract.projectId });
        const renewal = this.evaluateRenewal(contract, depositRefunded, input.newMonthlyRent);
        const roomTransition = resolveRenewalRoomTransition(room);
        const occurredAt = this.clock.now();
        const signDate = input.signDate ?? this.clock.todayIso();
        const childCount = await client.contract.count({ where: { parentContractId: contract.id } });
        const contractCas = await client.contract.updateMany({
          where: { id: contract.id, version: input.expectedContractVersion },
          data: { status: 'RENEWED', version: { increment: 1 } },
        });
        assertCasUpdated(contractCas.count, input.expectedContractVersion, '合同');
        // 同房活跃合同存在部分唯一索引（contracts_active_room_id_key），须先把旧合同转 RENEWED 再插入新 ACTIVE 合同
        const renewed = await client.contract.create({
          data: {
            contractNo: nextRenewalContractNo(contract.contractNo, childCount),
            projectId: contract.projectId,
            roomId: contract.roomId,
            tenantRefId: contract.tenantRefId,
            entrustPartyId: contract.entrustPartyId,
            leaseMode: contract.leaseMode,
            enterpriseName: contract.enterpriseName,
            lessorNameSnapshot: contract.lessorNameSnapshot,
            signDate: toDbDate(signDate),
            startDate: toDbDate(renewal.newStartDate),
            endDate: toDbDate(renewal.newEndDate),
            monthlyRent: renewal.monthlyRent,
            unitPrice: contract.unitPrice,
            leaseTermMonths: RENEWAL_TERM_MONTHS,
            paymentMethod: contract.paymentMethod,
            payAheadDays: contract.payAheadDays,
            depositAmount: renewal.transferredDepositAmount,
            overdueDailyRate: contract.overdueDailyRate,
            terminationOverdueDays: contract.terminationOverdueDays,
            depositRefundDays: contract.depositRefundDays,
            roundPartialMonthUp: contract.roundPartialMonthUp,
            parameterConfigVersion: contract.parameterConfigVersion,
            parentContractId: contract.id,
            status: 'ACTIVE',
          },
          select: { id: true, contractNo: true, startDate: true, endDate: true, monthlyRent: true, unitPrice: true, depositAmount: true },
        });
        const roomVersion = input.expectedRoomVersion + 1;
        const roomCas = await client.room.updateMany({
          where: { id: room.id, version: input.expectedRoomVersion },
          data: { status: roomTransition.toStatus, version: { increment: 1 } },
        });
        assertCasUpdated(roomCas.count, input.expectedRoomVersion, '房间');
        const history = await client.roomStatusHistory.create({
          data: {
            projectId: contract.projectId, roomId: room.id,
            fromStatus: roomTransition.fromStatus, toStatus: roomTransition.toStatus, eventType: 'RENEW',
            contractId: renewed.id, checkoutId: null,
            actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorNameMasked: maskName(actor.staffId),
            reason: '续租发起', idempotencyKey: key, occurredAt,
          },
        });
        await client.contractLifecycleLog.create({
          data: {
            projectId: contract.projectId, contractId: contract.id,
            action: 'RENEW', fromStatus: 'ACTIVE', toStatus: 'RENEWED', targetContractId: renewed.id,
            reason: '续租发起', idempotencyKey: key,
            actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorNameMasked: maskName(actor.staffId), occurredAt,
          },
        });
        await this.auditWriter.record(client, {
          actor: auditActorFields(actor),
          actionCode: 'contract:renew',
          resourceType: 'CONTRACT',
          resourceId: contract.id,
          projectId: contract.projectId,
          roomId: room.id,
          beforeSnapshot: { status: contract.status, version: contract.version, monthlyRent: toMoneyStr(contract.monthlyRent), depositAmount: toMoneyStr(contract.depositAmount) },
          afterSnapshot: { status: 'RENEWED', version: input.expectedContractVersion + 1, renewedContractId: renewed.id, renewedContractNo: renewed.contractNo, startDate: renewal.newStartDate, endDate: renewal.newEndDate },
          money: { amountBefore: toMoneyStr(contract.depositAmount), amountAfter: renewal.transferredDepositAmount },
          requestId,
          idempotencyKey: key,
          outcome: 'SUCCESS',
          reason: '续租免重审，原押金直接转入新合同',
        });
        await this.auditWriter.record(client, {
          actor: auditActorFields(actor),
          actionCode: 'room:status_change',
          resourceType: 'ROOM',
          resourceId: room.id,
          projectId: contract.projectId,
          roomId: room.id,
          beforeSnapshot: { status: room.status, version: room.version },
          afterSnapshot: { status: roomTransition.toStatus, version: roomVersion, historyId: history.id },
          money: null,
          requestId,
          idempotencyKey: key,
          outcome: 'SUCCESS',
          reason: '续租房态保持在租',
        });
        const value: ContractRenewalPayload = {
          previousContract: { contractId: contract.id, contractNo: contract.contractNo, status: 'RENEWED', version: input.expectedContractVersion + 1 },
          renewedContract: {
            contractId: renewed.id,
            contractNo: renewed.contractNo,
            startDate: toIsoDate(renewed.startDate),
            endDate: toIsoDate(renewed.endDate),
            monthlyRent: toMoneyStr(renewed.monthlyRent),
            unitPrice: renewed.unitPrice === null ? null : toMoneyStr(renewed.unitPrice),
            depositAmount: toMoneyStr(renewed.depositAmount),
            status: 'ACTIVE',
          },
          skipQualificationReview: renewal.skipQualificationReview,
          transferredDepositAmount: renewal.transferredDepositAmount,
          newDepositCharge: renewal.newDepositCharge,
          renewReminderDate: renewal.renewReminderDate,
          roomStatus: roomTransition.toStatus,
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

  private evaluateRenewal(contract: ContractSnapshot, depositRefunded: boolean, newMonthlyRent: string | undefined) {
    try {
      return evaluateContractRenewal({
        contractEndDate: toIsoDate(contract.endDate),
        currentMonthlyRent: toMoneyStr(contract.monthlyRent),
        currentDepositAmount: toMoneyStr(contract.depositAmount),
        depositRefunded,
        newMonthlyRent,
        termMonths: RENEWAL_TERM_MONTHS,
      }, this.clock);
    } catch (error) {
      return throwRoomLifecycleException(error);
    }
  }
}
