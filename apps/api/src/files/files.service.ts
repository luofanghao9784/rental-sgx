import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { FileAsset, Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { AuditLogWriter, type AuditEventInput } from '../audit/audit-log.writer';
import { decryptPii, encryptPii } from '../auth/auth-crypto';
import { PG_ADVISORY_XACT_LOCK_SQL, extractIdempotencyKey, type HeaderContainer } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { computeRetentionExpiresAt, transitionScanStatus, validateFileUpload, type ValidatedFileUpload } from '../file-storage/file-policy';
import type { FileStoragePolicyConfig, ObjectStoragePort } from '../file-storage/ports';
import { FILES_OBJECT_STORAGE_PORT, FILES_POLICY_CONFIG } from './files.constants';
import type { FileAssetMetadata, ScanResultBody, ScanResultSummary, UploadFileBody } from './files.schemas';
const SHANGHAI_OFFSET_MS = 8 * 3_600_000;
const INTERNAL_ACTOR_TYPE = 'INTERNAL_STAFF';
const SYSTEM_SCAN_ACTOR = { actorType: 'SYSTEM', actorId: 'SCAN_CALLBACK', actorName: 'SYSTEM_JOB', actorRoles: [] } as const;
export interface UploadFileContext {
  readonly staffId: string;
  readonly roles: readonly string[];
  readonly projectId: string;
  readonly body: UploadFileBody;
  readonly headers: HeaderContainer;
  readonly requestId: string;
}

export interface ScanResultContext {
  readonly fileId: string;
  readonly body: ScanResultBody;
  readonly requestId: string;
  readonly idempotencyKey: string;
}

@Injectable()
export class FilesService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Inject(FILES_OBJECT_STORAGE_PORT) private readonly storage: ObjectStoragePort,
    @Inject(FILES_POLICY_CONFIG) private readonly policyConfig: FileStoragePolicyConfig,
    private readonly audit: AuditLogWriter,
  ) {}

  async uploadFile(ctx: UploadFileContext): Promise<FileAssetMetadata> {
    const idempotencyKey = extractIdempotencyKey(ctx.headers);
    const buffer = Buffer.from(ctx.body.contentBase64, 'base64');
    const validated = validateFileUpload(
      { bizType: ctx.body.bizType, originalFilename: ctx.body.fileName, buffer, declaredMimeType: ctx.body.mimeType, expectedSha256: ctx.body.expectedSha256 },
      this.policyConfig,
    );
    const roomId = ctx.body.roomId ?? null;
    if (roomId) await this.assertRoomBelongsToProject(roomId, ctx.projectId);
    const existing = await this.findIdempotent(ctx.projectId, ctx.staffId, idempotencyKey);
    if (existing) return replayExisting(existing, ctx, validated.sha256, roomId);

    const uploadedAt = this.clock.now();
    const fileId = randomUUID();
    const objectKey = `projects/${ctx.projectId}/${validated.bizType}/${shanghaiYearMonth(uploadedAt)}/${fileId}`;
    const retentionYears = this.policyConfig.rules[validated.bizType]?.retentionYears ?? null;
    await this.storage.putObject({ objectKey, body: buffer, contentType: validated.mimeType, sha256: validated.sha256 });
    const actorName = await this.resolveActorName(ctx.staffId);
    try {
      const created = await this.withAdvisoryLock('file_asset', fileId, async (tx) => {
        const file = await tx.fileAsset.create({
          data: {
            id: fileId,
            projectId: ctx.projectId,
            roomId,
            bizType: validated.bizType,
            bizRefId: ctx.body.bizRefId ?? null,
            sensitivity: validated.sensitivity,
            originalFilenameCipher: encryptPii(ctx.body.fileName),
            safeDisplayName: `${validated.bizType}-${fileId.slice(0, 8)}.${validated.extension}`,
            storageProvider: 'IN_MEMORY',
            objectKey,
            mimeType: validated.mimeType,
            extension: validated.extension,
            sizeBytes: BigInt(validated.sizeBytes),
            sha256: validated.sha256,
            encryptionMode: 'SSE_S3',
            scanStatus: 'PENDING_SCAN',
            lifecycleStatus: 'ACTIVE',
            retentionExpiresAt: computeRetentionExpiresAt(uploadedAt, retentionYears),
            uploadedByActorType: INTERNAL_ACTOR_TYPE,
            uploadedByActorId: ctx.staffId,
            uploadedAt,
            idempotencyKey,
          },
        });
        await this.audit.record(tx, this.buildUploadAuditEvent(ctx, validated, fileId, roomId, actorName, idempotencyKey));
        return file;
      });
      return toMetadata(created);
    } catch (error) {
      if (isUniqueConstraintViolation(error)) {
        const replay = await this.findIdempotent(ctx.projectId, ctx.staffId, idempotencyKey);
        if (replay) return replayExisting(replay, ctx, validated.sha256, roomId);
      }
      throw error;
    }
  }

  private withAdvisoryLock<T>(namespace: string, resourceId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(PG_ADVISORY_XACT_LOCK_SQL, namespace, resourceId);
      return work(tx);
    });
  }

  /** 病毒扫描回调（P-02 §5.2）：PENDING_SCAN→CLEAN 或 PENDING_SCAN→INFECTED→QUARANTINED，锁+CAS 与同事务审计。 */
  async applyScanResult(ctx: ScanResultContext): Promise<ScanResultSummary> {
    const now = this.clock.now();
    const scannedAt = now.toISOString();
    const first = await this.withAdvisoryLock('file_asset', ctx.fileId, async (tx) => {
      const file = await tx.fileAsset.findUnique({
        where: { id: ctx.fileId },
        select: { id: true, projectId: true, roomId: true, objectKey: true, scanStatus: true, version: true },
      });
      if (!file) throw new DomainHttpException(404, 'FILE_NOT_FOUND', '文件不存在');
      const nextStatus = transitionScanStatus(file.scanStatus, ctx.body.status);
      const updated = await tx.fileAsset.updateMany({
        where: { id: file.id, version: file.version, scanStatus: file.scanStatus },
        data: { scanStatus: nextStatus, scannedAt: now, scanEngine: ctx.body.engine, scanDetailCode: ctx.body.detailCode ?? null, version: { increment: 1 } },
      });
      if (updated.count === 0) throw new DomainHttpException(409, 'CONFLICT', '文件扫描状态已被并发修改，请重试');
      await this.audit.record(tx, {
        actor: SYSTEM_SCAN_ACTOR,
        actionCode: 'file:scan_result_update',
        resourceType: 'FILE_ASSET',
        resourceId: file.id,
        projectId: file.projectId,
        roomId: file.roomId,
        afterSnapshot: { scanStatus: nextStatus, scanEngine: ctx.body.engine, scanDetailCode: ctx.body.detailCode ?? null, scannedAt },
        money: null,
        requestId: ctx.requestId,
        idempotencyKey: ctx.idempotencyKey,
        outcome: 'SUCCESS',
      });
      return { file, nextStatus, version: file.version + 1 };
    });
    if (first.nextStatus === 'CLEAN') return { fileId: first.file.id, scanStatus: 'CLEAN', scannedAt, version: first.version };
    const quarantineObjectKey = `quarantine/${first.file.objectKey}`;
    await this.storage.moveToQuarantine(first.file.objectKey, quarantineObjectKey);
    const finalVersion = await this.withAdvisoryLock('file_asset', ctx.fileId, async (tx) => {
      const file = await tx.fileAsset.findUnique({
        where: { id: ctx.fileId },
        select: { projectId: true, roomId: true, scanStatus: true, version: true },
      });
      if (!file) throw new DomainHttpException(404, 'FILE_NOT_FOUND', '文件不存在');
      const nextStatus = transitionScanStatus(file.scanStatus, 'QUARANTINED');
      const updated = await tx.fileAsset.updateMany({
        where: { id: ctx.fileId, version: file.version, scanStatus: 'INFECTED' },
        data: { scanStatus: nextStatus, quarantineObjectKey, version: { increment: 1 } },
      });
      if (updated.count === 0) throw new DomainHttpException(409, 'CONFLICT', '文件隔离状态已被并发修改，请重试');
      await this.audit.record(tx, {
        actor: SYSTEM_SCAN_ACTOR,
        actionCode: 'file:quarantine',
        resourceType: 'FILE_ASSET',
        resourceId: ctx.fileId,
        projectId: file.projectId,
        roomId: file.roomId,
        afterSnapshot: { scanStatus: 'QUARANTINED', quarantineObjectKey },
        money: null,
        requestId: ctx.requestId,
        idempotencyKey: ctx.idempotencyKey,
        outcome: 'SUCCESS',
      });
      return file.version + 1;
    });
    return { fileId: ctx.fileId, scanStatus: 'QUARANTINED', scannedAt, version: finalVersion };
  }

  private buildUploadAuditEvent(ctx: UploadFileContext, validated: ValidatedFileUpload, fileId: string, roomId: string | null, actorName: string, idempotencyKey: string): AuditEventInput {
    return {
      actor: { actorType: INTERNAL_ACTOR_TYPE, actorId: ctx.staffId, actorName, actorRoles: [...ctx.roles] },
      actionCode: 'file:upload',
      resourceType: 'FILE_ASSET',
      resourceId: fileId,
      projectId: ctx.projectId,
      roomId,
      afterSnapshot: { bizType: validated.bizType, sensitivity: validated.sensitivity, mimeType: validated.mimeType, sizeBytes: validated.sizeBytes, sha256: validated.sha256, scanStatus: 'PENDING_SCAN', lifecycleStatus: 'ACTIVE' },
      money: null,
      requestId: ctx.requestId,
      idempotencyKey,
      outcome: 'SUCCESS',
    };
  }

  private findIdempotent(projectId: string, staffId: string, idempotencyKey: string): Promise<FileAsset | null> {
    return this.prisma.fileAsset.findFirst({ where: { projectId, uploadedByActorType: INTERNAL_ACTOR_TYPE, uploadedByActorId: staffId, idempotencyKey } });
  }

  private async assertRoomBelongsToProject(roomId: string, projectId: string): Promise<void> {
    const room = await this.prisma.room.findUnique({ where: { id: roomId }, select: { projectId: true, building: { select: { projectId: true } } } });
    if (!room || room.building.projectId !== room.projectId || room.building.projectId !== projectId) {
      throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该项目资源');
    }
  }

  private async resolveActorName(staffId: string): Promise<string> {
    const staff = await this.prisma.staffAccount.findUnique({ where: { id: staffId }, select: { nameCipher: true } });
    return staff ? decryptPii(staff.nameCipher) : '';
  }
}

function replayExisting(existing: FileAsset, ctx: UploadFileContext, sha256: string, roomId: string | null): FileAssetMetadata {
  const sameTarget = existing.bizType === ctx.body.bizType && (existing.roomId ?? null) === roomId && (existing.bizRefId ?? null) === (ctx.body.bizRefId ?? null);
  if (!sameTarget || existing.sha256 !== sha256) throw new DomainHttpException(409, 'CONFLICT', '同一幂等键携带了不同的文件内容或目标参数');
  return toMetadata(existing);
}

function toMetadata(file: FileAsset): FileAssetMetadata {
  return {
    fileId: file.id,
    projectId: file.projectId,
    roomId: file.roomId,
    bizType: file.bizType,
    sensitivity: file.sensitivity,
    mimeType: file.mimeType,
    sizeBytes: Number(file.sizeBytes),
    sha256: file.sha256,
    scanStatus: file.scanStatus,
    lifecycleStatus: file.lifecycleStatus,
    uploadedAt: file.uploadedAt.toISOString(),
    version: file.version,
  };
}

function shanghaiYearMonth(date: Date): string {
  const shanghai = new Date(date.getTime() + SHANGHAI_OFFSET_MS);
  return `${shanghai.getUTCFullYear()}/${String(shanghai.getUTCMonth() + 1).padStart(2, '0')}`;
}

function isUniqueConstraintViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002';
}
