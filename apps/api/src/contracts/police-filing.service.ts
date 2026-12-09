import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type PoliceFilingStatus } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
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
import type { PoliceFilingUpdateBody } from './contract.schemas';

const OPERATION = 'contract:police_filing';

// TBD-RQ006-04：公安备案只记状态、不对接平台、不提醒；含 REGISTERED 与住建五态同构预留，不放开清空回 null。
const POLICE_FILING_STATUSES = ['REGISTERED', 'PENDING_ENTRY', 'ENTERED', 'UNDER_FINAL_REVIEW', 'FILED', 'FINAL_REVIEW_REJECTED'] as const;
type PoliceFilingStatusValue = (typeof POLICE_FILING_STATUSES)[number];
const isPoliceFilingStatus = (value: string): value is PoliceFilingStatusValue =>
  (POLICE_FILING_STATUSES as readonly string[]).includes(value);

interface IdempotentResult<T> { fingerprint: string; value: T; }
const fingerprint = (payload: unknown): string => JSON.stringify(payload);
function assertIdempotentResult<T>(result: IdempotentResult<T>, expectedFingerprint: string): T {
  if (result.fingerprint !== expectedFingerprint) throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一幂等键已用于不同的请求载荷');
  return result.value;
}

export interface PoliceFilingLogPayload {
  fromStatus: string | null; toStatus: string; reason: string | null;
  actorType: string; actorId: string; actorNameMasked: string; occurredAt: string;
}
export interface PoliceFilingUpdatePayload {
  contractId: string; policeFilingStatus: string; version: number; log: PoliceFilingLogPayload;
}

/**
 * RQ-006 §4.2/§5.2 公安备案状态记录：合同级 advisory lock → 幂等 → 项目范围/权限复验 →
 * 枚举合法性 + 重复同状态校验 → expectedVersion CAS → 落库 + 留痕 + 审计（'contract:police_filing_change'）。
 */
@Injectable()
export class PoliceFilingService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogWriter: AuditLogWriter,
    @Inject(CONTRACT_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }

  async updatePoliceFiling(
    contractId: string,
    command: PoliceFilingUpdateBody,
    idempotencyKey: string,
    actor: InternalActorContext | undefined,
    requestId: string,
  ): Promise<PoliceFilingUpdatePayload> {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证的请求');
    const expectedFingerprint = fingerprint({ kind: 'contract_police_filing:update', contractId, command });
    const result = await executeGuardedWrite<IdempotentResult<PoliceFilingUpdatePayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'contract', resourceId: contractId },
      idempotencyScope: 'contract_police_filing:' + contractId,
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => ({
        fingerprint: expectedFingerprint,
        value: await this.applyUpdate(tx.client, contractId, command, key, actor, requestId),
      }),
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }

  private async applyUpdate(
    tx: Prisma.TransactionClient,
    contractId: string,
    command: PoliceFilingUpdateBody,
    idempotencyKey: string,
    actor: InternalActorContext,
    requestId: string,
  ): Promise<PoliceFilingUpdatePayload> {
    const contract = await tx.contract.findUnique({
      where: { id: contractId },
      select: { id: true, projectId: true, roomId: true, policeFilingStatus: true, version: true },
    });
    if (!contract) throw new DomainHttpException(404, 'NOT_FOUND', '合同不存在');
    if (actor.projectScope.mode === 'ASSIGNED_PROJECTS' && !actor.projectScope.projectIds.includes(contract.projectId)) {
      throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权操作该合同');
    }
    if (evaluatePermission(OPERATION, actor.roles) !== 'ALLOW') throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无公安备案操作权限');
    if (!isPoliceFilingStatus(command.status)) throw new DomainHttpException(400, 'POLICE_FILING_STATUS_INVALID', '非法公安备案状态');
    if (contract.policeFilingStatus === command.status) {
      throw new DomainHttpException(409, 'POLICE_FILING_ALREADY_SET', '公安备案状态已登记为当前值，无需重复登记');
    }
    assertExpectedVersion(command.expectedVersion, contract.version);
    const cas = await tx.contract.updateMany({
      where: { id: contract.id, version: contract.version },
      data: { policeFilingStatus: command.status as PoliceFilingStatus, version: { increment: 1 } },
    });
    assertCasUpdated(cas.count);
    const saved = await tx.contract.findUniqueOrThrow({ where: { id: contract.id } });
    const log = await tx.contractPoliceFilingLog.create({
      data: {
        projectId: contract.projectId,
        contractId: contract.id,
        fromStatus: contract.policeFilingStatus,
        toStatus: command.status as PoliceFilingStatus,
        reason: command.reason,
        actorType: 'INTERNAL_STAFF',
        actorId: actor.staffId,
        actorNameMasked: maskName(actor.staffId),
        occurredAt: this.clock.now(),
      },
    });
    await this.auditLogWriter.record(tx, {
      actor: { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles },
      actionCode: 'contract:police_filing_change',
      resourceType: 'CONTRACT',
      resourceId: contract.id,
      projectId: contract.projectId,
      roomId: contract.roomId,
      beforeSnapshot: { policeFilingStatus: contract.policeFilingStatus, version: contract.version },
      afterSnapshot: { policeFilingStatus: saved.policeFilingStatus, version: saved.version },
      money: null,
      requestId,
      idempotencyKey,
      outcome: 'SUCCESS',
      reason: command.reason,
    });
    return {
      contractId: contract.id,
      policeFilingStatus: saved.policeFilingStatus ?? command.status,
      version: saved.version,
      log: {
        fromStatus: log.fromStatus,
        toStatus: log.toStatus,
        reason: log.reason,
        actorType: log.actorType,
        actorId: log.actorId,
        actorNameMasked: log.actorNameMasked,
        occurredAt: log.occurredAt.toISOString(),
      },
    };
  }
}
