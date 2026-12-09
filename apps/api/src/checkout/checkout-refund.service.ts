import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { maskName } from '@sgx/domain-rules/masking';
import { addMoney, toMoneyStr } from '@sgx/domain-rules/money';
import { AuditLogWriter } from '../audit/audit-log.writer';
import type { InternalActorContext } from '../auth/auth.constants';
import { assertCasUpdated, executeGuardedWrite, type IdempotencyStorePort, PgAdvisoryLockAdapter, type PrismaLikeClient } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { assertProjectVisible, auditActorFields, requireInternalActor } from '../room-lifecycle/room-lifecycle.contract-lifecycle';
import {
  assertRefundAccountSnapshot, buildExchangeTransferRefundPlan, buildOriginalAccountRefundPlan,
  type CheckoutRefundPlan, type RefundSettlementAmounts,
} from './checkout-refund';
import { CHECKOUT_IDEMPOTENCY_STORE } from './checkout-write.service';
import type { CheckoutRefundBody } from './checkout.schemas';

interface IdempotentResult<T> { fingerprint: string; value: T; }

export interface CheckoutRefundPayload {
  checkoutId: string; refundId: string; refundMode: 'ORIGINAL_ACCOUNT' | 'EXCHANGE_TRANSFER';
  refundAmount: string; transferDepositAmount: string; transferRentAmount: string;
  actualCollectAmount: string; status: 'REFUNDED' | 'CLOSED'; version: number; refundedAt: string;
}

const SETTLEMENT_AMOUNT_SELECT = {
  depositAmount: true, unearnedRentRefund: true, refundableAmount: true, supplementAmount: true, exchangeServiceFee: true,
} as const;

@Injectable()
export class CheckoutRefundService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditWriter: AuditLogWriter,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Inject(CHECKOUT_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }

  /** RQ-011 §6.1：POST /checkouts/:checkoutId/refund，财务退款/换房结清 + 房态释放 + 合同终止 + 同事务审计。 */
  async refundCheckout(
    checkoutId: string, input: CheckoutRefundBody, idempotencyKey: string | undefined,
    actorInput: InternalActorContext | undefined, requestId: string,
  ): Promise<CheckoutRefundPayload> {
    const actor = requireInternalActor(actorInput);
    assertRefundAccountSnapshot(input.refundMode, input.originalAccountSnapshot);
    const order = await this.prisma.checkoutOrder.findUnique({
      where: { id: checkoutId }, select: { id: true, projectId: true, roomId: true },
    });
    if (!order) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该项目合同');
    assertProjectVisible(actor, order.projectId);
    const expectedFingerprint = JSON.stringify({ kind: 'checkout:refund', checkoutId, ...input });
    const result = await executeGuardedWrite<IdempotentResult<CheckoutRefundPayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort, idempotencyStore: this.idempotencyStore,
      lockKeys: [{ namespace: 'checkout', resourceId: checkoutId }, { namespace: 'room', resourceId: order.roomId }],
      idempotencyScope: 'checkout:refund', idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => {
        const client = tx.client;
        const current = await client.checkoutOrder.findUnique({
          where: { id: checkoutId },
          select: {
            id: true, projectId: true, roomId: true, contractId: true, status: true, version: true,
            refundRecord: { select: { id: true } }, settlement: { select: SETTLEMENT_AMOUNT_SELECT },
            contract: { select: { status: true, version: true } }, room: { select: { status: true, version: true } },
          },
        });
        if (!current) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该项目合同');
        if (current.refundRecord !== null) throw new DomainHttpException(409, 'REFUND_ALREADY_COMPLETED', '该退租单已完成退款，禁止重复退款');
        if (current.status !== 'APPROVED') throw new DomainHttpException(409, 'APPROVAL_NOT_COMPLETED', '退租单未完成审批，禁止退款');
        if (current.settlement === null) throw new DomainHttpException(409, 'CONFLICT', '退租单缺少结算记录，禁止退款');
        const settlementAmounts: RefundSettlementAmounts = current.settlement;
        let plan: CheckoutRefundPlan;
        let targetContractId: string | null = null;
        if (input.refundMode === 'ORIGINAL_ACCOUNT') {
          plan = buildOriginalAccountRefundPlan(settlementAmounts);
        } else {
          const chain = await client.roomExchangeChain.findUnique({
            where: { sourceContractId: current.contractId },
            select: { id: true, targetContractId: true, chainStatus: true, version: true },
          });
          if (chain === null || (chain.chainStatus !== 'INITIATED' && chain.chainStatus !== 'APPROVED')) {
            throw new DomainHttpException(409, 'CONFLICT', '换房链状态不允许结清');
          }
          targetContractId = chain.targetContractId ?? input.targetContractId ?? null;
          if (targetContractId === null) throw new DomainHttpException(409, 'CONFLICT', '换房结清缺少目标合同');
          if (input.targetContractId !== undefined && input.targetContractId !== targetContractId) {
            throw new DomainHttpException(409, 'CONFLICT', '换房结清目标合同与换房链不一致');
          }
          const target = await client.contract.findUnique({
            where: { id: targetContractId }, select: { projectId: true, depositAmount: true, monthlyRent: true },
          });
          if (target === null || target.projectId !== current.projectId) {
            throw new DomainHttpException(409, 'CONFLICT', '换房结清目标合同不存在或不属于本项目');
          }
          plan = buildExchangeTransferRefundPlan({
            settlement: settlementAmounts, newContractReceivable: addMoney(target.depositAmount, target.monthlyRent),
          });
          const settledChain = await client.roomExchangeChain.updateMany({
            where: { id: chain.id, version: chain.version },
            data: { chainStatus: 'SETTLED', targetContractId, version: { increment: 1 } },
          });
          assertCasUpdated(settledChain.count, chain.version, '换房链');
        }
        const refundedAt = this.clock.now();
        const refund = await client.checkoutRefundRecord.create({
          data: {
            projectId: current.projectId, checkoutId, refundMode: input.refundMode, refundAmount: plan.refundAmount,
            transferDepositAmount: plan.transferDepositAmount, transferRentAmount: plan.transferRentAmount,
            actualCollectAmount: plan.actualCollectAmount, originalAccountSnapshot: input.originalAccountSnapshot ?? '',
            operatorId: actor.staffId, operatorNameMasked: maskName(actor.staffId), refundedAt, idempotencyKey: key,
          },
        }).catch((error: unknown) => {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            throw new DomainHttpException(409, 'REFUND_ALREADY_COMPLETED', '该退租单已完成退款，禁止重复退款');
          }
          throw error;
        });
        const releasedRoom = await client.room.updateMany({
          where: { id: current.roomId, status: 'CHECKING_OUT', version: current.room.version },
          data: { status: 'AVAILABLE', version: { increment: 1 } },
        });
        if (releasedRoom.count === 0) throw new DomainHttpException(409, 'CONFLICT', '房间状态不允许释放');
        const terminatedContract = await client.contract.updateMany({
          where: { id: current.contractId, status: { in: ['ACTIVE', 'RENEWED'] }, version: current.contract.version },
          data: { status: 'TERMINATED', version: { increment: 1 } },
        });
        if (terminatedContract.count === 0) throw new DomainHttpException(409, 'CONFLICT', '合同状态不允许终止');
        await client.roomStatusHistory.create({
          data: {
            projectId: current.projectId, roomId: current.roomId, fromStatus: 'CHECKING_OUT', toStatus: 'AVAILABLE',
            eventType: 'COMPLETE_CHECKOUT', contractId: current.contractId, checkoutId, actorType: 'INTERNAL_STAFF',
            actorId: actor.staffId, actorNameMasked: maskName(actor.staffId), reason: '退租结算完成，房间释放',
            idempotencyKey: key, occurredAt: refundedAt,
          },
        });
        const bumped = await client.checkoutOrder.updateMany({
          where: { id: checkoutId, version: input.expectedVersion },
          data: { status: plan.nextStatus, version: { increment: 1 } },
        });
        assertCasUpdated(bumped.count, input.expectedVersion, '退租单');
        const payload: CheckoutRefundPayload = {
          checkoutId, refundId: refund.id, refundMode: input.refundMode, refundAmount: plan.refundAmount,
          transferDepositAmount: plan.transferDepositAmount, transferRentAmount: plan.transferRentAmount,
          actualCollectAmount: plan.actualCollectAmount, status: plan.nextStatus,
          version: input.expectedVersion + 1, refundedAt: refundedAt.toISOString(),
        };
        await this.auditWriter.record(client, {
          actor: auditActorFields(actor), actionCode: 'checkout:refund', resourceType: 'CHECKOUT', resourceId: checkoutId,
          projectId: current.projectId, roomId: current.roomId,
          beforeSnapshot: { status: current.status, version: current.version, refundableAmount: toMoneyStr(current.settlement.refundableAmount) },
          afterSnapshot: {
            refundId: refund.id, refundMode: input.refundMode, refundAmount: plan.refundAmount,
            transferDepositAmount: plan.transferDepositAmount, transferRentAmount: plan.transferRentAmount,
            actualCollectAmount: plan.actualCollectAmount, status: plan.nextStatus, roomStatus: 'AVAILABLE',
            contractStatus: 'TERMINATED', targetContractId, accountSnapshotRegistered: input.originalAccountSnapshot !== undefined,
            version: input.expectedVersion + 1,
          },
          money: null, requestId, idempotencyKey: key, outcome: 'SUCCESS',
        });
        return { fingerprint: expectedFingerprint, value: payload };
      },
    });
    if (result.fingerprint !== expectedFingerprint) {
      throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一 Idempotency-Key 不允许提交不同载荷');
    }
    return result.value;
  }
}