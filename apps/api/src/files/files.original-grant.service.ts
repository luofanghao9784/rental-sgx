import { Inject, Injectable } from '@nestjs/common';
import type { FileBizType, Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { decryptPii } from '../auth/auth-crypto';
import { InMemoryIdempotencyStore, PG_ADVISORY_XACT_LOCK_SQL } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';

export interface CreateOriginalGrantInput {
  fileId: string; projectId: string; granteeActorId: string; reason: string; ttlMinutes?: number;
  staffId: string; roles: readonly string[]; requestId: string; idempotencyKey: string;
}
export type OriginalGrantSummary = { grantId: string; fileId: string; status: 'ACTIVE'; expiresAt: string };

const ORIGINAL_BIZ_TYPES: readonly FileBizType[] = ['TENANT_ID_ORIGINAL', 'TENANT_QUALIFICATION_DOC'];
/** TBD-FILE-08：授权单时长与审批角色未签字，配置化前的默认时长仅作兜底，不构成已确认业务规则。 */
const DEFAULT_GRANT_TTL_MINUTES = 15;

/** P-02 §3.4/§6.2：证件原件逐次授权单签发（ACTIVE，单次消费在下载链完成）。 */
@Injectable()
export class FilesOriginalGrantService {
  private readonly idempotency = new InMemoryIdempotencyStore();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    private readonly audit: AuditLogWriter,
  ) {}

  async createOriginalGrant(input: CreateOriginalGrantInput): Promise<OriginalGrantSummary> {
    const scope = `file:original_grant:${input.fileId}:${input.staffId}`;
    const replay = await this.idempotency.find<OriginalGrantSummary>(scope, input.idempotencyKey);
    if (replay) return replay.result;
    const expiresAt = new Date(this.clock.now().getTime() + (input.ttlMinutes ?? DEFAULT_GRANT_TTL_MINUTES) * 60_000);
    const summary = await this.withAdvisoryLock(input.fileId, async (tx) => {
      const file = await tx.fileAsset.findUnique({ where: { id: input.fileId }, select: { projectId: true, roomId: true, bizType: true, lifecycleStatus: true } });
      if (!file || file.projectId !== input.projectId || file.lifecycleStatus !== 'ACTIVE') throw new DomainHttpException(404, 'FILE_NOT_FOUND', '文件不存在');
      if (!ORIGINAL_BIZ_TYPES.includes(file.bizType)) throw new DomainHttpException(400, 'VALIDATION_ERROR', '仅证件原件支持逐次授权');
      const grant = await tx.fileOriginalAccessGrant.create({
        data: { fileId: input.fileId, projectId: input.projectId, granteeActorId: input.granteeActorId, grantedByStaffId: input.staffId, reason: input.reason, status: 'ACTIVE', expiresAt },
        select: { id: true },
      });
      const staff = await tx.staffAccount.findUnique({ where: { id: input.staffId }, select: { nameCipher: true } });
      await this.audit.record(tx, {
        actor: { actorType: 'INTERNAL_STAFF', actorId: input.staffId, actorName: staff ? decryptPii(staff.nameCipher) : '', actorRoles: [...input.roles] },
        actionCode: 'file:original_grant',
        resourceType: 'FILE_ASSET',
        resourceId: input.fileId,
        projectId: input.projectId,
        roomId: file.roomId,
        afterSnapshot: { grantId: grant.id, granteeActorId: input.granteeActorId, status: 'ACTIVE', expiresAt: expiresAt.toISOString() },
        money: null,
        requestId: input.requestId,
        idempotencyKey: input.idempotencyKey,
        outcome: 'SUCCESS',
        reason: input.reason,
      });
      return { grantId: grant.id, fileId: input.fileId, status: 'ACTIVE' as const, expiresAt: expiresAt.toISOString() };
    });
    await this.idempotency.save({ scope, key: input.idempotencyKey, result: summary, createdAtMs: this.clock.now().getTime() });
    return summary;
  }

  private withAdvisoryLock<T>(fileId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(PG_ADVISORY_XACT_LOCK_SQL, 'file_asset', fileId);
      return work(tx);
    });
  }
}
