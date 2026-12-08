import { z } from 'zod';

export const FILE_BIZ_TYPES = ['TENANT_ID_ORIGINAL', 'TENANT_QUALIFICATION_DOC', 'CONTRACT_SCAN', 'REPAIR_PHOTO', 'CHECKOUT_INSPECTION_PHOTO', 'PROPERTY_ATTACHMENT'] as const;
export const FILE_SENSITIVITIES = ['GENERAL_ATTACHMENT', 'ORIGINAL_DOCUMENT'] as const;
export const FILE_SCAN_STATUSES = ['PENDING_SCAN', 'CLEAN', 'INFECTED', 'QUARANTINED'] as const;
export const FILE_LIFECYCLE_STATUSES = ['ACTIVE', 'SOFT_DELETED', 'EXPIRED_ARCHIVED', 'PURGED'] as const;

export const FileBizTypeSchema = z.enum(FILE_BIZ_TYPES);
export const FileSensitivitySchema = z.enum(FILE_SENSITIVITIES);
export const FileScanStatusSchema = z.enum(FILE_SCAN_STATUSES);
export const FileLifecycleStatusSchema = z.enum(FILE_LIFECYCLE_STATUSES);
export const UuidSchema = z.string().uuid();
export const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);

/** POST /api/v1/projects/:projectId/files 请求体（TBD-FILE-02：服务端受控流中转，文件体 base64 传输）。 */
export const UploadFileBodySchema = z
  .object({
    fileName: z.string().trim().min(1).max(255),
    mimeType: z.string().trim().min(1).max(255).optional(),
    bizType: FileBizTypeSchema,
    roomId: UuidSchema.optional(),
    bizRefId: UuidSchema.optional(),
    contentBase64: z.string().min(1),
    expectedSha256: Sha256HexSchema.optional(),
  })
  .strict();
export type UploadFileBody = z.infer<typeof UploadFileBodySchema>;

/** 上传/元数据摘要响应：sizeBytes 以 number 输出（DB 为 BigInt），不含 objectKey 与原始敏感文件名明文。 */
export const FileAssetMetadataSchema = z.object({
  fileId: UuidSchema,
  projectId: UuidSchema,
  roomId: UuidSchema.nullable(),
  bizType: FileBizTypeSchema,
  sensitivity: FileSensitivitySchema,
  mimeType: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
  sha256: Sha256HexSchema,
  scanStatus: FileScanStatusSchema,
  lifecycleStatus: FileLifecycleStatusSchema,
  uploadedAt: z.string().min(1),
  version: z.number().int().nonnegative(),
});
export type FileAssetMetadata = z.infer<typeof FileAssetMetadataSchema>;

/** DELETE /api/v1/projects/:projectId/files/:fileId 请求体（P-02 §6.2）。 */
export const SoftDeleteFileBodySchema = z.object({
  reason: z.string().trim().min(1).max(500),
  expectedVersion: z.number().int().nonnegative(),
}).strict();
export type SoftDeleteFileBody = z.infer<typeof SoftDeleteFileBodySchema>;

/** PATCH /api/v1/projects/:projectId/files/:fileId/legal-hold 请求体（P-02 §6.2）。 */
export const SetLegalHoldBodySchema = z.object({
  legalHold: z.boolean(),
  reason: z.string().trim().min(1).max(500),
  expectedVersion: z.number().int().nonnegative(),
}).strict();
export type SetLegalHoldBody = z.infer<typeof SetLegalHoldBodySchema>;

export const SoftDeleteFileResponseSchema = z.object({
  fileId: UuidSchema,
  lifecycleStatus: z.literal('SOFT_DELETED'),
  deletedAt: z.string().min(1),
  version: z.number().int().nonnegative(),
});
export type SoftDeleteFileResponse = z.infer<typeof SoftDeleteFileResponseSchema>;

export const SetLegalHoldResponseSchema = z.object({
  fileId: UuidSchema,
  legalHold: z.boolean(),
  version: z.number().int().nonnegative(),
});
export type SetLegalHoldResponse = z.infer<typeof SetLegalHoldResponseSchema>;

/** POST /api/v1/projects/:projectId/files/:fileId/original-grants 请求体（P-02 §6.2）。 */
export const CreateOriginalGrantBodySchema = z.object({
  granteeActorId: UuidSchema,
  reason: z.string().trim().min(1).max(500),
  ttlMinutes: z.number().int().min(1).max(1440).optional(),
}).strict();
export type CreateOriginalGrantBody = z.infer<typeof CreateOriginalGrantBodySchema>;

export const OriginalGrantResponseSchema = z.object({
  grantId: UuidSchema,
  fileId: UuidSchema,
  status: z.literal('ACTIVE'),
  expiresAt: z.string().min(1),
});
export type OriginalGrantResponse = z.infer<typeof OriginalGrantResponseSchema>;

/** GET /api/v1/projects/:projectId/files/:fileId/download-url 响应契约（P-02 §6.2）。 */
export const DownloadUrlResponseSchema = z.object({
  fileId: UuidSchema,
  downloadUrl: z.string().min(1),
  expiresAt: z.string().min(1),
  accessMode: z.enum(['SIGNED_URL', 'CONTROLLED_STREAM']),
});
export type DownloadUrl = z.infer<typeof DownloadUrlResponseSchema>;

/** GET download-url 的可选交付模式（TBD-FILE-02 兼容两种模式）：缺省 SIGNED_URL。 */
export const DownloadModeQuerySchema = z.object({ mode: z.enum(['SIGNED_URL', 'CONTROLLED_STREAM']).optional() });

/** POST /api/v1/files/:fileId/scan-result 请求体（病毒扫描内部回调，P-02 §5.2）。 */
export const ScanResultBodySchema = z
  .object({
    status: z.enum(['CLEAN', 'INFECTED']),
    engine: z.string().trim().min(1).max(128),
    detailCode: z.string().trim().min(1).max(128).optional(),
  })
  .strict();
export type ScanResultBody = z.infer<typeof ScanResultBodySchema>;

/** 扫描回调响应：INFECTED 在同一次调用内完成隔离流转，最终返回 QUARANTINED。 */
export const ScanResultSummarySchema = z.object({
  fileId: UuidSchema,
  scanStatus: FileScanStatusSchema,
  scannedAt: z.string().min(1),
  version: z.number().int().nonnegative(),
});
export type ScanResultSummary = z.infer<typeof ScanResultSummarySchema>;
