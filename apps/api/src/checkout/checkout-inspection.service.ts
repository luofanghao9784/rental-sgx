import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type CheckoutInspection } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { maskName } from '@sgx/domain-rules/masking';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { AuditLogWriter } from '../audit/audit-log.writer';
import type { InternalActorContext } from '../auth/auth.constants';
import {
  PgAdvisoryLockAdapter, assertCasUpdated, executeGuardedWrite,
  type IdempotencyStorePort, type PrismaLikeClient,
} from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { FileAssetBindingService } from '../files/file-asset-binding.service';
import { assertProjectVisible, auditActorFields, requireInternalActor, toDbDate } from '../room-lifecycle/room-lifecycle.contract-lifecycle';
import { computeInspectionPlan, computeInspectionRefundDeadline, validateInspectionInput } from './checkout-inspection';
import type { CheckoutInspectionInput } from './checkout.schemas';
import { CHECKOUT_IDEMPOTENCY_STORE } from './checkout-write.service';

const CHECKOUT_INSPECT_SELECT = {
  id: true, projectId: true, roomId: true, contractId: true, status: true, version: true,
} as const satisfies Prisma.CheckoutOrderSelect;

const LATEST_INSPECTION_SELECT = { id: true, inspectionVersion: true } as const satisfies Prisma.CheckoutInspectionSelect;

interface IdempotentResult<T> { fingerprint: string; value: T }

export interface CheckoutInspectionItemPayload {
  id: string; handoverItemId: string | null; itemName: string; isIntact: boolean;
  damageAmount: string; evidenceFileId: string | null; remark: string | null;
}

export interface CheckoutInspectionPayload {
  checkoutId: string; inspectionId: string; inspectionVersion: number; inspectedDate: string;
  meterReading: string; isLatest: true; reinspectReason: string | null;
  items: CheckoutInspectionItemPayload[]; refundDeadline: string; status: 'INSPECTED'; version: number;
}

function mapInspectionCreateError(error: unknown): Error {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    const target = String((error.meta as { target?: unknown } | undefined)?.target ?? '');
    if (target.includes('idempotency')) return new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一 Idempotency-Key 已用于其他验房提交');
    return new DomainHttpException(409, 'INSPECTION_ALREADY_DONE', '验房记录已存在，请刷新后重试');
  }
  return error instanceof Error ? error : new DomainHttpException(400, 'VALIDATION_ERROR', '验房提交失败');
}

@Injectable()
export class CheckoutInspectionService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditWriter: AuditLogWriter,
    private readonly fileBinding: FileAssetBindingService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Inject(CHECKOUT_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }

  /** RQ-011 §6.1：POST /checkouts/:checkoutId/inspections，退租单锁 + 版本 CAS + 幂等 + 同事务审计。 */
  async submitInspection(
    checkoutId: string,
    input: CheckoutInspectionInput,
    idempotencyKey: string | undefined,
    actorInput: InternalActorContext | undefined,
    requestId: string,
  ): Promise<CheckoutInspectionPayload> {
    const actor = requireInternalActor(actorInput);
    const order = await this.prisma.checkoutOrder.findUnique({ where: { id: checkoutId }, select: CHECKOUT_INSPECT_SELECT });
    if (!order) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该项目合同');
    assertProjectVisible(actor, order.projectId);
    const validated = validateInspectionInput(input);
    const expectedFingerprint = JSON.stringify({ kind: 'checkout:inspect', checkoutId, ...input });
    const result = await executeGuardedWrite<IdempotentResult<CheckoutInspectionPayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: [{ namespace: 'checkout', resourceId: checkoutId }],
      idempotencyScope: 'checkout:inspect',
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => {
        const client = tx.client;
        const current = await client.checkoutOrder.findUnique({ where: { id: checkoutId }, select: CHECKOUT_INSPECT_SELECT });
        if (!current) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该项目合同');
        const latest = await client.checkoutInspection.findFirst({
          where: { checkoutId }, orderBy: { inspectionVersion: 'desc' }, select: LATEST_INSPECTION_SELECT,
        });
        const plan = computeInspectionPlan({
          status: current.status, latestInspectionVersion: latest?.inspectionVersion ?? null, reinspectReason: input.reinspectReason,
        });
        if (plan.inspectionVersion !== (latest?.inspectionVersion ?? 0) + 1) {
          throw new DomainHttpException(409, 'VERSION_CONFLICT', '验房版本已变化，请刷新后重试');
        }
        const inspection = await this.createInspection(client, {
          projectId: current.projectId, checkoutId, inspectionVersion: plan.inspectionVersion,
          inspectedDate: input.inspectedDate, meterReading: validated.meterReading,
          reinspectReason: plan.isReinspection ? input.reinspectReason ?? null : null,
          inspectorId: actor.staffId, idempotencyKey: key,
        });
        if (plan.isReinspection) {
          await client.checkoutInspection.updateMany({
            where: { checkoutId, isLatest: true, id: { not: inspection.id } }, data: { isLatest: false },
          });
        }
        const items: CheckoutInspectionItemPayload[] = [];
        for (const item of validated.items) {
          if (item.evidenceFileId) {
            await this.fileBinding.assertAndBindFile(client, {
              fileId: item.evidenceFileId, projectId: current.projectId, roomId: current.roomId,
              expectedBizType: 'CHECKOUT_INSPECTION_PHOTO', bizRefId: inspection.id,
            });
          }
          const created = await client.checkoutInspectionItem.create({
            data: { inspectionId: inspection.id, ...item },
          });
          items.push({
            id: created.id, handoverItemId: created.handoverItemId, itemName: created.itemName,
            isIntact: created.isIntact, damageAmount: toMoneyStr(created.damageAmount),
            evidenceFileId: created.evidenceFileId, remark: created.remark,
          });
        }
        const refundDeadline = computeInspectionRefundDeadline(input.inspectedDate);
        const bumped = await client.checkoutOrder.updateMany({
          where: { id: checkoutId, version: input.expectedVersion },
          data: { status: 'INSPECTED', currentInspectionId: inspection.id, refundDeadline: toDbDate(refundDeadline), version: { increment: 1 } },
        });
        assertCasUpdated(bumped.count, input.expectedVersion, '退租单');
        await this.auditWriter.record(client, {
          actor: auditActorFields(actor),
          actionCode: plan.auditAction,
          resourceType: 'CHECKOUT',
          resourceId: checkoutId,
          projectId: current.projectId,
          roomId: current.roomId,
          beforeSnapshot: { inspectionVersion: latest?.inspectionVersion ?? null, status: current.status },
          afterSnapshot: {
            inspectionId: inspection.id, inspectionVersion: plan.inspectionVersion,
            inspectedDate: input.inspectedDate, meterReading: toMoneyStr(validated.meterReading),
            itemCount: items.length, damageTotal: validated.damageTotal,
            reinspectReason: plan.isReinspection ? input.reinspectReason ?? null : null,
            refundDeadline,
          },
          money: null,
          requestId,
          idempotencyKey: key,
          outcome: 'SUCCESS',
        });
        return {
          fingerprint: expectedFingerprint,
          value: {
            checkoutId, inspectionId: inspection.id, inspectionVersion: plan.inspectionVersion,
            inspectedDate: input.inspectedDate, meterReading: toMoneyStr(validated.meterReading), isLatest: true,
            reinspectReason: plan.isReinspection ? input.reinspectReason ?? null : null,
            items, refundDeadline, status: 'INSPECTED', version: input.expectedVersion + 1,
          },
        };
      },
    });
    if (result.fingerprint !== expectedFingerprint) {
      throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一 Idempotency-Key 不允许提交不同载荷');
    }
    return result.value;
  }

  private async createInspection(
    client: Prisma.TransactionClient,
    input: {
      projectId: string; checkoutId: string; inspectionVersion: number; inspectedDate: string;
      meterReading: string; reinspectReason: string | null; inspectorId: string; idempotencyKey: string;
    },
  ): Promise<CheckoutInspection> {
    try {
      return await client.checkoutInspection.create({
        data: {
          projectId: input.projectId, checkoutId: input.checkoutId,
          inspectionVersion: input.inspectionVersion, inspectedDate: toDbDate(input.inspectedDate),
          meterReading: input.meterReading, isLatest: true, reinspectReason: input.reinspectReason,
          inspectorId: input.inspectorId, inspectorNameMasked: maskName(input.inspectorId),
          confirmedAt: this.clock.now(), idempotencyKey: input.idempotencyKey,
        },
      });
    } catch (error) {
      throw mapInspectionCreateError(error);
    }
  }
}
