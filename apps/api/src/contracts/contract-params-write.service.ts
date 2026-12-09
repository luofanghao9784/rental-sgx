import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { ContractRuleError, buildContractParameterSnapshot } from '@sgx/domain-rules/contract-rules';
import { maskName } from '@sgx/domain-rules/masking';
import { toMoneyStr, toRateStr } from '@sgx/domain-rules/money';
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
import { ContractParamsService, type ContractParamsPayload } from './contract-params.service';
import type { ContractParamsUpdateBody } from './contract.schemas';

/** 幂等记录存储注入令牌：当前 main 无统一持久化幂等表，先用进程内存储（同 PricingModule 口径）。 */
export const CONTRACT_IDEMPOTENCY_STORE = Symbol('sgx:contract:idempotencyStore');

interface IdempotentResult<T> { fingerprint: string; value: T; }
const fingerprint = (payload: unknown): string => JSON.stringify(payload);

function assertIdempotentResult<T>(result: IdempotentResult<T>, expectedFingerprint: string): T {
  if (result.fingerprint !== expectedFingerprint) throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一幂等键已用于不同的请求载荷');
  return result.value;
}
/** RQ-006 §4.1 默认定金 500.00：PUT 请求体按 Spec §6.1 不含 earnestAmount，首次建配置时落该默认值。 */
const DEFAULT_EARNEST_AMOUNT = '500.00';

function toContractDomainError(error: unknown): never {
  if (error instanceof ContractRuleError) throw new DomainHttpException(error.statusCode, error.code, error.message);
  throw error;
}

function configAuditSnapshot(config: {
  lessorName: string; entrustPartyId: string | null; leaseTermMonths: number; paymentMethod: string;
  payAheadDays: number; depositAmount: Prisma.Decimal; overdueDailyRate: Prisma.Decimal;
  terminationOverdueDays: number; depositRefundDays: number; roundPartialMonthUp: boolean;
  earnestAmount: Prisma.Decimal; version: number;
}): Record<string, unknown> {
  return {
    lessorName: config.lessorName, entrustPartyId: config.entrustPartyId, leaseTermMonths: config.leaseTermMonths,
    paymentMethod: config.paymentMethod, payAheadDays: config.payAheadDays,
    depositAmount: toMoneyStr(config.depositAmount), overdueDailyRate: toRateStr(config.overdueDailyRate),
    terminationOverdueDays: config.terminationOverdueDays, depositRefundDays: config.depositRefundDays,
    roundPartialMonthUp: config.roundPartialMonthUp, earnestAmount: toMoneyStr(config.earnestAmount), version: config.version,
  };
}

/**
 * 合同参数配置写服务（RQ-006 §5.2）：项目级参数锁 → 幂等 → expectedVersion CAS → 落库 →
 * 同事务追加版本流水与审计（'contract:param_update'）→ 幂等记录 → 提交；失败整体回滚。
 */
@Injectable()
export class ContractParamsWriteService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogWriter: AuditLogWriter,
    private readonly contractParamsService: ContractParamsService,
    @Inject(CONTRACT_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(
      prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>,
    );
  }

  async updateProjectContractParams(
    projectId: string,
    command: ContractParamsUpdateBody,
    idempotencyKey: string,
    actor: InternalActorContext | undefined,
    requestId: string,
  ): Promise<ContractParamsPayload> {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证的请求');
    const expectedFingerprint = fingerprint({ kind: 'contract_params:update', projectId, command });
    const result = await executeGuardedWrite<IdempotentResult<ContractParamsPayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'contract_param', resourceId: projectId },
      idempotencyScope: 'contract_params_write:' + projectId,
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => ({
        fingerprint: expectedFingerprint,
        value: await this.applyUpdate(tx.client, projectId, command, key, actor, requestId),
      }),
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }

  private async applyUpdate(
    tx: Prisma.TransactionClient,
    projectId: string,
    command: ContractParamsUpdateBody,
    idempotencyKey: string,
    actor: InternalActorContext,
    requestId: string,
  ): Promise<ContractParamsPayload> {
    const project = await tx.project.findUnique({ where: { id: projectId }, select: { id: true } });
    if (!project) throw new DomainHttpException(404, 'PROJECT_NOT_FOUND', '项目不存在');
    if (command.entrustPartyId) {
      const entrustParty = await tx.entrustParty.findUnique({ where: { id: command.entrustPartyId }, select: { id: true } });
      if (!entrustParty) throw new DomainHttpException(400, 'CONTRACT_PARAM_REQUIRED', '委托方不存在或未登记');
    }
    let snapshot;
    try {
      snapshot = buildContractParameterSnapshot({ ...command, parameterConfigVersion: 1 });
    } catch (error) {
      toContractDomainError(error);
    }
    const existing = await tx.contractParameterConfig.findUnique({ where: { projectId } });
    if (command.expectedVersion === null) {
      if (existing) throw new DomainHttpException(409, 'VERSION_CONFLICT', '参数配置已存在，需携带 expectedVersion 更新');
    } else if (!existing) {
      throw new DomainHttpException(409, 'VERSION_CONFLICT', '参数配置尚未创建');
    } else {
      assertExpectedVersion(command.expectedVersion, existing.version);
    }
    const data = {
      lessorName: command.lessorName,
      entrustPartyId: command.entrustPartyId ?? existing?.entrustPartyId ?? null,
      leaseTermMonths: command.leaseTermMonths,
      paymentMethod: 'QUARTERLY' as const,
      payAheadDays: command.payAheadDays,
      depositAmount: new Prisma.Decimal(command.depositAmount),
      overdueDailyRate: new Prisma.Decimal(command.overdueDailyRate),
      terminationOverdueDays: command.terminationOverdueDays,
      depositRefundDays: command.depositRefundDays,
      roundPartialMonthUp: command.roundPartialMonthUp,
      earnestAmount: existing?.earnestAmount ?? new Prisma.Decimal(DEFAULT_EARNEST_AMOUNT),
    };
    let saved;
    if (!existing) {
      saved = await tx.contractParameterConfig.create({ data: { ...data, projectId, version: 0 } });
    } else {
      const cas = await tx.contractParameterConfig.updateMany({
        where: { id: existing.id, version: existing.version },
        data: { ...data, version: { increment: 1 } },
      });
      assertCasUpdated(cas.count);
      saved = await tx.contractParameterConfig.findUniqueOrThrow({ where: { id: existing.id } });
    }
    await tx.contractParameterRevision.create({
      data: {
        configId: saved.id,
        version: saved.version + 1,
        snapshot: { ...snapshot, parameterConfigVersion: saved.version + 1 },
        reason: command.reason,
        actorType: 'INTERNAL_STAFF',
        actorId: actor.staffId,
        occurredAt: this.clock.now(),
      },
    });
    await this.auditLogWriter.record(tx, {
      actor: { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles },
      actionCode: 'contract:param_update',
      resourceType: 'CONTRACT',
      resourceId: saved.id,
      projectId,
      roomId: null,
      beforeSnapshot: existing ? configAuditSnapshot(existing) : null,
      afterSnapshot: configAuditSnapshot(saved),
      money: null,
      requestId,
      idempotencyKey,
      outcome: 'SUCCESS',
      reason: command.reason,
    });
    return this.contractParamsService.getProjectContractParams(projectId, tx);
  }
}
