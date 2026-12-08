import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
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
import {
  SMART_METER_GATEWAY_PORT,
  type MeterGatewayPowerState,
  type SmartMeterGatewayPort,
} from '../notification/notification.rules';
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
import type { MeterPowerControlInput } from './smart-meter.schemas';

export interface MeterPowerControlView {
  commandId: string;
  powerState: MeterGatewayPowerState;
  version: number;
}

const POWER_AUDIT_ACTION = {
  CUT_OFF: 'meter:power_off',
  RESTORE: 'meter:power_restore',
} as const;

/**
 * RQ-009 §6.2 POST /smart-meters/:meterId/power-control 手动控电。
 * 权限由路由 RbacPermissionGuard（smart_meter:power_control，当前全 PENDING -> 403 fail-closed）把关；
 * 服务层只做数据范围、幂等、锁、version CAS、网关调用与同事务审计。
 */
@Injectable()
export class MeterPowerService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditWriter: AuditLogWriter,
    @Inject(METER_WRITE_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
    @Inject(SMART_METER_GATEWAY_PORT) private readonly gateway: SmartMeterGatewayPort,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(
      prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>,
    );
  }

  async controlPower(
    meterId: string,
    input: MeterPowerControlInput,
    idempotencyKey: string,
    actor: InternalActorContext | undefined,
    requestId: string,
  ): Promise<MeterPowerControlView> {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未登录或会话已失效');
    const expectedFingerprint = fingerprint({
      kind: 'meter-power-control',
      meterId,
      action: input.action,
      reason: input.reason,
      expectedVersion: input.expectedVersion,
    });
    const result = await executeGuardedWrite<IdempotentResult<MeterPowerControlView>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'smart_meter', resourceId: meterId },
      idempotencyScope: 'smart-meter:power-control',
      idempotencyHeader: idempotencyKey,
      execute: async (tx) => {
        const meter = await loadMeterForWrite(tx.client, meterId);
        assertProjectInScope(actor, meter.projectId);
        const gatewayResult =
          input.action === 'CUT_OFF'
            ? await this.gateway.cutOffPower({ meterId: meter.id, reason: 'MANUAL', idempotencyKey })
            : await this.gateway.restorePower({ meterId: meter.id, reason: 'MANUAL', idempotencyKey });
        const command = await tx.client.meterPowerCommand.create({
          data: {
            projectId: meter.projectId,
            meterId: meter.id,
            commandType: input.action,
            triggerReason: 'MANUAL',
            gatewayMode: meter.gatewayMode,
            status: 'SUCCEEDED',
            idempotencyKey,
            executedAt: this.clock.now(),
          },
        });
        const version = await updateMeterWithVersion(tx.client, meter, input.expectedVersion, {
          powerState: gatewayResult.powerState,
        });
        await this.auditWriter.record(tx.client, {
          actor: toMeterAuditActor({ actorType: actor.actorType, actorId: actor.staffId, roles: actor.roles }),
          actionCode: POWER_AUDIT_ACTION[input.action],
          resourceType: 'SMART_METER',
          resourceId: meter.id,
          projectId: meter.projectId,
          roomId: meter.roomId,
          beforeSnapshot: { powerState: meter.powerState, version: meter.version },
          afterSnapshot: { powerState: gatewayResult.powerState, version },
          requestId,
          idempotencyKey,
          outcome: 'SUCCESS',
        });
        return {
          fingerprint: expectedFingerprint,
          value: { commandId: command.id, powerState: gatewayResult.powerState, version },
        };
      },
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }
}