// P-02 文件存储纯策略：敏感分级映射、魔数 MIME 嗅探、SHA-256 校验与状态机
import { hash } from 'node:crypto';
import { DomainHttpException } from '../common/http-envelope';
import type { FileBizType, FileLifecycleStatus, FileScanStatus, FileSensitivity, FileStoragePolicyConfig } from './ports';

const SHANGHAI_OFFSET_MS = 8 * 3_600_000;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export interface FileClockPort {
  now(): Date;
}

function formatShanghaiDate(date: Date): string {
  return new Date(date.getTime() + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

const BIZ_TYPE_SENSITIVITY: Readonly<Record<FileBizType, FileSensitivity>> = {
  TENANT_ID_ORIGINAL: 'ORIGINAL_DOCUMENT',
  TENANT_QUALIFICATION_DOC: 'ORIGINAL_DOCUMENT',
  CONTRACT_SCAN: 'GENERAL_ATTACHMENT',
  REPAIR_PHOTO: 'GENERAL_ATTACHMENT',
  CHECKOUT_INSPECTION_PHOTO: 'GENERAL_ATTACHMENT',
  PROPERTY_ATTACHMENT: 'GENERAL_ATTACHMENT',
};

const ALLOWED_SCAN_TRANSITIONS: Readonly<Record<FileScanStatus, readonly FileScanStatus[]>> = {
  PENDING_SCAN: ['CLEAN', 'INFECTED'],
  CLEAN: [],
  INFECTED: ['QUARANTINED'],
  QUARANTINED: [],
};

export function resolveFileSensitivity(bizType: FileBizType): FileSensitivity {
  const sensitivity = BIZ_TYPE_SENSITIVITY[bizType];
  if (!sensitivity) throw new DomainHttpException(400, 'FILE_TYPE_NOT_ALLOWED', '不支持的文件业务类型');
  return sensitivity;
}

export function sniffMimeType(buffer: Buffer): string | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  ) return 'image/png';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return 'image/webp';
  }
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  if (buffer.length >= 6 && (buffer.subarray(0, 6).toString('ascii') === 'GIF87a' || buffer.subarray(0, 6).toString('ascii') === 'GIF89a')) {
    return 'image/gif';
  }
  return null;
}

export function computeSha256Hex(buffer: Buffer): string {
  return hash('sha256', buffer, 'hex');
}

function extractNormalizedExtension(filename: string): string {
  const base = filename.trim().split(/[\\/]/).pop() ?? '';
  const dotIdx = base.lastIndexOf('.');
  return dotIdx <= 0 || dotIdx === base.length - 1 ? '' : base.slice(dotIdx + 1).toLowerCase();
}

export interface ValidateFileUploadInput {
  readonly bizType: FileBizType;
  readonly originalFilename: string;
  readonly buffer: Buffer;
  readonly declaredMimeType?: string;
  readonly expectedSha256?: string;
}

export interface ValidatedFileUpload {
  readonly bizType: FileBizType;
  readonly sensitivity: FileSensitivity;
  readonly mimeType: string;
  readonly extension: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

export function validateFileUpload(input: ValidateFileUploadInput, config: FileStoragePolicyConfig): ValidatedFileUpload {
  const sensitivity = resolveFileSensitivity(input.bizType);
  const rule = config.rules[input.bizType];
  if (!rule) throw new DomainHttpException(400, 'FILE_TYPE_NOT_ALLOWED', '未配置该业务类型的文件策略');
  if (!input.buffer || input.buffer.length === 0) throw new DomainHttpException(400, 'FILE_REQUIRED', '文件内容不能为空');
  if (input.buffer.length > rule.maxSizeBytes) throw new DomainHttpException(400, 'FILE_SIZE_EXCEEDED', '文件大小超出允许上限');

  const sniffedMime = sniffMimeType(input.buffer);
  if (!sniffedMime) throw new DomainHttpException(400, 'FILE_TYPE_NOT_ALLOWED', '无法识别的文件类型或不在允许白名单内');
  const allowedExts = rule.allowedMimeTypes[sniffedMime];
  if (!allowedExts || allowedExts.length === 0) throw new DomainHttpException(400, 'FILE_TYPE_NOT_ALLOWED', '文件真实 MIME 类型不在业务白名单内');

  const extension = extractNormalizedExtension(input.originalFilename);
  if (!extension || !allowedExts.includes(extension)) {
    throw new DomainHttpException(400, 'FILE_TYPE_NOT_ALLOWED', '文件扩展名与真实内容类型不匹配');
  }
  if (input.declaredMimeType && input.declaredMimeType.trim().toLowerCase() !== sniffedMime) {
    throw new DomainHttpException(400, 'FILE_TYPE_NOT_ALLOWED', '声明 MIME 类型与真实内容类型不一致');
  }

  const sha256 = computeSha256Hex(input.buffer);
  if (input.expectedSha256 !== undefined) {
    const normalizedExpected = input.expectedSha256.trim().toLowerCase();
    if (!SHA256_HEX_RE.test(normalizedExpected) || normalizedExpected !== sha256) {
      throw new DomainHttpException(400, 'FILE_CHECKSUM_MISMATCH', '文件 SHA-256 校验和不匹配');
    }
  }
  return { bizType: input.bizType, sensitivity, mimeType: sniffedMime, extension, sizeBytes: input.buffer.length, sha256 };
}

export function transitionScanStatus(current: FileScanStatus, next: FileScanStatus): FileScanStatus {
  if (!ALLOWED_SCAN_TRANSITIONS[current].includes(next)) {
    throw new DomainHttpException(409, 'CONFLICT', `非法的病毒扫描状态流转: ${current} -> ${next}`);
  }
  return next;
}

export function assertFileDownloadable(scanStatus: FileScanStatus, lifecycleStatus: FileLifecycleStatus): void {
  if (scanStatus === 'PENDING_SCAN') throw new DomainHttpException(403, 'FILE_SCAN_PENDING', '文件尚未完成病毒扫描，禁止访问');
  if (scanStatus === 'INFECTED' || scanStatus === 'QUARANTINED') {
    throw new DomainHttpException(403, 'FILE_INFECTED_QUARANTINED', '文件已命中威胁并隔离，禁止访问');
  }
  if (lifecycleStatus !== 'ACTIVE') throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '文件当前生命周期状态不可下载');
}

export function computeRetentionExpiresAt(uploadedAt: Date, retentionYears: number | null): Date | null {
  if (retentionYears === null) return null;
  if (!Number.isInteger(retentionYears) || retentionYears <= 0) {
    throw new DomainHttpException(400, 'VALIDATION_ERROR', '保留年限配置必须为正整数');
  }
  const [year, month, day] = formatShanghaiDate(uploadedAt).split('-').map(Number);
  const targetYear = year + retentionYears;
  const isLeap = (targetYear % 4 === 0 && targetYear % 100 !== 0) || targetYear % 400 === 0;
  const clampedDay = month === 2 && day === 29 && !isLeap ? 28 : day;
  return new Date(Date.UTC(targetYear, month - 1, clampedDay) - SHANGHAI_OFFSET_MS);
}

export interface FileRetentionState {
  readonly lifecycleStatus: FileLifecycleStatus;
  readonly legalHold: boolean;
  readonly retentionExpiresAt: Date | null;
}

export function assertCanSoftDelete(state: Pick<FileRetentionState, 'lifecycleStatus' | 'legalHold'>): void {
  if (state.legalHold) throw new DomainHttpException(409, 'FILE_RETENTION_LOCKED', '文件处于法律/审计保留锁状态，禁止删除');
  if (state.lifecycleStatus !== 'ACTIVE') throw new DomainHttpException(409, 'CONFLICT', '仅 ACTIVE 状态文件允许逻辑软删除');
}

export function assertCanPurgeOrArchive(state: FileRetentionState, clock: FileClockPort): void {
  if (state.legalHold) throw new DomainHttpException(409, 'FILE_RETENTION_LOCKED', '文件处于法律/审计保留锁状态，禁止清理');
  if (state.lifecycleStatus !== 'ACTIVE' && state.lifecycleStatus !== 'SOFT_DELETED') {
    throw new DomainHttpException(409, 'CONFLICT', '当前生命周期状态不允许执行到期清理');
  }
  if (state.retentionExpiresAt === null || clock.now().getTime() < state.retentionExpiresAt.getTime()) {
    throw new DomainHttpException(409, 'FILE_RETENTION_LOCKED', '文件仍在保留期内或未配置到期时间，禁止物理清理');
  }
}

export function isEligibleForExpiryCleanup(state: FileRetentionState, clock: FileClockPort): boolean {
  return (
    state.retentionExpiresAt !== null &&
    state.retentionExpiresAt.getTime() <= clock.now().getTime() &&
    state.legalHold === false &&
    (state.lifecycleStatus === 'ACTIVE' || state.lifecycleStatus === 'SOFT_DELETED')
  );
}

export function transitionLifecycleStatus(
  current: FileLifecycleStatus,
  next: FileLifecycleStatus,
  context: Pick<FileRetentionState, 'legalHold' | 'retentionExpiresAt'>,
  clock: FileClockPort,
): FileLifecycleStatus {
  const state: FileRetentionState = { lifecycleStatus: current, ...context };
  if (next === 'SOFT_DELETED') { assertCanSoftDelete(state); return next; }
  if (next === 'EXPIRED_ARCHIVED' || next === 'PURGED') { assertCanPurgeOrArchive(state, clock); return next; }
  throw new DomainHttpException(409, 'CONFLICT', `非法的生命周期状态流转: ${current} -> ${next}`);
}

export function computeSignedUrlExpiresAt(clock: FileClockPort, ttlSeconds: number): { issuedAt: Date; expiresAt: Date } {
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) throw new DomainHttpException(400, 'VALIDATION_ERROR', '签名有效期 TTL 必须大于 0');
  const issuedAt = clock.now();
  return { issuedAt, expiresAt: new Date(issuedAt.getTime() + Math.trunc(ttlSeconds) * 1000) };
}

export function assertSignedUrlValid(issuedAt: Date, expiresAt: Date, clock: FileClockPort): void {
  const nowMs = clock.now().getTime();
  if (nowMs < issuedAt.getTime()) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '签名下载链接尚未生效');
  if (nowMs >= expiresAt.getTime()) throw new DomainHttpException(403, 'FILE_URL_EXPIRED', '短时签名下载链接已过期');
}
