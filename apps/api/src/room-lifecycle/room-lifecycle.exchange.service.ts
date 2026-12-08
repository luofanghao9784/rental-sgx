import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { maskName } from '@sgx/domain-rules/masking';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { validateRoomExchange, type RoomStatus } from '@sgx/domain-rules/room-lifecycle';
import { AuditLogWriter } from '../audit/audit-log.writer';
import type { InternalActorContext } from '../auth/auth.constants';
import { PgAdvisoryLockAdapter, assertCasUpdated, assertExpectedVersion, executeGuardedWrite, type IdempotencyStorePort, type PrismaLikeClient } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import {
  CONTRACT_LIFECYCLE_SELECT, assertOperationAllowed, assertProjectVisible, auditActorFields, requireInternalActor,
  type ContractSnapshot, type RoomExchangePayload,
} from './room-lifecycle.contract-lifecycle';
import type { RoomExchangeInput } from './room-lifecycle.contract.schemas';
import { throwRoomLifecycleException } from './room-lifecycle.errors';
import { ROOM_LIFECYCLE_IDEMPOTENCY_STORE } from './room-lifecycle.status.service';

/** TBD-RQ004-04：exchangeServiceFeeEnabled 默认 false，服务费恒 '0.00'；开关拍板前不接受非零服务费。 */
const EXCHANGE_SERVICE_FEE_ENABLED = false;

const EXCHANGE_ROOM_SELECT = {
  id: true, projectId: true, status: true, version: true, roomNumber: true,
} as const satisfies Prisma.RoomSelect;

const CHAIN_SELECT = {
  id: true, chainStatus: true, projectId: true, sourceContractId: true, sourceRoomId: true, targetRoomId: true,
  targetContractId: true, checkoutTriggerId: true, reasonCategory: true, houseIssueReason: true,
  evidenceFileId: true, serviceFee: true, version: true, createdAt: true,
} as const satisfies Prisma.RoomExchangeChainSelect;

interface IdempotentResult<T> { fingerprint: string; value: T; }

@Injectable()
export class RoomLifecycleExchangeService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditWriter: AuditLogWriter,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Inject(ROOM_LIFECYCLE_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }

  /** RQ-004 §6.1 / §4.3-5：POST /contracts/:contractId/exchange，字典序双房锁 + 双房 CAS + 显式换房链 + 同事务审计。 */
  async exchangeContract(
    contractId: string,
    input: RoomExchangeInput,
    idempotencyKey: string | undefined,
    actorInput: InternalActorContext | undefined,
    requestId: string,
  ): Promise<RoomExchangePayload> {
    const actor = requireInternalActor(actorInput);
    assertOperationAllowed('room:exchange', actor);
    const lookup = await this.prisma.contract.findUnique({ where: { id: contractId }, select: { projectId: true, roomId: true } });
    if (!lookup) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该合同');
    assertProjectVisible(actor, lookup.projectId);
    const lockKeys = [lookup.roomId, input.targetRoomId].sort().map((roomId) => ({ namespace: 'room', resourceId: roomId }));
    const expectedFingerprint = JSON.stringify({ kind: 'contract:exchange', contractId, ...input });
    const result = await executeGuardedWrite<IdempotentResult<RoomExchangePayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys,
      idempotencyScope: 'room-lifecycle:contract-exchange',
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => {
        const client = tx.client;
        const contract = await client.contract.findUnique({ where: { id: contractId }, select: CONTRACT_LIFECYCLE_SELECT });
        if (!contract) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该合同');
        assertProjectVisible(actor, contract.projectId);
        if (contract.status !== 'ACTIVE') throw new DomainHttpException(409, 'CONTRACT_TERMINATED', '合同当前状态 ' + contract.status + ' 不允许发起换房');
        assertExpectedVersion(input.expectedContractVersion, contract.version, '合同');
        const sourceRoom = await client.room.findUnique({ where: { id: contract.roomId }, select: EXCHANGE_ROOM_SELECT });
        if (!sourceRoom || sourceRoom.projectId !== contract.projectId) throw new DomainHttpException(409, 'CONFLICT', '合同关联房间与项目不一致');
        const targetRoom = await client.room.findUnique({ where: { id: input.targetRoomId }, select: EXCHANGE_ROOM_SELECT });
        if (!targetRoom) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问目标房间');
        assertProjectVisible(actor, targetRoom.projectId);
        const validated = this.validateExchange(contract, sourceRoom, targetRoom, input);
        assertExpectedVersion(input.expectedSourceRoomVersion, sourceRoom.version, '源房间');
        assertExpectedVersion(input.expectedTargetRoomVersion, targetRoom.version, '目标房间');
        const activeChain = await client.roomExchangeChain.findFirst({
          where: { sourceContractId: contract.id, chainStatus: { in: ['INITIATED', 'APPROVED'] } },
          select: { id: true },
        });
        if (activeChain) throw new DomainHttpException(409, 'EXCHANGE_NOT_ALLOWED', '该合同已有在途换房链');
        const occurredAt = this.clock.now();
        const chain = await client.roomExchangeChain.create({
          data: {
            projectId: contract.projectId,
            sourceContractId: contract.id,
            sourceRoomId: sourceRoom.id,
            targetRoomId: targetRoom.id,
            targetContractId: null,
            checkoutTriggerId: null,
            reasonCategory: validated.reasonCategory,
            houseIssueReason: validated.houseIssueReason,
            evidenceFileId: input.evidenceFileId ?? null,
            serviceFee: validated.serviceFee,
            chainStatus: 'INITIATED',
            version: 0,
          },
          select: CHAIN_SELECT,
        });
        const sourceVersion = input.expectedSourceRoomVersion + 1;
        const targetVersion = input.expectedTargetRoomVersion + 1;
        const sourceCas = await client.room.updateMany({
          where: { id: sourceRoom.id, version: input.expectedSourceRoomVersion },
          data: { status: 'CHECKING_OUT', version: { increment: 1 } },
        });
        assertCasUpdated(sourceCas.count, input.expectedSourceRoomVersion, '源房间');
        const targetCas = await client.room.updateMany({
          where: { id: targetRoom.id, version: input.expectedTargetRoomVersion },
          data: { version: { increment: 1 } },
        });
        assertCasUpdated(targetCas.count, input.expectedTargetRoomVersion, '目标房间');
        const history = await client.roomStatusHistory.create({
          data: {
            projectId: contract.projectId, roomId: sourceRoom.id,
            fromStatus: sourceRoom.status as RoomStatus, toStatus: 'CHECKING_OUT', eventType: 'START_EXCHANGE',
            contractId: contract.id, checkoutId: null,
            actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorNameMasked: maskName(actor.staffId),
            reason: '房屋问题换房至房间 ' + targetRoom.roomNumber, idempotencyKey: key, occurredAt,
          },
        });
        await this.auditWriter.record(client, {
          actor: auditActorFields(actor),
          actionCode: 'room:exchange_initiate',
          resourceType: 'CONTRACT',
          resourceId: contract.id,
          projectId: contract.projectId,
          roomId: sourceRoom.id,
          beforeSnapshot: { chainStatus: null, sourceRoomStatus: sourceRoom.status, targetRoomStatus: targetRoom.status, sourceVersion: sourceRoom.version, targetVersion: targetRoom.version },
          afterSnapshot: { chainId: chain.id, chainStatus: 'INITIATED', sourceRoomStatus: 'CHECKING_OUT', serviceFee: validated.serviceFee, houseIssueReason: validated.houseIssueReason },
          money: null,
          requestId,
          idempotencyKey: key,
          outcome: 'SUCCESS',
          reason: '房屋问题换房，服务费恒为 0.00',
        });
        await this.auditWriter.record(client, {
          actor: auditActorFields(actor),
          actionCode: 'room:status_change',
          resourceType: 'ROOM',
          resourceId: sourceRoom.id,
          projectId: contract.projectId,
          roomId: sourceRoom.id,
          beforeSnapshot: { status: sourceRoom.status, version: sourceRoom.version },
          afterSnapshot: { status: 'CHECKING_OUT', version: sourceVersion, historyId: history.id },
          money: null,
          requestId,
          idempotencyKey: key,
          outcome: 'SUCCESS',
          reason: '换房发起，源房间转退租中',
        });
        const value: RoomExchangePayload = {
          chain: {
            chainId: chain.id,
            chainStatus: chain.chainStatus,
            projectId: chain.projectId,
            sourceContractId: chain.sourceContractId,
            sourceRoomId: chain.sourceRoomId,
            targetRoomId: chain.targetRoomId,
            targetContractId: chain.targetContractId,
            checkoutTriggerId: chain.checkoutTriggerId,
            reasonCategory: chain.reasonCategory,
            houseIssueReason: chain.houseIssueReason,
            evidenceFileId: chain.evidenceFileId,
            serviceFee: toMoneyStr(chain.serviceFee),
            version: chain.version,
            createdAt: chain.createdAt.toISOString(),
          },
          sourceRoomStatus: 'CHECKING_OUT',
          sourceRoomVersion: sourceVersion,
          targetRoomVersion: targetVersion,
        };
        return { fingerprint: expectedFingerprint, value };
      },
    });
    if (result.fingerprint !== expectedFingerprint) {
      throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一 Idempotency-Key 不允许提交不同载荷');
    }
    return result.value;
  }

  private validateExchange(
    contract: ContractSnapshot,
    sourceRoom: { id: string; projectId: string; status: string },
    targetRoom: { id: string; projectId: string; status: string },
    input: RoomExchangeInput,
  ) {
    try {
      return validateRoomExchange({
        sourceRoomId: contract.roomId,
        targetRoomId: targetRoom.id,
        sourceRoomStatus: sourceRoom.status as RoomStatus,
        targetRoomStatus: targetRoom.status as RoomStatus,
        sameProject: targetRoom.projectId === contract.projectId,
        reasonCategory: input.reasonCategory,
        houseIssueReason: input.houseIssueReason,
        serviceFee: input.serviceFee,
        exchangeServiceFeeEnabled: EXCHANGE_SERVICE_FEE_ENABLED,
      });
    } catch (error) {
      return throwRoomLifecycleException(error);
    }
  }
}