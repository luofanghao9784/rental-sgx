import { Inject, Injectable } from '@nestjs/common';
import type { FileAsset, InternalRoleCode } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { decryptPii } from '../auth/auth-crypto';
import { evaluatePermission } from '../auth/permission-matrix';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import type { UnifiedActorContext } from '../external-auth/external-auth.constants';
import { assertFileDownloadable, computeSignedUrlExpiresAt } from '../file-storage/file-policy';
import type { FileStoragePolicyConfig, ObjectStoragePort } from '../file-storage/ports';
import { FILES_OBJECT_STORAGE_PORT, FILES_POLICY_CONFIG, FILES_STREAM_TOKEN_SECRET } from './files.constants';
import type { DownloadUrl, FileAssetMetadata } from './files.schemas';
import { signStreamToken, verifyStreamToken } from './files.signed-token';

/** 下载鉴权链上下文：actor 已由 SharedStaffAndEntrustAuthGuard 注入，projectId 已过 ProjectScopeGuard。 */
export interface FileDownloadContext {
  fileId: string;
  projectId: string;
  actor: UnifiedActorContext;
  requestId: string;
}

export type DownloadAccessMode = 'SIGNED_URL' | 'CONTROLLED_STREAM';

/** 受控流交付结果：流本身 + 下载响应头信息。 */
export interface OpenedFileStream {
  readonly stream: NodeJS.ReadableStream;
  readonly safeDisplayName: string;
  readonly mimeType: string;
}

/**
 * 文件详情与短时下载链接（P-02 §6.3 八步链的 4~8 步）：
 * 限域查库 -> sensitivity 精校 RBAC -> 扫描/生命周期复核 -> 读审计 -> 签发短时链接。
 * 未授权项目的 EXISTING/MISSING fileId 已由 ProjectScopeGuard 同构 403 拦截，本服务不重复暴露存在性。
 */
@Injectable()
export class FilesDownloadService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Inject(FILES_OBJECT_STORAGE_PORT) private readonly storage: ObjectStoragePort,
    @Inject(FILES_POLICY_CONFIG) private readonly policyConfig: FileStoragePolicyConfig,
    @Inject(FILES_STREAM_TOKEN_SECRET) private readonly streamTokenSecret: string,
    private readonly audit: AuditLogWriter,
  ) {}

  async getFileMetadata(context: FileDownloadContext): Promise<FileAssetMetadata> {
    const file = await this.requireScopedFile(context);
    assertSensitivityPermission(file, context.actor);
    assertFileDownloadable(file.scanStatus, file.lifecycleStatus);
    return toFileAssetMetadata(file);
  }

  async createDownloadUrl(context: FileDownloadContext, accessMode: DownloadAccessMode = 'SIGNED_URL'): Promise<DownloadUrl> {
    const file = await this.requireScopedFile(context);
    assertSensitivityPermission(file, context.actor);
    assertFileDownloadable(file.scanStatus, file.lifecycleStatus);
    const actionCode = file.sensitivity === 'ORIGINAL_DOCUMENT' ? 'document:view_original' : 'file:download';
    if (accessMode === 'CONTROLLED_STREAM') {
      const ttlSeconds = this.policyConfig.signedUrlTtlSeconds[file.sensitivity];
      const { issuedAt, expiresAt } = computeSignedUrlExpiresAt(this.clock, ttlSeconds);
      const token = signStreamToken({ fileId: file.id, actionCode, actorType: context.actor.actorType, actorId: context.actor.actorId, issuedAtMs: issuedAt.getTime(), expiresAtMs: expiresAt.getTime() }, this.streamTokenSecret);
      return { fileId: file.id, downloadUrl: `/api/v1/files/stream/${token}`, expiresAt: expiresAt.toISOString(), accessMode: 'CONTROLLED_STREAM' };
    }
    await this.audit.recordReadAccess({
      actor: await this.buildAuditActor(context.actor),
      actionCode,
      resourceType: 'FILE_ASSET',
      resourceId: file.id,
      projectId: file.projectId,
      roomId: file.roomId,
      money: null,
      requestId: context.requestId,
      outcome: 'SUCCESS',
    });
    const ttlSeconds = this.policyConfig.signedUrlTtlSeconds[file.sensitivity];
    const { expiresAt } = computeSignedUrlExpiresAt(this.clock, ttlSeconds);
    const downloadUrl = await this.storage.createPresignedDownloadUrl({
      objectKey: file.objectKey,
      expiresAt,
      contentDisposition: `attachment; filename="${file.safeDisplayName}"`,
    });
    return { fileId: file.id, downloadUrl, expiresAt: expiresAt.toISOString(), accessMode: 'SIGNED_URL' };
  }

  /** @Public() 受控流的第 7~8 步：验签 -> 实时复核 CLEAN/ACTIVE -> 读审计 -> 返回对象流（任意异常禁 404）。 */
  async openStream(signedToken: string, requestId: string): Promise<OpenedFileStream> {
    const payload = verifyStreamToken(signedToken, this.streamTokenSecret, this.clock.now().getTime());
    const file = await this.prisma.fileAsset.findFirst({ where: { id: payload.fileId } });
    if (!file || file.lifecycleStatus !== 'ACTIVE') throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该文件');
    assertFileDownloadable(file.scanStatus, file.lifecycleStatus);
    await this.audit.recordReadAccess({
      actor: await this.buildTokenAuditActor(payload.actorType, payload.actorId),
      actionCode: payload.actionCode,
      resourceType: 'FILE_ASSET',
      resourceId: file.id,
      projectId: file.projectId,
      roomId: file.roomId,
      money: null,
      requestId,
      outcome: 'SUCCESS',
    });
    const stream = await this.storage.getObjectStream(file.objectKey);
    return { stream, safeDisplayName: file.safeDisplayName, mimeType: file.mimeType };
  }

  /** 受控流审计 actor：令牌只携带 actorType/actorId，姓名仍由服务端查库并交 AuditLogWriter 脱敏。 */
  private async buildTokenAuditActor(actorType: 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT', actorId: string) {
    if (actorType !== 'INTERNAL_STAFF') return { actorType, actorId, actorName: '委托方', actorRoles: [] as string[] };
    const staff = await this.prisma.staffAccount.findUnique({ where: { id: actorId }, select: { nameCipher: true } });
    return { actorType, actorId, actorName: staff ? decryptPii(staff.nameCipher) : '', actorRoles: [] as string[] };
  }

  /** 第 4 步限域查库：按 (id, projectId) 查询，缺失或已软删/归档/清理统一 404 FILE_NOT_FOUND。 */
  private async requireScopedFile(context: FileDownloadContext): Promise<FileAsset> {
    const file = await this.prisma.fileAsset.findFirst({ where: { id: context.fileId, projectId: context.projectId } });
    if (!file || file.lifecycleStatus !== 'ACTIVE') throw new DomainHttpException(404, 'FILE_NOT_FOUND', '文件不存在');
    return file;
  }

  /** 第 7 步读审计的 actor 快照：姓名密文解密后交由 AuditLogWriter 统一脱敏。 */
  private async buildAuditActor(actor: UnifiedActorContext) {
    const staff = actor.staffId
      ? await this.prisma.staffAccount.findUnique({ where: { id: actor.staffId }, select: { nameCipher: true } })
      : null;
    return { actorType: 'INTERNAL_STAFF' as const, actorId: actor.actorId, actorName: staff ? decryptPii(staff.nameCipher) : '', actorRoles: actor.roles };
  }
}

/** 第 5 步 sensitivity 精校：普通附件需 file:download ALLOW；证件原件必须 document:view_original ALLOW。 */
function assertSensitivityPermission(file: FileAsset, actor: UnifiedActorContext): void {
  // 委托方只读的开关与逐次授权单属 TBD-FILE-08 待签字范围（默认 false，本 PR 一律 fail-closed 403）。
  const operationCodes = actor.actorType === 'INTERNAL_STAFF'
    ? [file.sensitivity === 'ORIGINAL_DOCUMENT' ? 'document:view_original' : 'file:download']
    : [];
  const allowed = operationCodes.some((operationCode) => evaluatePermission(operationCode, actor.roles as InternalRoleCode[]) === 'ALLOW');
  if (!allowed) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权执行该操作');
}

function toFileAssetMetadata(file: FileAsset): FileAssetMetadata {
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
