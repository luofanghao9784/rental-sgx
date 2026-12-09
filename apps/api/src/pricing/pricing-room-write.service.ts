import { Inject, Injectable } from '@nestjs/common';
import { ContractStatus, type Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { maskName } from '@sgx/domain-rules/masking';
import { evaluateFurnitureReadiness } from '@sgx/domain-rules/property-rules';
import { validateRoomPricing } from '@sgx/domain-rules/rent-pricing';
import { transitionRoomStatus } from '@sgx/domain-rules/room-lifecycle';
import { AuditLogWriter } from '../audit/audit-log.writer';
import type { InternalActorContext } from '../auth/auth.constants';
import {
  PgAdvisoryLockAdapter,
  assertCasUpdated,
  assertExpectedVersion,
  executeGuardedWrite,
  type IdempotencyStorePort,
  type PrismaLikeClient,
} from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { toRoomPricingDetail, type RoomPricingDetailPayload } from './pricing-room-mapper';
import { PricingReadService } from './pricing-read.service';
import { PRICING_IDEMPOTENCY_STORE } from './pricing-rule-write.service';
import type { PricingRoomUpdateBody } from './pricing.schemas';

interface IdempotentResult<T> { fingerprint: string; value: T; }

const fingerprint = (payload: unknown): string => JSON.stringify(payload);

function assertIdempotentResult<T>(result: IdempotentResult<T>, expectedFingerprint: string): T {
  if (result.fingerprint !== expectedFingerprint) throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一幂等键已用于不同的请求载荷');
  return result.value;
}

/**
 * 房间定价写服务（RQ-003 §5.2）：房间级串行锁（与签约共锁）→ 幂等 → 锁内复验房态/合同锁价/配完预检 + CAS →
 * 校验单价（区间/公示单价/精装上限）→ 写价与上限快照 → 首次定价推进房态 → 同事务审计 → 幂等记录。
 */
@Injectable()
export class RoomPricingWriteService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogWriter: AuditLogWriter,
    private readonly pricingReadService: PricingReadService,
    @Inject(PRICING_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }

  async updateRoomPricing(
    roomId: string,
    command: PricingRoomUpdateBody,
    idempotencyKey: string | undefined,
    actor: InternalActorContext | undefined,
    requestId: string,
  ): Promise<RoomPricingDetailPayload> {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证的请求');
    const expectedFingerprint = fingerprint({ kind: 'room_pricing:update', roomId, unitPrice: command.unitPrice, expectedVersion: command.expectedVersion, reason: command.reason });
    const result = await executeGuardedWrite<IdempotentResult<RoomPricingDetailPayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'room', resourceId: roomId },
      idempotencyScope: `room_pricing_write:${roomId}`,
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => ({ fingerprint: expectedFingerprint, value: await this.applyUpdate(tx.client, roomId, command, actor, requestId, key) }),
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }

  private async applyUpdate(
    tx: Prisma.TransactionClient,
    roomId: string,
    command: PricingRoomUpdateBody,
    actor: InternalActorContext,
    requestId: string,
    idempotencyKey: string,
  ): Promise<RoomPricingDetailPayload> {
    const room = await tx.room.findUnique({
      where: { id: roomId },
      select: { id: true, projectId: true, buildingId: true, layoutType: true, areaSqm: true, areaPending: true, isFurnishedDecoration: true, status: true, readiness: true, version: true },
    });
    if (!room) throw new DomainHttpException(404, 'ROOM_NOT_FOUND', '房间不存在');
    const pricing = await tx.roomPricing.findUnique({ where: { roomId } });
    const activeContracts = await tx.contract.count({ where: { roomId, status: { in: [ContractStatus.ACTIVE, ContractStatus.RENEWED] } } });
    // RQ-003 §4.4/§5.2：在租、退租中、合同锁价或存在未终止合同时禁止改价。
    if (room.status === 'OCCUPIED' || room.status === 'CHECKING_OUT' || pricing?.pricingStatus === 'LOCKED_BY_CONTRACT' || activeContracts > 0) {
      throw new DomainHttpException(409, 'ROOM_RENT_LOCKED_BY_CONTRACT', '房间处于在租或退租中状态，单价已被合同锁定');
    }
    if (!room.readiness) {
      const readiness = await this.evaluateReadiness(tx, room.id);
      throw new DomainHttpException(409, 'ROOM_NOT_READY', readiness.message, [{ missingCount: readiness.missingCount, missingItems: readiness.missingItems }]);
    }
    // RQ-003 §5.2：首次定价 expectedVersion 必须为 null；更新必须携带当前版本。
    if (command.expectedVersion === null) {
      if (pricing) throw new DomainHttpException(409, 'VERSION_CONFLICT', '房间已定价，请刷新后重试', [{ expectedVersion: null, currentVersion: pricing.version }]);
    } else if (!pricing) {
      throw new DomainHttpException(409, 'VERSION_CONFLICT', '房间尚未定价，无法按指定版本更新', [{ expectedVersion: command.expectedVersion, currentVersion: null }]);
    } else {
      assertExpectedVersion(command.expectedVersion, pricing.version);
    }
    const policy = await this.pricingReadService.resolvePolicy(room.projectId, { buildingId: room.buildingId, roomId: room.id, layoutType: room.layoutType }, tx);
    const outcome = validateRoomPricing({ areaSqm: toMoneyStr(room.areaSqm), unitPrice: command.unitPrice, isFurnishedDecoration: room.isFurnishedDecoration, policy });
    if (!outcome.passed) {
      const [violation] = outcome.violations;
      if (violation) throw new DomainHttpException(400, violation.code, violation.message, [{ actual: violation.actual, limit: violation.limit }]);
      throw new DomainHttpException(400, 'PRICING_UNIT_PRICE_INVALID', '房间定价校验未通过');
    }
    const data = {
      unitPrice: command.unitPrice,
      monthlyRent: outcome.monthlyRent,
      appliedPublicUnitPrice: policy.publicUnitPrice,
      appliedAssessedRent: policy.assessedRent,
      appliedRefinedCapRatio: policy.refinedRentCapRatio,
      pricingStatus: 'PRICED' as const,
      pricedBy: actor.staffId,
      pricedAt: this.clock.now(),
    };
    let saved;
    if (pricing === null) {
      saved = await tx.roomPricing.create({ data: { roomId, projectId: room.projectId, ...data, version: 0 } });
    } else {
      const updated = await tx.roomPricing.updateMany({ where: { id: pricing.id, version: pricing.version }, data: { ...data, version: { increment: 1 } } });
      assertCasUpdated(updated.count, pricing.version);
      saved = await tx.roomPricing.findUniqueOrThrow({ where: { id: pricing.id } });
    }
    // RQ-004-1：首次定价且家具已配完时推进 UNCLEARED → AVAILABLE，并留房态历史（与家具配完共用房间锁）。
    if (pricing === null && room.status === 'UNCLEARED') {
      const transition = transitionRoomStatus({ fromStatus: room.status, event: 'PREPARE_READY', furnitureConfigured: room.readiness, priced: true });
      const advanced = await tx.room.updateMany({ where: { id: room.id, version: room.version }, data: { status: transition.toStatus, version: { increment: 1 } } });
      assertCasUpdated(advanced.count, room.version);
      await tx.roomStatusHistory.create({
        data: {
          projectId: room.projectId,
          roomId: room.id,
          fromStatus: room.status,
          toStatus: transition.toStatus,
          eventType: transition.event,
          actorType: 'INTERNAL_STAFF',
          actorId: actor.staffId,
          actorNameMasked: maskName(actor.staffId),
          reason: command.reason,
          idempotencyKey,
          occurredAt: this.clock.now(),
        },
      });
    }
    const beforePricing = pricing === null ? null : { unitPrice: pricing.unitPrice === null ? null : toMoneyStr(pricing.unitPrice), monthlyRent: pricing.monthlyRent === null ? null : toMoneyStr(pricing.monthlyRent), pricingStatus: pricing.pricingStatus, version: pricing.version };
    const afterPricing = { unitPrice: saved.unitPrice === null ? null : toMoneyStr(saved.unitPrice), monthlyRent: saved.monthlyRent === null ? null : toMoneyStr(saved.monthlyRent), pricingStatus: saved.pricingStatus, version: saved.version, appliedPublicUnitPrice: policy.publicUnitPrice, appliedAssessedRent: policy.assessedRent, appliedRefinedCapRatio: policy.refinedRentCapRatio };
    // RQ-003 §6.3：审计与业务写同一事务，审计失败整体回滚。
    await this.auditLogWriter.record(tx, {
      actor: { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles },
      actionCode: 'pricing:room_rent_update',
      resourceType: 'ROOM',
      resourceId: room.id,
      projectId: room.projectId,
      roomId: room.id,
      beforeSnapshot: beforePricing,
      afterSnapshot: afterPricing,
      money: { amountBefore: pricing?.monthlyRent == null ? '0.00' : toMoneyStr(pricing.monthlyRent), amountAfter: saved.monthlyRent == null ? '0.00' : toMoneyStr(saved.monthlyRent) },
      requestId,
      idempotencyKey,
      outcome: 'SUCCESS',
      reason: command.reason,
    });
    return toRoomPricingDetail(room, saved, policy, outcome.pendingCollectionFields);
  }

  private async evaluateReadiness(tx: Prisma.TransactionClient, roomId: string): Promise<ReturnType<typeof evaluateFurnitureReadiness>> {
    const items = await tx.roomFurnitureItem.findMany({ where: { roomId }, select: { name: true, category: true, quantity: true, status: true } });
    return evaluateFurnitureReadiness({ items });
  }
}
