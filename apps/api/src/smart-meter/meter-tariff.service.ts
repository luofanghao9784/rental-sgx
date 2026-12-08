import { Inject, Injectable } from '@nestjs/common';
import type { MeterTariffScopeType, Prisma } from '@prisma/client';
import { compareMoney, toDecimal, toMoneyStr, toRateStr } from '@sgx/domain-rules/money';
import type { EffectiveMeterTariff } from '@sgx/domain-rules/smart-meter';
import { AuditLogWriter } from '../audit/audit-log.writer';
import type { InternalActorContext } from '../auth/auth.constants';
import {
  PgAdvisoryLockAdapter,
  assertCasUpdated,
  assertExpectedVersion,
  executeGuardedWrite,
  nextVersion,
  type IdempotencyStorePort,
  type PrismaLikeClient,
} from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { buildEffectiveMeterTariff, meterTariffRuleScopeFilter, type MeterTariffScopeContext } from './effective-tariff';
import type { MeterTariffUpdateInput } from './smart-meter.schemas';

/** 电价写幂等记录存储令牌（main 尚无持久化幂等表，先进程内存储，见 PR 风险）。 */
export const METER_TARIFF_IDEMPOTENCY_STORE = Symbol('sgx:smart-meter:tariff-idempotencyStore');

interface IdempotentResult<T> {
  fingerprint: string;
  value: T;
}

export interface MeterTariffRuleView {
  ruleId: string;
  projectId: string;
  scopeType: MeterTariffScopeType;
  scopeId: string;
  utilityBasePrice: string | null;
  markupPerKwh: string | null;
  lowBalanceThreshold: string | null;
  version: number;
  updatedBy: string;
  updatedAt: string;
  effectiveTariff: EffectiveMeterTariff;
}

const fingerprint = (payload: unknown): string => JSON.stringify(payload);

function assertIdempotentResult<T>(result: IdempotentResult<T>, expectedFingerprint: string): T {
  if (result.fingerprint !== expectedFingerprint) {
    throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一 Idempotency-Key 不允许提交不同载荷');
  }
  return result.value;
}

function toView(
  rule: {
    id: string; projectId: string; scopeType: MeterTariffScopeType; scopeId: string; version: number; updatedBy: string; updatedAt: Date;
    utilityBasePrice: Prisma.Decimal | null; markupPerKwh: Prisma.Decimal | null; lowBalanceThreshold: Prisma.Decimal | null;
  },
  effectiveTariff: EffectiveMeterTariff,
): MeterTariffRuleView {
  return {
    ruleId: rule.id,
    projectId: rule.projectId,
    scopeType: rule.scopeType,
    scopeId: rule.scopeId,
    utilityBasePrice: rule.utilityBasePrice === null ? null : toRateStr(rule.utilityBasePrice),
    markupPerKwh: rule.markupPerKwh === null ? null : toRateStr(rule.markupPerKwh),
    lowBalanceThreshold: rule.lowBalanceThreshold === null ? null : toMoneyStr(rule.lowBalanceThreshold),
    version: rule.version,
    updatedBy: rule.updatedBy,
    updatedAt: rule.updatedAt.toISOString(),
    effectiveTariff,
  };
}

function auditSnapshot(rule: {
  utilityBasePrice: Prisma.Decimal | null; markupPerKwh: Prisma.Decimal | null; lowBalanceThreshold: Prisma.Decimal | null;
  version: number; scopeType: MeterTariffScopeType; scopeId: string;
}): Prisma.InputJsonObject {
  return {
    scopeType: rule.scopeType,
    scopeId: rule.scopeId,
    utilityBasePrice: rule.utilityBasePrice === null ? null : toRateStr(rule.utilityBasePrice),
    markupPerKwh: rule.markupPerKwh === null ? null : toRateStr(rule.markupPerKwh),
    lowBalanceThreshold: rule.lowBalanceThreshold === null ? null : toMoneyStr(rule.lowBalanceThreshold),
    version: rule.version,
  };
}

/**
 * RQ-009 §5.2/§6.2 三级电价写入：幂等键 + pg_advisory_xact_lock('meter_tariff', projectId) +
 * version CAS + 同事务审计。成功路径仅服务层可直调（路由受 smart_meter:config PENDING 保护，fail-closed 403）。
 */
@Injectable()
export class MeterTariffService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditWriter: AuditLogWriter,
    @Inject(METER_TARIFF_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }

  async updateTariff(
    projectId: string,
    input: MeterTariffUpdateInput,
    idempotencyKey: string,
    actor: InternalActorContext | undefined,
    requestId: string,
  ): Promise<MeterTariffRuleView> {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
    this.assertPriceInput(input);
    await this.assertScopeBelongsToProject(projectId, input.scopeType, input.scopeId);

    const expectedFingerprint = fingerprint({ kind: 'meter-tariff:update', projectId, ...input });
    const result = await executeGuardedWrite<IdempotentResult<MeterTariffRuleView>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'meter_tariff', resourceId: projectId },
      idempotencyScope: 'smart-meter:tariff-rule:update',
      idempotencyHeader: idempotencyKey,
      execute: async (tx) => {
        const existing = await tx.client.meterTariffRule.findUnique({
          where: {
            projectId_scopeType_scopeId: { projectId, scopeType: input.scopeType, scopeId: input.scopeId },
          },
        });
        const currentVersion = existing?.version ?? 0;
        assertExpectedVersion(input.expectedVersion, currentVersion, 'meterTariffRule');
        const updatedBy = actor.staffId;

        let saved: NonNullable<typeof existing>;
        if (existing === null) {
          saved = await tx.client.meterTariffRule.create({
            data: {
              projectId,
              scopeType: input.scopeType,
              scopeId: input.scopeId,
              utilityBasePrice: input.utilityBasePrice ?? null,
              markupPerKwh: input.markupPerKwh ?? null,
              lowBalanceThreshold: input.lowBalanceThreshold ?? null,
              updatedBy,
            },
          });
        } else {
          const data: Prisma.MeterTariffRuleUpdateManyMutationInput = { version: nextVersion(currentVersion), updatedBy };
          if (input.utilityBasePrice !== undefined) data.utilityBasePrice = input.utilityBasePrice;
          if (input.markupPerKwh !== undefined) data.markupPerKwh = input.markupPerKwh;
          if (input.lowBalanceThreshold !== undefined) data.lowBalanceThreshold = input.lowBalanceThreshold;
          const affected = await tx.client.meterTariffRule.updateMany({
            where: { id: existing.id, version: currentVersion }, data,
          });
          assertCasUpdated(affected.count, input.expectedVersion, 'meterTariffRule');
          saved = await tx.client.meterTariffRule.findUniqueOrThrow({ where: { id: existing.id } });
        }

        const context = await this.resolveScopeContext(tx.client, projectId, input.scopeType, input.scopeId);
        const rules = await tx.client.meterTariffRule.findMany({ where: meterTariffRuleScopeFilter(context) });
        const effectiveTariff = buildEffectiveMeterTariff(rules, context);
        await this.auditWriter.record(tx.client, {
          actor: {
            actorType: 'INTERNAL_STAFF',
            actorId: actor.staffId,
            actorName: actor.staffId,
            actorRoles: actor.roles,
          },
          actionCode: 'smart_meter:tariff_update',
          resourceType: 'SMART_METER',
          resourceId: saved.id,
          projectId,
          roomId: input.scopeType === 'ROOM' ? input.scopeId : undefined,
          beforeSnapshot: existing === null ? null : auditSnapshot(existing),
          afterSnapshot: auditSnapshot(saved),
          requestId,
          idempotencyKey,
          outcome: 'SUCCESS',
        });

        return { fingerprint: expectedFingerprint, value: toView(saved, effectiveTariff) };
      },
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }

  private assertPriceInput(input: MeterTariffUpdateInput): void {
    if (input.utilityBasePrice != null && toDecimal(input.utilityBasePrice).lte(0)) {
      throw new DomainHttpException(400, 'VALIDATION_ERROR', 'utilityBasePrice 必须大于 0');
    }
    if (input.markupPerKwh != null && toDecimal(input.markupPerKwh).lt(0)) {
      throw new DomainHttpException(400, 'VALIDATION_ERROR', 'markupPerKwh 必须大于等于 0');
    }
    if (input.lowBalanceThreshold != null && compareMoney(input.lowBalanceThreshold, '0.00') <= 0) {
      throw new DomainHttpException(400, 'VALIDATION_ERROR', 'lowBalanceThreshold 必须大于 0.00');
    }
  }

  private async assertScopeBelongsToProject(projectId: string, scopeType: MeterTariffScopeType, scopeId: string): Promise<void> {
    if (scopeType === 'PROJECT') {
      if (scopeId !== projectId) throw new DomainHttpException(400, 'VALIDATION_ERROR', 'PROJECT 级电价的 scopeId 必须等于 projectId');
      return;
    }
    if (scopeType === 'BUILDING') {
      const building = await this.prisma.building.findUnique({ where: { id: scopeId }, select: { projectId: true } });
      if (!building || building.projectId !== projectId) {
        throw new DomainHttpException(400, 'VALIDATION_ERROR', 'scopeId 不属于该项目');
      }
      return;
    }
    const room = await this.prisma.room.findUnique({ where: { id: scopeId }, select: { projectId: true } });
    if (!room || room.projectId !== projectId) {
      throw new DomainHttpException(400, 'VALIDATION_ERROR', 'scopeId 不属于该项目');
    }
  }

  private async resolveScopeContext(
    client: Prisma.TransactionClient,
    projectId: string,
    scopeType: MeterTariffScopeType,
    scopeId: string,
  ): Promise<MeterTariffScopeContext> {
    if (scopeType === 'PROJECT') return { projectId, buildingId: null, roomId: null };
    if (scopeType === 'BUILDING') return { projectId, buildingId: scopeId, roomId: null };
    const room = await client.room.findUniqueOrThrow({ where: { id: scopeId }, select: { buildingId: true } });
    return { projectId, buildingId: room.buildingId, roomId: scopeId };
  }
}
