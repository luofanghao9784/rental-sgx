import { Inject, Injectable } from '@nestjs/common';
import type { FileLifecycleStatus, Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { AuditLogWriter, type AuditEventInput } from '../audit/audit-log.writer';
import { decryptPii } from '../auth/auth-crypto';
import { PG_ADVISORY_XACT_LOCK_SQL } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import type { ObjectStoragePort } from '../file-storage/ports';
import { FILES_OBJECT_STORAGE_PORT } from './files.constants';

export interface SoftDeleteFileInput {
  fileId: string; projectId: string; expectedVersion: number; reason: string; staffId: string; roles: readonly string[]; requestId: string; idempotencyKey: string;
}
export type SetLegalHoldInput = SoftDeleteFileInput & { legalHold: boolean };
export type SoftDeleteFileResult = { fileId: string; lifecycleStatus: 'SOFT_DELETED'; deletedAt: string; version: number };
export type SetLegalHoldResult = { fileId: string; legalHold: boolean; version: number };

export type CleanupExpiredResult = { archived: number; skipped: number };

const FILE_SELECT = { id: true, projectId: true, roomId: true, legalHold: true, lifecycleStatus: true, version: true } as const;
const CLEANUP_LIFECYCLES: readonly FileLifecycleStatus[] = ['ACTIVE', 'SOFT_DELETED'];
const CLEANUP_ACTOR = { actorType: 'SYSTEM', actorId: 'RETENTION_JOB', actorName: 'SYSTEM_JOB', actorRoles: [] } as const;

/** P-02 §5.2 文件生命周期写操作（逻辑软删 / 法律保留锁）：advisory lock + version CAS + 同事务审计。 */
@Injectable()
export class FilesLifecycleService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Inject(FILES_OBJECT_STORAGE_PORT) private readonly storage: ObjectStoragePort,
    private readonly audit: AuditLogWriter,
  ) {}

  async softDeleteFile(input: SoftDeleteFileInput): Promise<SoftDeleteFileResult> {
    const deletedAt = this.clock.now();
    return this.withAdvisoryLock(input.fileId, async (tx) => {
      const file = await this.requireScopedFile(tx, input.fileId, input.projectId);
      if (file.legalHold) throw new DomainHttpException(409, 'FILE_RETENTION_LOCKED', '文件处于法律/审计保留锁状态，禁止删除');
      if (file.lifecycleStatus !== 'ACTIVE') throw new DomainHttpException(409, 'CONFLICT', '仅 ACTIVE 状态文件允许逻辑软删除');
      await this.casUpdate(tx, input.fileId, input.expectedVersion, { lifecycleStatus: 'SOFT_DELETED', deletedAt, deletedByActorId: input.staffId, version: { increment: 1 } });
      await this.audit.record(tx, await this.auditEvent(input, 'file:delete', file, { lifecycleStatus: 'ACTIVE' }, { lifecycleStatus: 'SOFT_DELETED' }));
      return { fileId: input.fileId, lifecycleStatus: 'SOFT_DELETED', deletedAt: deletedAt.toISOString(), version: input.expectedVersion + 1 };
    });
  }

  async setLegalHold(input: SetLegalHoldInput): Promise<SetLegalHoldResult> {
    return this.withAdvisoryLock(input.fileId, async (tx) => {
      const file = await this.requireScopedFile(tx, input.fileId, input.projectId);
      await this.casUpdate(tx, input.fileId, input.expectedVersion, { legalHold: input.legalHold, legalHoldReason: input.legalHold ? input.reason : null, version: { increment: 1 } });
      await this.audit.record(tx, await this.auditEvent(input, 'file:legal_hold', file, { legalHold: file.legalHold }, { legalHold: input.legalHold }));
      return { fileId: input.fileId, legalHold: input.legalHold, version: input.expectedVersion + 1 };
    });
  }

  /** P-02 §4.4 保留期到期清理：仅 SYSTEM 触发；逐条锁 + CAS 流转 EXPIRED_ARCHIVED，同事务写 file:delete_expired 审计。 */
  async cleanupExpired(requestId: string): Promise<CleanupExpiredResult> {
    const now = this.clock.now();
    const candidates = await this.prisma.fileAsset.findMany({
      where: { retentionExpiresAt: { not: null, lte: now }, legalHold: false, lifecycleStatus: { in: [...CLEANUP_LIFECYCLES] } },
      select: { id: true },
      orderBy: { retentionExpiresAt: 'asc' },
      take: 100,
    });
    let archived = 0;
    for (const candidate of candidates) {
      const objectKey = await this.withAdvisoryLock(candidate.id, async (tx) => {
        const file = await tx.fileAsset.findUnique({ where: { id: candidate.id }, select: { ...FILE_SELECT, objectKey: true, retentionExpiresAt: true } });
        if (!file || file.legalHold || !CLEANUP_LIFECYCLES.includes(file.lifecycleStatus) || file.retentionExpiresAt === null || file.retentionExpiresAt > now) return null;
        await this.casUpdate(tx, file.id, file.version, { lifecycleStatus: 'EXPIRED_ARCHIVED', version: { increment: 1 } });
        await this.audit.record(tx, {
          actor: CLEANUP_ACTOR,
          actionCode: 'file:delete_expired',
          resourceType: 'FILE_ASSET',
          resourceId: file.id,
          projectId: file.projectId,
          roomId: file.roomId,
          beforeSnapshot: { lifecycleStatus: file.lifecycleStatus, retentionExpiresAt: file.retentionExpiresAt.toISOString() },
          afterSnapshot: { lifecycleStatus: 'EXPIRED_ARCHIVED' },
          money: null,
          requestId,
          outcome: 'SUCCESS',
        });
        return file.objectKey;
      });
      if (objectKey === null) continue;
      try {
        await this.storage.archiveOrDeleteObject(objectKey, 'ARCHIVE');
      } catch {
        // 存储归档失败不回滚状态：文件已不可见，交由后续清理任务重试（TBD-FILE-10 回收策略）。
      }
      archived += 1;
    }
    return { archived, skipped: candidates.length - archived };
  }

  private async requireScopedFile(tx: Prisma.TransactionClient, fileId: string, projectId: string) {
    const file = await tx.fileAsset.findUnique({ where: { id: fileId }, select: FILE_SELECT });
    if (!file || file.projectId !== projectId) throw new DomainHttpException(404, 'FILE_NOT_FOUND', '文件不存在');
    return file;
  }

  private async casUpdate(tx: Prisma.TransactionClient, fileId: string, expectedVersion: number, data: Prisma.FileAssetUpdateManyMutationInput): Promise<void> {
    const updated = await tx.fileAsset.updateMany({ where: { id: fileId, version: expectedVersion }, data });
    if (updated.count !== 1) throw new DomainHttpException(409, 'CONFLICT', '文件版本冲突，请刷新后重试');
  }

  private async auditEvent(input: SoftDeleteFileInput, actionCode: string, file: { projectId: string; roomId: string | null }, beforeSnapshot: Record<string, unknown>, afterSnapshot: Record<string, unknown>): Promise<AuditEventInput> {
    const staff = await this.prisma.staffAccount.findUnique({ where: { id: input.staffId }, select: { nameCipher: true } });
    return {
      actor: { actorType: 'INTERNAL_STAFF', actorId: input.staffId, actorName: staff ? decryptPii(staff.nameCipher) : '', actorRoles: [...input.roles] },
      actionCode, resourceType: 'FILE_ASSET', resourceId: input.fileId, projectId: file.projectId, roomId: file.roomId,
      beforeSnapshot, afterSnapshot, money: null, requestId: input.requestId, idempotencyKey: input.idempotencyKey, outcome: 'SUCCESS', reason: input.reason,
    };
  }

  private async withAdvisoryLock<T>(fileId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(PG_ADVISORY_XACT_LOCK_SQL, 'file_asset', fileId);
      return work(tx);
    });
  }
}
