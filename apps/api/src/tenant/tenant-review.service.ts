import { Inject, Injectable } from '@nestjs/common';
import type { InternalRoleCode, Prisma, TenantQualificationStage } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { maskName } from '@sgx/domain-rules/masking';
import { AuditLogWriter } from '../audit/audit-log.writer';
import type { InternalActorContext } from '../auth/auth.constants';
import {
  PgAdvisoryLockAdapter, assertCasUpdated, executeGuardedWrite,
  type AdvisoryLockKey, type IdempotencyStorePort, type PrismaLikeClient,
} from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import {
  assertReviewOpinion, assertReviewOrder, nextTenantStage,
  type ReviewConclusion, type TenantReviewStage,
} from './tenant-review.rules';
import type { TenantFinalReviewInput, TenantInitialReviewInput } from './tenant-review.schemas';
import { TENANT_IDEMPOTENCY_STORE } from './tenant-write.service';

const OCCUPYING_STAGES: readonly TenantQualificationStage[] = ['PENDING_INITIAL', 'PENDING_FINAL', 'APPROVED'];
const ACTIVE_CONTRACT_STATUSES = ['ACTIVE', 'RENEWED'] as const;
const REVIEW_PERMISSION_CODE: Readonly<Record<TenantReviewStage, string>> = {
  INITIAL: 'tenant:initial_review',
  FINAL: 'tenant:final_review',
};

interface IdempotentResult<T> { fingerprint: string; value: T }
const fingerprint = (payload: unknown): string => JSON.stringify(payload);
function assertIdempotentResult<T>(result: IdempotentResult<T>, expectedFingerprint: string): T {
  if (result.fingerprint !== expectedFingerprint) throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一 Idempotency-Key 不允许提交不同载荷');
  return result.value;
}
function pickReviewerRole(roles: readonly InternalRoleCode[]): InternalRoleCode {
  const role = roles[0];
  if (!role) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号未授予内部角色，无法记录审核人角色');
  return role;
}

export interface TenantReviewRecordView {
  id: string;
  reviewStage: TenantReviewStage;
  conclusion: ReviewConclusion;
  opinion: string;
  reviewerRole: InternalRoleCode;
  reviewerNameMasked: string;
  reviewedAt: Date;
}
export interface TenantReviewResult {
  tenantId: string;
  stage: TenantQualificationStage;
  version: number;
  reviewRecord: TenantReviewRecordView;
}

/**
 * RQ-005 §5.3 两级审核状态机服务（§9.2 PR-5）：
 * 初审 PENDING_INITIAL→PENDING_FINAL/REJECTED，终审 PENDING_FINAL→APPROVED/REJECTED；
 * 锁 tenant_qualification（终审额外锁 household_blind_index）→ 版本校验 → 状态机校验 → 一家庭一间家庭复核（仅终审通过）→
 * 家庭/租客 version CAS → TenantReviewRecord + P-03 审计同事务，任一失败整体回滚且幂等键重放返回首次结果。
 */
@Injectable()
export class TenantReviewService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(TENANT_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
    private readonly auditWriter: AuditLogWriter,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }

  /** POST /tenants/:tenantId/reviews/initial（§6.1）：初审通过进入终审，驳回直接终止。 */
  reviewInitial(
    tenantId: string,
    input: TenantInitialReviewInput,
    idempotencyKey: string | undefined,
    actor: InternalActorContext | undefined,
    requestId: string,
  ): Promise<TenantReviewResult> {
    return this.review('INITIAL', tenantId, input, idempotencyKey, actor, requestId);
  }

  /** POST /tenants/:tenantId/reviews/final（§6.1）：终审通过需通过一家庭一间复核，驳回不受该阻断。 */
  reviewFinal(
    tenantId: string,
    input: TenantFinalReviewInput,
    idempotencyKey: string | undefined,
    actor: InternalActorContext | undefined,
    requestId: string,
  ): Promise<TenantReviewResult> {
    return this.review('FINAL', tenantId, input, idempotencyKey, actor, requestId);
  }

  private async review(
    reviewStage: TenantReviewStage,
    tenantId: string,
    input: TenantInitialReviewInput | TenantFinalReviewInput,
    idempotencyKey: string | undefined,
    actor: InternalActorContext | undefined,
    requestId: string,
  ): Promise<TenantReviewResult> {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
    // 服务层再次校验驳回意见（HTTP 契约层已校验一次，防止内部调用绕过 §6.1）。
    const opinion = assertReviewOpinion(reviewStage, input.conclusion, input.opinion);
    const externalRefNo = reviewStage === 'FINAL' ? ((input as TenantFinalReviewInput).externalRefNo ?? null) : null;
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true, projectId: true, householdId: true, stage: true },
    });
    if (!tenant) throw new DomainHttpException(404, 'NOT_FOUND', '租客档案不存在');
    const household = await this.prisma.tenantHousehold.findUnique({
      where: { id: tenant.householdId },
      select: { id: true, projectId: true, householdBlindIndex: true, version: true },
    });
    if (!household) throw new DomainHttpException(409, 'CONFLICT', '租客家庭档案不存在，无法审核');
    const lockKeys: AdvisoryLockKey[] = [{ namespace: 'tenant_qualification', resourceId: tenantId }];
    if (reviewStage === 'FINAL') lockKeys.push({ namespace: 'household_blind_index', resourceId: tenant.projectId + ':' + household.householdBlindIndex });
    const scope = REVIEW_PERMISSION_CODE[reviewStage] === 'tenant:initial_review' ? 'tenant:review-initial' : 'tenant:review-final';
    const expectedFingerprint = fingerprint({ kind: scope, tenantId, ...input });
    const result = await executeGuardedWrite<IdempotentResult<TenantReviewResult>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys,
      idempotencyScope: scope,
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => {
        const current = await tx.client.tenant.findUnique({
          where: { id: tenantId },
          select: { id: true, projectId: true, householdId: true, stage: true, version: true },
        });
        if (!current) throw new DomainHttpException(404, 'NOT_FOUND', '租客档案不存在');
        if (current.version !== input.expectedVersion) throw new DomainHttpException(409, 'CONFLICT', '租客档案版本已变化，请刷新后重试');
        assertReviewOrder(current.stage, reviewStage);
        const nextStage = nextTenantStage(current.stage, reviewStage, input.conclusion) as TenantQualificationStage;
        if (reviewStage === 'FINAL' && input.conclusion === 'PASS') {
          if (await this.isHouseholdOccupied(tx.client, tenant.householdId, tenantId)) {
            throw new DomainHttpException(409, 'HOUSEHOLD_ALREADY_HAS_ROOM', '该家庭已有在办或已确认的房间，不能重复终审通过');
          }
          const householdCas = await tx.client.tenantHousehold.updateMany({
            where: { id: household.id, version: household.version },
            data: { version: { increment: 1 } },
          });
          assertCasUpdated(householdCas.count, household.version, '家庭档案');
        }
        const tenantCas = await tx.client.tenant.updateMany({
          where: { id: tenantId, version: input.expectedVersion, stage: current.stage },
          data: { stage: nextStage, version: { increment: 1 } },
        });
        assertCasUpdated(tenantCas.count, input.expectedVersion, '租客档案');
        const reviewRecord = await tx.client.tenantReviewRecord.create({
          data: {
            projectId: tenant.projectId,
            tenantRefId: tenantId,
            reviewStage,
            conclusion: input.conclusion,
            opinion,
            reviewerId: actor.staffId,
            reviewerRole: pickReviewerRole(actor.roles),
            reviewerNameMasked: maskName(actor.staffId),
            externalRefNo,
            reviewedAt: this.clock.now(),
          },
          select: {
            id: true, reviewStage: true, conclusion: true, opinion: true,
            reviewerRole: true, reviewerNameMasked: true, reviewedAt: true,
          },
        });
        await this.auditWriter.record(tx.client, {
          actor: { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles },
          actionCode: reviewStage === 'INITIAL' ? 'tenant:initial_review' : 'tenant:final_review',
          resourceType: 'TENANT',
          resourceId: tenantId,
          projectId: tenant.projectId,
          beforeSnapshot: { stage: current.stage, version: input.expectedVersion },
          afterSnapshot: { stage: nextStage, version: input.expectedVersion + 1, reviewStage, conclusion: input.conclusion },
          money: null,
          requestId,
          idempotencyKey: key,
          outcome: 'SUCCESS',
        });
        return {
          fingerprint: expectedFingerprint,
          value: { tenantId, stage: nextStage, version: input.expectedVersion + 1, reviewRecord },
        };
      },
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }

  /** §4.4 一家庭一间：同户其他成员处于在办/已通过阶段或存在 ACTIVE/RENEWED 合同时视为已占用。 */
  private async isHouseholdOccupied(tx: Prisma.TransactionClient, householdId: string, excludeTenantId: string): Promise<boolean> {
    const household = await tx.tenantHousehold.findUnique({
      where: { id: householdId },
      select: { tenants: { select: { id: true, stage: true } } },
    });
    const members = (household?.tenants ?? []).filter((member) => member.id !== excludeTenantId);
    if (members.some((member) => OCCUPYING_STAGES.includes(member.stage))) return true;
    if (members.length === 0) return false;
    const activeContract = await tx.contract.findFirst({
      where: { tenantRefId: { in: members.map((member) => member.id) }, status: { in: [...ACTIVE_CONTRACT_STATUSES] } },
      select: { id: true },
    });
    return activeContract !== null;
  }
}
