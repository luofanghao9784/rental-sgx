import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { toMoneyStr } from '@sgx/domain-rules/money';
import {
  SmartMeterRuleError,
  calculateMeterReadingDeduction,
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
import { SMART_METER_GATEWAY_PORT, type SmartMeterGatewayPort } from '../notification/notification.rules';
import { buildEffectiveMeterTariff, meterTariffRuleScopeFilter } from './effective-tariff';
import { MeterAlertService } from './meter-alert.service';
import {
  METER_WRITE_IDEMPOTENCY_STORE,
  assertIdempotentResult,
  assertProjectInScope,
  fingerprint,
  loadMeterForWrite,
  toMeterAuditActor,
  updateMeterWithVersion,
  type IdempotentResult,
} from './meter-write-support';
import type { MeterSimulateReadingInput } from './smart-meter.schemas';

export interface MeterReadingView {
  readingId: string;
  deltaKwh: string;
  deductedAmount: string;
  balanceAfter: string;
  triggeredLowBalance: boolean;
  triggeredPowerOff: boolean;
  powerState: MeterPowerState;
  version: number;
}

const RULE_ERROR_STATUS: Record<SmartMeterRuleError['code'], number> = {
  METER_READING_REGRESSION: 400,
  METER_UTILITY_PRICE_PENDING: 409,
  INVALID_AMOUNT: 400,
};

/**
 * RQ-009 §6.2 POST /smart-meters/:meterId/simulate-reading：模拟桩读数扣费。
 * 权限由路由 RbacPermissionGuard（smart_meter:simulate_reading，当前全 PENDING -> 403）把关；
 * 服务层负责幂等、锁、version CAS、Decimal 扣费、归零断电与同事务审计。
 */
@Injectable()
export class MeterReadingService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditWriter: AuditLogWriter,
    @Inject(METER_WRITE_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
    @Inject(SMART_METER_GATEWAY_PORT) private readonly gateway: SmartMeterGatewayPort,
    private readonly alertService: MeterAlertService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(
      prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>,
    );
  }

  async simulateReading(
    meterId: string,
    input: MeterSimulateReadingInput,
    idempotencyKey: string,
    actor: InternalActorContext | undefined,
    requestId: string,
  ): Promise<MeterReadingView> {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未登录或会话已失效');
    const expectedFingerprint = fingerprint({ kind: 'meter-simulate-reading', meterId, ...input });
    const result = await executeGuardedWrite<IdempotentResult<MeterReadingView>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'smart_meter', resourceId: meterId },
      idempotencyScope: 'smart-meter:simulate-reading',
      idempotencyHeader: idempotencyKey,
      execute: async (tx) => {
        const meter = await loadMeterForWrite(tx.client, meterId);
        assertProjectInScope(actor, meter.projectId);
        if (meter.gatewayMode !== 'SIMULATED_STUB') {
          throw new DomainHttpException(409, 'METER_STUB_MODE_REQUIRED', '仅模拟桩网关支持模拟读数');
        }
        const rules = await tx.client.meterTariffRule.findMany({
          where: meterTariffRuleScopeFilter({ projectId: meter.projectId, buildingId: meter.buildingId, roomId: meter.roomId }),
        });
        const tariff = buildEffectiveMeterTariff(rules, {
          projectId: meter.projectId,
          buildingId: meter.buildingId,
          roomId: meter.roomId,
        });
        const outcome = this.deduct({
          prevReadingKwh: meter.lastReadingKwh.toString(),
          currReadingKwh: input.currReadingKwh,
          balanceBefore: toMoneyStr(meter.balanceYuan),
          tariff,
          currentPowerState: meter.powerState,
        });
        const readAt = this.clock.now();
        const record = await tx.client.meterReadingRecord.create({
          data: {
            projectId: meter.projectId,
            roomId: meter.roomId,
            meterId: meter.id,
            prevReadingKwh: outcome.prevReadingKwh,
            currReadingKwh: outcome.currReadingKwh,
            deltaKwh: outcome.deltaKwh,
            effectiveUnitPrice: outcome.effectiveUnitPrice ?? '0.0000',
            deductedAmount: outcome.deductedAmount,
            balanceBefore: outcome.balanceBefore,
            balanceAfter: outcome.balanceAfter,
            source: 'SIMULATED_STUB',
            idempotencyKey,
            readAt,
          },
        });
        if (outcome.triggeredPowerOff && meter.powerState !== 'OFF') {
          await this.gateway.cutOffPower({ meterId: meter.id, reason: 'BALANCE_DEPLETED', idempotencyKey });
          await tx.client.meterPowerCommand.create({
            data: {
              projectId: meter.projectId,
              meterId: meter.id,
              commandType: 'CUT_OFF',
              triggerReason: 'BALANCE_DEPLETED',
              gatewayMode: meter.gatewayMode,
              status: 'SUCCEEDED',
              idempotencyKey,
              executedAt: readAt,
            },
          });
        }
        const version = await updateMeterWithVersion(tx.client, meter, input.expectedVersion, {
          lastReadingKwh: outcome.currReadingKwh,
          lastReadAt: readAt,
          balanceYuan: outcome.balanceAfter,
          powerState: outcome.powerState,
        });
        const alertTarget = { id: meter.id, projectId: meter.projectId, roomId: meter.roomId };
        if (outcome.triggeredPowerOff) {
          await this.alertService.recordDepleted(tx.client, alertTarget, outcome.balanceAfter);
        } else if (outcome.triggeredLowBalance) {
          await this.alertService.recordLowBalance(tx.client, alertTarget, outcome.balanceAfter);
        }
        const deltaAmount = outcome.deductedAmount === '0.00' ? '0.00' : `-${outcome.deductedAmount}`;
        await this.auditWriter.record(tx.client, {
          actor: toMeterAuditActor({ actorType: actor.actorType, actorId: actor.staffId, roles: actor.roles }),
          actionCode: 'smart_meter:reading_deduct',
          resourceType: 'SMART_METER',
          resourceId: meter.id,
          projectId: meter.projectId,
          roomId: meter.roomId,
          beforeSnapshot: { lastReadingKwh: outcome.prevReadingKwh, balanceYuan: outcome.balanceBefore, powerState: meter.powerState, version: meter.version },
          afterSnapshot: { lastReadingKwh: outcome.currReadingKwh, balanceYuan: outcome.balanceAfter, powerState: outcome.powerState, version },
          money: { amountBefore: outcome.balanceBefore, amountAfter: outcome.balanceAfter, deltaAmount },
          requestId,
          idempotencyKey,
          outcome: 'SUCCESS',
        });
        return {
          fingerprint: expectedFingerprint,
          value: {
            readingId: record.id,
            deltaKwh: outcome.deltaKwh,
            deductedAmount: outcome.deductedAmount,
            balanceAfter: outcome.balanceAfter,
            triggeredLowBalance: outcome.triggeredLowBalance,
            triggeredPowerOff: outcome.triggeredPowerOff,
            powerState: outcome.powerState,
            version,
          },
        };
      },
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }

  private deduct(input: Parameters<typeof calculateMeterReadingDeduction>[0]) {
    try {
      return calculateMeterReadingDeduction(input);
    } catch (error) {
      if (error instanceof SmartMeterRuleError) {
        throw new DomainHttpException(RULE_ERROR_STATUS[error.code], error.code, error.message);
      }
      throw error;
    }
  }
}
