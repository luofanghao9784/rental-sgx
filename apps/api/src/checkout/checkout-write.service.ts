import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { CheckoutOrder, CheckoutType, Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { AuditLogWriter } from '../audit/audit-log.writer';
import type { InternalActorContext } from '../auth/auth.constants';
import { PgAdvisoryLockAdapter, executeGuardedWrite, type IdempotencyStorePort, type PrismaLikeClient } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import {
  assertProjectVisible, auditActorFields, requireInternalActor, toDbDate, toIsoDate,
} from '../room-lifecycle/room-lifecycle.contract-lifecycle';
import { assertTriggerBranchConsistent, buildCheckoutNo, computeCheckoutNotice } from './checkout-application';
import type { CheckoutApplicationInput } from './checkout.schemas';

export const CHECKOUT_IDEMPOTENCY_STORE = Symbol('sgx:checkout:idempotencyStore');

const CONTRACT_APPLY_SELECT = {
  projectId: true, roomId: true, endDate: true, status: true, version: true,
} as const satisfies Prisma.ContractSelect;

const TRIGGER_APPLY_SELECT = {
  id: true, settlementBranch: true, amountPendingConfirm: true,
} as const satisfies Prisma.CheckoutTriggerRecordSelect;

interface IdempotentResult<T> {
  fingerprint: string;
  value: T;
}

export interface CheckoutApplicationPayload {
  checkoutId: string;
  checkoutNo: string;
  contractId: string;
  roomId: string;
  checkoutType: CheckoutType;
  applyDate: string;
  expectedDate: string;
  noticeDays: number;
  earlyTermination: boolean;
  amountPendingConfirm: boolean;
  status: 'APPLIED';
  version: number;
}

@Injectable()
export class CheckoutWriteService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditWriter: AuditLogWriter,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Inject(CHECKOUT_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }

  /** RQ-011 §6.1：POST /contracts/:contractId/checkouts，合同锁 + 幂等键 + 同事务审计。 */
  async createCheckout(
    contractId: string,
    input: CheckoutApplicationInput,
    idempotencyKey: string | undefined,
    actorInput: InternalActorContext | undefined,
    requestId: string,
  ): Promise<CheckoutApplicationPayload> {
    const actor = requireInternalActor(actorInput);
    const contract = await this.prisma.contract.findUnique({ where: { id: contractId }, select: CONTRACT_APPLY_SELECT });
    if (!contract) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该项目合同');
    assertProjectVisible(actor, contract.projectId);
    if (contract.status !== 'ACTIVE') throw new DomainHttpException(409, 'CONTRACT_TERMINATED', '合同当前状态 ' + contract.status + ' 不允许退租');
    const trigger = await this.prisma.checkoutTriggerRecord.findUnique({ where: { contractId }, select: TRIGGER_APPLY_SELECT });
    assertTriggerBranchConsistent(trigger?.settlementBranch ?? null, input.checkoutType);
    const applyDate = this.clock.todayIso();
    const notice = computeCheckoutNotice(applyDate, toIsoDate(contract.endDate));
    const amountPendingConfirm = trigger?.amountPendingConfirm ?? input.checkoutType === 'EARLY_HOUSE_ISSUE';
    const expectedFingerprint = JSON.stringify({ kind: 'checkout:apply', contractId, ...input });
    const result = await executeGuardedWrite<IdempotentResult<CheckoutApplicationPayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: [{ namespace: 'contract', resourceId: contractId }],
      idempotencyScope: 'checkout:apply',
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => {
        const client = tx.client;
        const existing = await client.checkoutOrder.findUnique({ where: { contractId }, select: { id: true } });
        if (existing) throw new DomainHttpException(409, 'CHECKOUT_ALREADY_EXISTS', '该合同已存在退租单');
        let order: Pick<CheckoutOrder, 'id' | 'checkoutNo' | 'version'>;
        try {
          order = await client.checkoutOrder.create({
            data: {
              checkoutNo: buildCheckoutNo(applyDate, randomUUID()),
              projectId: contract.projectId,
              roomId: contract.roomId,
              contractId,
              triggerRecordId: trigger?.id ?? null,
              checkoutType: input.checkoutType,
              applyDate: toDbDate(applyDate),
              expectedDate: toDbDate(input.expectedDate),
              noticeDays: notice.noticeDays,
              earlyTermination: notice.earlyTermination,
              amountPendingConfirm,
              status: 'APPLIED',
              version: 0,
            },
            select: { id: true, checkoutNo: true, version: true },
          });
        } catch (error) {
          if (typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002') {
            throw new DomainHttpException(409, 'CHECKOUT_ALREADY_EXISTS', '该合同已存在退租单');
          }
          throw error;
        }
        await this.auditWriter.record(client, {
          actor: auditActorFields(actor),
          actionCode: 'checkout:apply',
          resourceType: 'CHECKOUT',
          resourceId: order.id,
          projectId: contract.projectId,
          roomId: contract.roomId,
          beforeSnapshot: null,
          afterSnapshot: {
            checkoutId: order.id, contractId, roomId: contract.roomId, checkoutType: input.checkoutType,
            applyDate, expectedDate: input.expectedDate, noticeDays: notice.noticeDays,
            earlyTermination: notice.earlyTermination, amountPendingConfirm,
          },
          money: null,
          requestId,
          idempotencyKey: key,
          outcome: 'SUCCESS',
        });
        const value: CheckoutApplicationPayload = {
          checkoutId: order.id,
          checkoutNo: order.checkoutNo,
          contractId,
          roomId: contract.roomId,
          checkoutType: input.checkoutType,
          applyDate,
          expectedDate: input.expectedDate,
          noticeDays: notice.noticeDays,
          earlyTermination: notice.earlyTermination,
          amountPendingConfirm,
          status: 'APPLIED',
          version: order.version,
        };
        return { fingerprint: expectedFingerprint, value };
      },
    });
    if (result.fingerprint !== expectedFingerprint) {
      throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一 Idempotency-Key 不允许提交不同载荷');
    }
    return result.value;
  }
}