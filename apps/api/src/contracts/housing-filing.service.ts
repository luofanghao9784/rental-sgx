import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { ContractRuleError, transitionHousingFilingStatus, type HousingFilingStatus } from '@sgx/domain-rules/contract-rules';
import { maskName } from '@sgx/domain-rules/masking';
import { AuditLogWriter } from '../audit/audit-log.writer';
import type { InternalActorContext } from '../auth/auth.constants';
import { evaluatePermission } from '../auth/permission-matrix';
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
import { CONTRACT_IDEMPOTENCY_STORE } from './contract-params-write.service';
import type { HousingFilingTransitionBody } from './contract.schemas';

const OPERATION = 'contract:housing_filing';

interface IdempotentResult<T> { fingerprint: string; value: T; }
const fingerprint = (payload: unknown): string => JSON.stringify(payload);
function assertIdempotentResult<T>(result: IdempotentResult<T>, expectedFingerprint: string): T {
  if (result.fingerprint !== expectedFingerprint) throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一幂等键已用于不同的请求载荷');
  return result.value;
}
function toContractDomainError(error: unknown): never {
  if (error instanceof ContractRuleError) throw new DomainHttpException(error.statusCode, error.code, error.message);
  throw error;
}

export interface HousingFilingLogPayload {
  fromStatus: string; toStatus: string; filingNoSnapshot: string | null; reason: string | null;
  actorType: string; actorId: string; actorNameMasked: string; occurredAt: string;
}
export interface HousingFilingTransitionPayload {
  contractId: string; housingFilingStatus: string; housingFilingNo: string | null; version: number; log: HousingFilingLogPayload;
}

/**
 * RQ-006 §4.2/§5.2 住建备案五态流转：合同级 advisory lock → 幂等 → 权限/项目范围复验 →
 * expectedVersion CAS → 领域五态流转校验 → 落库 + 流水 + 审计（'contract:filing_status_change'）→ 提交。
 */
@Injectable()
export class HousingFilingService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogWriter: AuditLogWriter,
    @Inject(CONTRACT_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }

  async transitionHousingFiling(
    contractId: string,
    command: HousingFilingTransitionBody,
    idempotencyKey: string,
    actor: InternalActorContext | undefined,
    requestId: string,
  ): Promise<HousingFilingTransitionPayload> {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证的请求');
    const expectedFingerprint = fingerprint({ kind: 'contract_housing_filing:transition', contractId, command });
    const result = await executeGuardedWrite<IdempotentResult<HousingFilingTransitionPayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'contract', resourceId: contractId },
      idempotencyScope: 'contract_housing_filing:' + contractId,
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => ({
        fingerprint: expectedFingerprint,
        value: await this.applyTransition(tx.client, contractId, command, key, actor, requestId),
      }),
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }

  private async applyTransition(
    tx: Prisma.TransactionClient,
    contractId: string,
    command: HousingFilingTransitionBody,
    idempotencyKey: string,
    actor: InternalActorContext,
    requestId: string,
  ): Promise<HousingFilingTransitionPayload> {
    const contract = await tx.contract.findUnique({
      where: { id: contractId },
      select: { id: true, projectId: true, roomId: true, housingFilingStatus: true, housingFilingNo: true, version: true },
    });
    if (!contract) throw new DomainHttpException(404, 'NOT_FOUND', '合同不存在');
    if (actor.projectScope.mode === 'ASSIGNED_PROJECTS' && !actor.projectScope.projectIds.includes(contract.projectId)) {
      throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权操作该合同');
    }
    if (evaluatePermission(OPERATION, actor.roles) !== 'ALLOW') throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无住建备案操作权限');
    let transition;
    try {
      transition = transitionHousingFilingStatus({
        currentStatus: contract.housingFilingStatus as HousingFilingStatus,
        toStatus: command.toStatus,
        filingNo: command.filingNo ?? null,
      });
    } catch (error) {
      toContractDomainError(error);
    }
    assertExpectedVersion(command.expectedVersion, contract.version);
    const cas = await tx.contract.updateMany({
      where: { id: contract.id, version: contract.version },
      data: {
        housingFilingStatus: transition.toStatus,
        housingFilingNo: transition.filingNoSnapshot ?? contract.housingFilingNo,
        version: { increment: 1 },
      },
    });
    assertCasUpdated(cas.count);
    const saved = await tx.contract.findUniqueOrThrow({ where: { id: contract.id } });
    const log = await tx.contractHousingFilingLog.create({
      data: {
        projectId: contract.projectId,
        contractId: contract.id,
        fromStatus: transition.fromStatus,
        toStatus: transition.toStatus,
        filingNoSnapshot: transition.filingNoSnapshot ?? null,
        reason: command.reason,
        actorType: 'INTERNAL_STAFF',
        actorId: actor.staffId,
        actorNameMasked: maskName(actor.staffId),
        occurredAt: this.clock.now(),
      },
    });
    await this.auditLogWriter.record(tx, {
      actor: { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles },
      actionCode: 'contract:filing_status_change',
      resourceType: 'CONTRACT',
      resourceId: contract.id,
      projectId: contract.projectId,
      roomId: contract.roomId,
      beforeSnapshot: { housingFilingStatus: contract.housingFilingStatus, housingFilingNo: contract.housingFilingNo, version: contract.version },
      afterSnapshot: { housingFilingStatus: saved.housingFilingStatus, housingFilingNo: saved.housingFilingNo, version: saved.version },
      money: null,
      requestId,
      idempotencyKey,
      outcome: 'SUCCESS',
      reason: command.reason,
    });
    return {
      contractId: contract.id,
      housingFilingStatus: saved.housingFilingStatus,
      housingFilingNo: saved.housingFilingNo,
      version: saved.version,
      log: {
        fromStatus: log.fromStatus,
        toStatus: log.toStatus,
        filingNoSnapshot: log.filingNoSnapshot,
        reason: log.reason,
        actorType: log.actorType,
        actorId: log.actorId,
        actorNameMasked: log.actorNameMasked,
        occurredAt: log.occurredAt.toISOString(),
      },
    };
  }
}
