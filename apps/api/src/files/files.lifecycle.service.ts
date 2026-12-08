import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { AuditLogWriter, type AuditEventInput } from '../audit/audit-log.writer';
import { decryptPii } from '../auth/auth-crypto';
import { PG_ADVISORY_XACT_LOCK_SQL } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';

export interface SoftDeleteFileInput {
  fileId: string; projectId: string; expectedVersion: number; reason: string; staffId: string; roles: readonly string[]; requestId: string; idempotencyKey: string;
}
export type SetLegalHoldInput = SoftDeleteFileInput & { legalHold: boolean };
export type SoftDeleteFileResult = { fileId: string; lifecycleStatus: 'SOFT_DELETED'; deletedAt: string; version: number };
export type SetLegalHoldResult = { fileId: string; legalHold: boolean; version: number };

const FILE_SELECT = { id: true, projectId: true, roomId: true, legalHold: true, lifecycleStatus: true, version: true } as const;

/** P-02 §5.2 文件生命周期写操作（逻辑软删 / 法律保留锁）：advisory lock + version CAS + 同事务审计。 */
@Injectable()
export class FilesLifecycleService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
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
