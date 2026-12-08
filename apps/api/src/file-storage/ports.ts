// P-02 文件存储核心类型、策略配置与外部端口定义（与底层云厂商/扫毒/KMS 解耦）
export type FileBizType =
  | 'TENANT_ID_ORIGINAL'
  | 'TENANT_QUALIFICATION_DOC'
  | 'CONTRACT_SCAN'
  | 'REPAIR_PHOTO'
  | 'CHECKOUT_INSPECTION_PHOTO'
  | 'PROPERTY_ATTACHMENT';

export type FileSensitivity = 'GENERAL_ATTACHMENT' | 'ORIGINAL_DOCUMENT';
export type FileScanStatus = 'PENDING_SCAN' | 'CLEAN' | 'INFECTED' | 'QUARANTINED';
export type FileLifecycleStatus = 'ACTIVE' | 'SOFT_DELETED' | 'EXPIRED_ARCHIVED' | 'PURGED';
export type OriginalGrantStatus = 'ACTIVE' | 'CONSUMED' | 'EXPIRED' | 'REVOKED';
export type FileEncryptionMode = 'SSE_S3' | 'SSE_KMS' | 'ENVELOPE_KMS';

export interface FilePolicyRule {
  readonly maxSizeBytes: number;
  readonly allowedMimeTypes: Readonly<Record<string, readonly string[]>>;
  readonly retentionYears: number | null;
}

export interface FileStoragePolicyConfig {
  readonly rules: Readonly<Record<FileBizType, FilePolicyRule>>;
  readonly signedUrlTtlSeconds: Readonly<Record<FileSensitivity, number>>;
}

export interface ObjectStoragePort {
  putObject(input: { objectKey: string; body: Buffer | NodeJS.ReadableStream; contentType: string; sha256: string }): Promise<void>;
  createPresignedDownloadUrl(input: { objectKey: string; expiresAt: Date; contentDisposition: string }): Promise<string>;
  getObjectStream(objectKey: string): Promise<NodeJS.ReadableStream>;
  moveToQuarantine(sourceKey: string, quarantineKey: string): Promise<void>;
  archiveOrDeleteObject(objectKey: string, mode: 'ARCHIVE' | 'PURGE'): Promise<void>;
}

export interface VirusScannerPort {
  scan(input: { fileId: string; objectKey: string; sha256: string }): Promise<{ status: 'CLEAN' | 'INFECTED'; engine: string; detailCode?: string }>;
}

export interface FileCryptoPort {
  readonly mode: FileEncryptionMode;
  encryptText(plaintext: string): Promise<{ ciphertext: string; kmsKeyId?: string }>;
  decryptText(ciphertext: string, kmsKeyId?: string): Promise<string>;
}
