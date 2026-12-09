import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type ContractLifecycleAction, type ContractStatus, type InternalRoleCode } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { ContractRuleError, transitionContractLifecycle } from '@sgx/domain-rules/contract-rules';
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
import type { ContractLifecycleBody } from './contract.schemas';

// RQ-006 §4.2/§6.3：生命周期四动作对应 P-03 审计动作码（AMEND/RENEW/TERMINATE/RESCIND）。
const ACTION_CODES: Record<ContractLifecycleAction, string> = {
  CREATE: 'contract:create',
  AMEND: 'contract:amend',
  RENEW: 'contract:renew',
  TERMINATE: 'contract:terminate',
  RESCIND: 'contract:rescind',
};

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

export interface ContractLifecycleLogPayload {
  fromStatus: string; toStatus: string; action: string; targetContractId: string | null;
  reason: string; actorType: string; actorId: string; actorNameMasked: string; occurredAt: string;
}
export interface ContractLifecyclePayload {
  contractId: string; status: ContractStatus; action: ContractLifecycleAction;
  idempotent: boolean; version: number; log: ContractLifecycleLogPayload | null;
}

/**
 * RQ-006 §4.2/§5.2 合同生命周期写服务。
 * 锁 pg_advisory_xact_lock('contract', contractId) + 幂等 + expectedVersion CAS + 同事务 ContractLifecycleLog/审计；
 * RESCIND 对已 RESCINDED 合同幂等 200 且不重复写历史；RENEW 仅关联既有续租子合同（不重复生成），目标无效 409。
 */
@Injectable()
export class ContractLifecycleService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogWriter: AuditLogWriter,
    @Inject(CONTRACT_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(this.prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }

  async applyLifecycle(
    contractId: string,
    command: ContractLifecycleBody,
    idempotencyKey: string | undefined,
    actor: InternalActorContext | undefined,
    requestId: string,
  ): Promise<ContractLifecyclePayload> {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证的访问令牌');
    const expectedFingerprint = fingerprint({ kind: 'contract_lifecycle:apply', contractId, command });
    const result = await executeGuardedWrite<IdempotentResult<ContractLifecyclePayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'contract', resourceId: contractId },
      idempotencyScope: 'contract_lifecycle:' + contractId,
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => ({ fingerprint: expectedFingerprint, value: await this.applyTransition(tx.client, contractId, command, actor, requestId, key) }),
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }

  private async applyTransition(
    tx: Prisma.TransactionClient,
    contractId: string,
    command: ContractLifecycleBody,
    actor: InternalActorContext,
    requestId: string,
    idempotencyKey: string,
  ): Promise<ContractLifecyclePayload> {
    const contract = await tx.contract.findUnique({
      where: { id: contractId },
      select: { id: true, projectId: true, roomId: true, status: true, version: true },
    });
    if (!contract) throw new DomainHttpException(404, 'NOT_FOUND', '合同不存在');
    this.assertProjectScope(contract.projectId, actor);
    if (evaluatePermission('contract:write', actor.roles as readonly InternalRoleCode[]) !== 'ALLOW') {
      throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权变更合同生命周期');
    }
    const transition = (() => {
      try {
        return transitionContractLifecycle({ currentStatus: contract.status, action: command.action });
      } catch (error) {
        return toContractDomainError(error);
      }
    })();
    if (transition.idempotent) {
      return { contractId: contract.id, status: contract.status, action: transition.action, idempotent: true, version: contract.version, log: null };
    }
    if (transition.action === 'RENEW') {
      await this.assertRenewTarget(tx, contract, command.targetContractId);
    }
    assertExpectedVersion(command.expectedVersion, contract.version, '合同版本');
    const updated = await tx.contract.updateMany({
      where: { id: contract.id, version: contract.version },
      data: { status: transition.toStatus, version: { increment: 1 } },
    });
    assertCasUpdated(updated.count, contract.version, '合同版本');
    const saved = await tx.contract.findUniqueOrThrow({ where: { id: contract.id }, select: { status: true, version: true } });
    const log = await tx.contractLifecycleLog.create({
      data: {
        projectId: contract.projectId,
        contractId: contract.id,
        action: transition.action,
        fromStatus: transition.fromStatus,
        toStatus: transition.toStatus,
        targetContractId: command.targetContractId ?? null,
        reason: command.reason,
        idempotencyKey,
        actorType: 'INTERNAL_STAFF',
        actorId: actor.staffId,
        actorNameMasked: maskName(actor.staffId),
        occurredAt: this.clock.now(),
      },
    });
    await this.auditLogWriter.record(tx, {
      actor: { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles },
      actionCode: ACTION_CODES[transition.action],
      resourceType: 'CONTRACT',
      resourceId: contract.id,
      projectId: contract.projectId,
      roomId: contract.roomId,
      beforeSnapshot: { status: contract.status, version: contract.version },
      afterSnapshot: { status: saved.status, version: saved.version },
      money: null,
      requestId,
      idempotencyKey,
      outcome: 'SUCCESS',
      reason: command.reason,
    });
    return {
      contractId: contract.id,
      status: saved.status,
      action: transition.action,
      idempotent: false,
      version: saved.version,
      log: {
        fromStatus: log.fromStatus ?? transition.fromStatus,
        toStatus: log.toStatus,
        action: log.action,
        targetContractId: log.targetContractId ?? null,
        reason: log.reason ?? command.reason,
        actorType: log.actorType,
        actorId: log.actorId,
        actorNameMasked: log.actorNameMasked,
        occurredAt: log.occurredAt.toISOString(),
      },
    };
  }

  /** 续租必须关联 #194 /renew 已生成的子合同（parentContractId=当前合同），否则 409 CONTRACT_STATUS_TRANSITION_INVALID。 */
  private async assertRenewTarget(
    tx: Prisma.TransactionClient,
    contract: { id: string; projectId: string },
    targetContractId: string | undefined,
  ): Promise<void> {
    if (!targetContractId) throw new DomainHttpException(409, 'CONTRACT_STATUS_TRANSITION_INVALID', '续租必须关联已生成的续租合同');
    const target = await tx.contract.findUnique({ where: { id: targetContractId }, select: { id: true, projectId: true, parentContractId: true } });
    if (!target || target.projectId !== contract.projectId || target.parentContractId !== contract.id) {
      throw new DomainHttpException(409, 'CONTRACT_STATUS_TRANSITION_INVALID', '续租目标合同无效');
    }
  }

  private assertProjectScope(projectId: string, actor: InternalActorContext): void {
    if (actor.projectScope.mode === 'ALL_PROJECTS') return;
    if (!actor.projectScope.projectIds.includes(projectId)) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该项目数据');
  }
}
