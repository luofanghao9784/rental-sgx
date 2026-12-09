import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import {
  calculateCheckoutSettlement,
  CheckoutSettlementError,
  type CheckoutSettlementResult,
} from '@sgx/domain-rules/checkout-settlement';
import { addMoney, compareMoney, subMoney } from '@sgx/domain-rules/money';
import { AuditLogWriter } from '../audit/audit-log.writer';
import type { InternalActorContext } from '../auth/auth.constants';
import {
  assertCasUpdated,
  executeGuardedWrite,
  type IdempotencyStorePort,
  PgAdvisoryLockAdapter,
  type PrismaLikeClient,
} from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import {
  assertProjectVisible,
  auditActorFields,
  requireInternalActor,
  toDbDate,
  toIsoDate,
} from '../room-lifecycle/room-lifecycle.contract-lifecycle';
import { buildApprovalNodeRows } from './checkout-approval';
import { CHECKOUT_IDEMPOTENCY_STORE } from './checkout-write.service';
import type { CheckoutSettlementBody } from './checkout.schemas';
interface IdempotentResult<T> { fingerprint: string; value: T }
export interface CheckoutSettlementPayload {
  checkoutId: string; settlementId: string; checkoutType: string; status: 'IN_APPROVAL';
  currentApprovalNode: number; version: number;
  depositAmount: string; unpaidRentFee: string; overdueFee: string; cleaningFee: string; damageFee: string;
  exchangeServiceFee: string; deductionTotal: string; electricBalance: string;
  electricRefundAmount: string; electricReceivableAmount: string; unearnedRentRefund: string;
  refundableAmount: string; supplementAmount: string; refundDeadline: string; replenishDeadline: string | null;
  amountPendingConfirm: boolean; settledConfirmDate: string;
}
function mapCheckoutSettlementError(error: unknown): never {
  if (error instanceof CheckoutSettlementError) {
    if (error.code === 'EXCHANGE_FEE_MUST_BE_ZERO') throw new DomainHttpException(400, 'EXCHANGE_FEE_MUST_BE_ZERO', error.message);
    if (error.code === 'INVALID_AMOUNT') throw new DomainHttpException(400, 'INVALID_AMOUNT', error.message);
    throw new DomainHttpException(400, 'VALIDATION_ERROR', error.message);
  }
  throw error;
}
@Injectable()
export class CheckoutSettlementService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditWriter: AuditLogWriter,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Inject(CHECKOUT_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }
  /** RQ-011 §6.1：POST /checkouts/:checkoutId/settlement，账单派生扣款 + 退租单锁 + CAS + 幂等 + 同事务审计。 */
  async createSettlement(
    checkoutId: string, input: CheckoutSettlementBody, idempotencyKey: string | undefined,
    actorInput: InternalActorContext | undefined, requestId: string,
  ): Promise<CheckoutSettlementPayload> {
    const actor = requireInternalActor(actorInput);
    const order = await this.prisma.checkoutOrder.findUnique({ where: { id: checkoutId }, select: { id: true, projectId: true } });
    if (!order) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该项目合同');
    assertProjectVisible(actor, order.projectId);
    const expectedFingerprint = JSON.stringify({ kind: 'checkout:settle', checkoutId, ...input });
    const result = await executeGuardedWrite<IdempotentResult<CheckoutSettlementPayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: [{ namespace: 'checkout', resourceId: checkoutId }],
      idempotencyScope: 'checkout:settle',
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => {
        const client = tx.client;
        const current = await client.checkoutOrder.findUnique({
          where: { id: checkoutId },
          select: {
            id: true, projectId: true, roomId: true, contractId: true, checkoutType: true,
            status: true, currentInspectionId: true, version: true,
          },
        });
        if (!current) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该项目合同');
        if (current.status !== 'INSPECTED' || !current.currentInspectionId) {
          throw new DomainHttpException(409, 'CONFLICT', '当前退租单状态不允许生成结算');
        }
        const inspection = await client.checkoutInspection.findUnique({
          where: { id: current.currentInspectionId },
          select: { id: true, inspectionVersion: true, inspectedDate: true, items: { select: { damageAmount: true } } },
        });
        if (!inspection) throw new DomainHttpException(409, 'CONFLICT', '请先完成验房');
        const contract = await client.contract.findUnique({ where: { id: current.contractId }, select: { depositAmount: true } });
        const room = await client.room.findUnique({ where: { id: current.roomId }, select: { areaSqm: true } });
        if (!contract || !room) throw new DomainHttpException(409, 'CONFLICT', '合同或房间信息缺失，无法生成结算');
        const damageFee = inspection.items.reduce((acc, item) => addMoney(acc, item.damageAmount), '0.00');
        const { unpaidRentFee, overdueFee } = await this.loadBillDerivation(client, current.contractId);
        const settledConfirmDate = input.confirmedDate ?? this.clock.todayIso();
        let computed: CheckoutSettlementResult;
        try {
          computed = calculateCheckoutSettlement({
            checkoutType: current.checkoutType,
            depositAmount: contract.depositAmount,
            roomAreaSqm: room.areaSqm,
            unpaidRentFee,
            overdueFee,
            damageFee,
            electricBalance: '0.00',
            exchangeServiceFee: input.exchangeServiceFee,
            exchangeServiceFeeEnabled: false,
            inspectedDate: toIsoDate(inspection.inspectedDate),
            settledConfirmDate,
            clock: this.clock,
          });
        } catch (error) {
          throw mapCheckoutSettlementError(error);
        }
        const settlement = await client.checkoutSettlement.create({
          data: {
            projectId: current.projectId, checkoutId, inspectionVersion: inspection.inspectionVersion,
            depositAmount: computed.depositAmount, unpaidRentFee: computed.unpaidRentFee, overdueFee: computed.overdueFee,
            cleaningFee: computed.cleaningFee, damageFee: computed.damageFee,
            exchangeServiceFee: computed.exchangeServiceFee, deductionTotal: computed.deductionTotal,
            electricBalance: '0.00', unearnedRentRefund: computed.unearnedRentRefund,
            refundableAmount: computed.refundableAmount, supplementAmount: computed.supplementAmount, version: 0,
          },
        }).catch((error: unknown) => {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
            throw new DomainHttpException(409, 'CONFLICT', '该退租单已生成结算');
          }
          throw error;
        });
        const bumped = await client.checkoutOrder.updateMany({
          where: { id: checkoutId, version: input.expectedVersion },
          data: {
            status: 'IN_APPROVAL', currentApprovalNode: 1, amountPendingConfirm: true,
            refundDeadline: toDbDate(computed.refundDeadline),
            replenishDeadline: computed.replenishDeadline ? toDbDate(computed.replenishDeadline) : null,
            version: { increment: 1 },
          },
        });
        assertCasUpdated(bumped.count, input.expectedVersion, '退租单');
        await client.checkoutApprovalNode.createMany({ data: buildApprovalNodeRows(checkoutId, current.projectId) });
        const payload: CheckoutSettlementPayload = {
          checkoutId, settlementId: settlement.id, checkoutType: current.checkoutType, status: 'IN_APPROVAL',
          currentApprovalNode: 1, version: input.expectedVersion + 1,
          depositAmount: computed.depositAmount, unpaidRentFee: computed.unpaidRentFee, overdueFee: computed.overdueFee,
          cleaningFee: computed.cleaningFee, damageFee: computed.damageFee,
          exchangeServiceFee: computed.exchangeServiceFee, deductionTotal: computed.deductionTotal,
          electricBalance: '0.00', electricRefundAmount: computed.electricRefundAmount,
          electricReceivableAmount: computed.electricReceivableAmount, unearnedRentRefund: computed.unearnedRentRefund,
          refundableAmount: computed.refundableAmount, supplementAmount: computed.supplementAmount,
          refundDeadline: computed.refundDeadline, replenishDeadline: computed.replenishDeadline,
          amountPendingConfirm: true, settledConfirmDate,
        };
        await this.auditWriter.record(client, {
          actor: auditActorFields(actor),
          actionCode: 'checkout:settle',
          resourceType: 'CHECKOUT',
          resourceId: checkoutId,
          projectId: current.projectId,
          roomId: current.roomId,
          beforeSnapshot: { status: current.status, version: current.version },
          afterSnapshot: {
            settlementId: settlement.id, checkoutId, inspectionVersion: inspection.inspectionVersion,
            depositAmount: computed.depositAmount, unpaidRentFee: computed.unpaidRentFee, overdueFee: computed.overdueFee,
            cleaningFee: computed.cleaningFee, damageFee: computed.damageFee,
            exchangeServiceFee: computed.exchangeServiceFee, deductionTotal: computed.deductionTotal,
            electricBalance: '0.00', unearnedRentRefund: computed.unearnedRentRefund,
            refundableAmount: computed.refundableAmount, supplementAmount: computed.supplementAmount,
            refundDeadline: computed.refundDeadline, replenishDeadline: computed.replenishDeadline,
            amountPendingConfirm: true, status: 'IN_APPROVAL',
          },
          money: null,
          requestId,
          idempotencyKey: key,
          outcome: 'SUCCESS',
        });
        return { fingerprint: expectedFingerprint, value: payload };
      },
    });
    if (result.fingerprint !== expectedFingerprint) {
      throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一 Idempotency-Key 不允许提交不同载荷');
    }
    return result.value;
  }
  /** RQ-008 账单只读派生：欠租为未结清账单净额，逾期费为 LATE_FEE 行合计（减免冲减口径待 #200 精化）。 */
  private async loadBillDerivation(
    client: Prisma.TransactionClient, contractId: string,
  ): Promise<{ unpaidRentFee: string; overdueFee: string }> {
    const bills = await client.bill.findMany({
      where: { contractId, billKind: { not: 'DEPOSIT' }, status: { in: ['UNPAID', 'PARTIAL', 'OVERDUE'] } },
      select: { receivableAmount: true, receivedAmount: true, waivedAmount: true },
    });
    const unpaidRentFee = bills.reduce((acc, bill) => {
      const open = subMoney(subMoney(bill.receivableAmount, bill.receivedAmount), bill.waivedAmount);
      return compareMoney(open, '0.00') > 0 ? addMoney(acc, open) : acc;
    }, '0.00');
    const lateFees = await client.billLine.findMany({
      where: { lineKind: 'LATE_FEE', bill: { contractId } }, select: { amount: true },
    });
    const overdueFee = lateFees.reduce((acc, line) => addMoney(acc, line.amount), '0.00');
    return { unpaidRentFee, overdueFee };
  }
}
