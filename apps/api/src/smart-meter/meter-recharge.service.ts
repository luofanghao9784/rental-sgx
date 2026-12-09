import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { toMoneyStr } from '@sgx/domain-rules/money';
import {
  SmartMeterRuleError,
  calculateMeterRecharge,
  type MeterPowerState,
} from '@sgx/domain-rules/smart-meter';
import { AuditLogWriter } from '../audit/audit-log.writer';
import type { InternalActorContext } from '../auth/auth.constants';
import {
  PgAdvisoryLockAdapter,
  executeGuardedWrite,
  type IdempotencyStorePort,
  type PrismaLikeClient,
} from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import type { UnifiedActorContext } from '../external-auth/external-auth.constants';
import { SMART_METER_GATEWAY_PORT, type SmartMeterGatewayPort } from '../notification/notification.rules';
import { buildEffectiveMeterTariff, meterTariffRuleScopeFilter } from './effective-tariff';
import { MeterAlertService } from './meter-alert.service';
import {
  METER_WRITE_IDEMPOTENCY_STORE,
  assertIdempotentResult,
  assertInternalPermission,
  assertProjectInScope,
  fingerprint,
  loadMeterForWrite,
  toMeterAuditActor,
  updateMeterWithVersion,
  type IdempotentResult,
} from './meter-write-support';
import type { MeterRechargeInput } from './smart-meter.schemas';
import { SMART_METER_TENANT_ROOM_ACCESS_PORT, type MeterTenantRoomAccessPort } from './tenant-room-access.port';

export interface MeterRechargeView {
  rechargeId: string;
  balanceBefore: string;
  balanceAfter: string;
  powerRestored: boolean;
  powerState: MeterPowerState;
  version: number;
}

/**
 * RQ-009 §6.2 充值：幂等键 + pg_advisory_xact_lock('smart_meter', meterId) + version CAS +
 * 同事务流水/审计；余额跨过 0.00 时调用网关复电并记录 MeterPowerCommand。
 */
@Injectable()
export class MeterRechargeService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditWriter: AuditLogWriter,
    @Inject(METER_WRITE_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
    @Inject(SMART_METER_GATEWAY_PORT) private readonly gateway: SmartMeterGatewayPort,
    @Inject(SMART_METER_TENANT_ROOM_ACCESS_PORT) private readonly tenantRoomAccessPort: MeterTenantRoomAccessPort,
    private readonly alertService: MeterAlertService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }

  async recharge(
    meterId: string,
    input: MeterRechargeInput,
    idempotencyKey: string,
    actor: UnifiedActorContext | undefined,
    requestId: string,
  ): Promise<MeterRechargeView> {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
    const expectedFingerprint = fingerprint({ kind: 'meter-recharge', meterId, ...input });

    const result = await executeGuardedWrite<IdempotentResult<MeterRechargeView>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'smart_meter', resourceId: meterId },
      idempotencyScope: 'smart-meter:recharge',
      idempotencyHeader: idempotencyKey,
      execute: async (tx) => {
        const meter = await loadMeterForWrite(tx.client, meterId);
        await this.assertRechargeAccess(actor, meter);
        const rules = await tx.client.meterTariffRule.findMany({
          where: meterTariffRuleScopeFilter({ projectId: meter.projectId, buildingId: meter.buildingId, roomId: meter.roomId }),
        });
        const tariff = buildEffectiveMeterTariff(rules, {
          projectId: meter.projectId,
          buildingId: meter.buildingId,
          roomId: meter.roomId,
        });
        const outcome = this.calculate({
          balanceBefore: toMoneyStr(meter.balanceYuan),
          amount: input.amount,
          currentPowerState: meter.powerState,
          lowBalanceThreshold: tariff.lowBalanceThreshold,
        });
        const rechargedAt = this.clock.now();
        const record = await tx.client.meterRechargeRecord.create({
          data: {
            projectId: meter.projectId,
            roomId: meter.roomId,
            meterId: meter.id,
            tenantProfileId: actor.tenantProfileId ?? null,
            amount: outcome.amount,
            balanceBefore: outcome.balanceBefore,
            balanceAfter: outcome.balanceAfter,
            channel: input.channel,
            idempotencyKey,
            operatorType: actor.actorType,
            operatorId: actor.actorId,
            rechargedAt,
          },
        });
        if (meter.powerState === 'OFF' && outcome.powerState === 'ON') {
          await this.gateway.restorePower({ meterId: meter.id, reason: 'RECHARGED', idempotencyKey });
          await tx.client.meterPowerCommand.create({
            data: {
              projectId: meter.projectId,
              meterId: meter.id,
              commandType: 'RESTORE',
              triggerReason: 'RECHARGED',
              gatewayMode: meter.gatewayMode,
              status: 'SUCCEEDED',
              idempotencyKey,
              executedAt: rechargedAt,
            },
          });
        }
        const version = await updateMeterWithVersion(tx.client, meter, input.expectedVersion, {
          balanceYuan: outcome.balanceAfter,
          powerState: outcome.powerState,
        });
        await this.alertService.resolveOnRecharge(
          tx.client,
          { id: meter.id, projectId: meter.projectId, roomId: meter.roomId },
          outcome.balanceAfter,
        );
        await this.auditWriter.record(tx.client, {
          actor: toMeterAuditActor(actor),
          actionCode: 'smart_meter:recharge',
          resourceType: 'SMART_METER',
          resourceId: meter.id,
          projectId: meter.projectId,
          roomId: meter.roomId,
          beforeSnapshot: { balanceYuan: outcome.balanceBefore, powerState: meter.powerState, version: meter.version },
          afterSnapshot: { balanceYuan: outcome.balanceAfter, powerState: outcome.powerState, version },
          money: { amountBefore: outcome.balanceBefore, amountAfter: outcome.balanceAfter, deltaAmount: outcome.amount },
          requestId,
          idempotencyKey,
          outcome: 'SUCCESS',
        });
        const value: MeterRechargeView = {
          rechargeId: record.id,
          balanceBefore: outcome.balanceBefore,
          balanceAfter: outcome.balanceAfter,
          powerRestored: outcome.powerRestored,
          powerState: outcome.powerState,
          version,
        };
        return { fingerprint: expectedFingerprint, value };
      },
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }

  private async assertRechargeAccess(
    actor: UnifiedActorContext,
    meter: { projectId: string; roomId: string },
  ): Promise<void> {
    assertProjectInScope(actor, meter.projectId);
    if (actor.actorType === 'INTERNAL_STAFF') {
      assertInternalPermission(actor as InternalActorContext, 'smart_meter:recharge');
      return;
    }
    if (actor.externalSubjectType !== 'TENANT' || !actor.tenantProfileId) {
      throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权为该电表充值');
    }
    const allowed = await this.tenantRoomAccessPort.canAccessTenantRoom({
      tenantProfileId: actor.tenantProfileId,
      projectId: meter.projectId,
      roomId: meter.roomId,
    });
    if (!allowed) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权为该电表充值');
  }

  private calculate(input: Parameters<typeof calculateMeterRecharge>[0]): ReturnType<typeof calculateMeterRecharge> {
    try {
      return calculateMeterRecharge(input);
    } catch (error) {
      if (error instanceof SmartMeterRuleError) {
        throw new DomainHttpException(400, error.code, error.message);
      }
      throw error;
    }
  }
}