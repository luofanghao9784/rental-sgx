import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createFixedClock } from '../../../../packages/domain-rules/src/clock';
import { DomainHttpException } from '../../src/common/http-envelope';
import {
  assertCanPurgeOrArchive, assertCanSoftDelete, assertFileDownloadable, assertSignedUrlValid,
  computeRetentionExpiresAt, computeSha256Hex, computeSignedUrlExpiresAt, isEligibleForExpiryCleanup,
  resolveFileSensitivity, sniffMimeType, transitionLifecycleStatus, transitionScanStatus, validateFileUpload,
  type FileBizType, type FileStoragePolicyConfig,
} from '../../src/file-storage';

const TEST_POLICY_CONFIG: FileStoragePolicyConfig = {
  rules: {
    TENANT_ID_ORIGINAL: { maxSizeBytes: 1024, allowedMimeTypes: { 'image/jpeg': ['jpg', 'jpeg'], 'image/png': ['png'] }, retentionYears: null },
    TENANT_QUALIFICATION_DOC: { maxSizeBytes: 2048, allowedMimeTypes: { 'application/pdf': ['pdf'], 'image/jpeg': ['jpg', 'jpeg'] }, retentionYears: 5 },
    CONTRACT_SCAN: { maxSizeBytes: 2048, allowedMimeTypes: { 'application/pdf': ['pdf'] }, retentionYears: 5 },
    REPAIR_PHOTO: { maxSizeBytes: 1024, allowedMimeTypes: { 'image/jpeg': ['jpg', 'jpeg'], 'image/webp': ['webp'] }, retentionYears: 2 },
    CHECKOUT_INSPECTION_PHOTO: { maxSizeBytes: 1024, allowedMimeTypes: { 'image/png': ['png'] }, retentionYears: 2 },
    PROPERTY_ATTACHMENT: { maxSizeBytes: 2048, allowedMimeTypes: { 'application/pdf': ['pdf'], 'image/png': ['png'] }, retentionYears: null },
  },
  signedUrlTtlSeconds: { GENERAL_ATTACHMENT: 300, ORIGINAL_DOCUMENT: 60 },
};

const JPEG_BUF = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
const PNG_BUF = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const WEBP_BUF = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
const PDF_BUF = Buffer.from('%PDF-1.7\n%测试-勿用\n', 'utf8');
const EXE_MZ_BUF = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);

function expectDomainError(action: () => unknown, status: number, errorCode: string): DomainHttpException {
  try {
    action();
    expect.unreachable(`Expected DomainHttpException(${status}, ${errorCode})`);
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    const err = error as DomainHttpException;
    expect(err.getStatus()).toBe(status);
    expect(err.errorCode).toBe(errorCode);
    return err;
  }
}

describe('P-02 文件存储敏感分级、魔数校验与状态机纯单测', () => {
  it('服务端强制映射 FileBizType -> FileSensitivity 并拒绝未知类型', () => {
    expect(resolveFileSensitivity('TENANT_ID_ORIGINAL')).toBe('ORIGINAL_DOCUMENT');
    expect(resolveFileSensitivity('TENANT_QUALIFICATION_DOC')).toBe('ORIGINAL_DOCUMENT');
    const generalTypes: FileBizType[] = ['CONTRACT_SCAN', 'REPAIR_PHOTO', 'CHECKOUT_INSPECTION_PHOTO', 'PROPERTY_ATTACHMENT'];
    for (const bizType of generalTypes) expect(resolveFileSensitivity(bizType)).toBe('GENERAL_ATTACHMENT');
    expectDomainError(() => resolveFileSensitivity('UNKNOWN_TYPE' as FileBizType), 400, 'FILE_TYPE_NOT_ALLOWED');
  });

  it('魔数嗅探、大小上限、扩展名交叉校验与 SHA-256 校验', () => {
    expect(sniffMimeType(JPEG_BUF)).toBe('image/jpeg');
    expect(sniffMimeType(PNG_BUF)).toBe('image/png');
    expect(sniffMimeType(WEBP_BUF)).toBe('image/webp');
    expect(sniffMimeType(PDF_BUF)).toBe('application/pdf');
    expect(sniffMimeType(EXE_MZ_BUF)).toBeNull();

    expectDomainError(() => validateFileUpload({ bizType: 'TENANT_ID_ORIGINAL', originalFilename: '测试-勿用.jpg', buffer: Buffer.alloc(0) }, TEST_POLICY_CONFIG), 400, 'FILE_REQUIRED');
    expectDomainError(() => validateFileUpload({ bizType: 'TENANT_ID_ORIGINAL', originalFilename: '测试-勿用.jpg', buffer: Buffer.concat([JPEG_BUF, Buffer.alloc(1025)]) }, TEST_POLICY_CONFIG), 400, 'FILE_SIZE_EXCEEDED');
    const spoofErr = expectDomainError(() => validateFileUpload({ bizType: 'TENANT_ID_ORIGINAL', originalFilename: '测试-勿用-敏感姓名.jpg', buffer: EXE_MZ_BUF }, TEST_POLICY_CONFIG), 400, 'FILE_TYPE_NOT_ALLOWED');
    expect(spoofErr.message).toBe('无法识别的文件类型或不在允许白名单内');

    expectDomainError(() => validateFileUpload({ bizType: 'CONTRACT_SCAN', originalFilename: '测试-勿用.pdf', buffer: PNG_BUF }, TEST_POLICY_CONFIG), 400, 'FILE_TYPE_NOT_ALLOWED');
    expectDomainError(() => validateFileUpload({ bizType: 'TENANT_ID_ORIGINAL', originalFilename: '测试-勿用.jpg', buffer: JPEG_BUF, declaredMimeType: 'image/png' }, TEST_POLICY_CONFIG), 400, 'FILE_TYPE_NOT_ALLOWED');

    const expectedSha = createHash('sha256').update(JPEG_BUF).digest('hex');
    expect(computeSha256Hex(JPEG_BUF)).toBe(expectedSha);
    const valid = validateFileUpload({ bizType: 'TENANT_ID_ORIGINAL', originalFilename: '测试-勿用.JPEG', buffer: JPEG_BUF, expectedSha256: expectedSha.toUpperCase() }, TEST_POLICY_CONFIG);
    expect(valid).toStrictEqual({ bizType: 'TENANT_ID_ORIGINAL', sensitivity: 'ORIGINAL_DOCUMENT', mimeType: 'image/jpeg', extension: 'jpeg', sizeBytes: JPEG_BUF.length, sha256: expectedSha });

    expectDomainError(() => validateFileUpload({ bizType: 'TENANT_ID_ORIGINAL', originalFilename: '测试-勿用.jpg', buffer: JPEG_BUF, expectedSha256: '0'.repeat(64) }, TEST_POLICY_CONFIG), 400, 'FILE_CHECKSUM_MISMATCH');
  });

  it('病毒扫描状态机合法/非法流转与 Fail-Closed 下载守卫', () => {
    expect(transitionScanStatus('PENDING_SCAN', 'CLEAN')).toBe('CLEAN');
    expect(transitionScanStatus('PENDING_SCAN', 'INFECTED')).toBe('INFECTED');
    expect(transitionScanStatus('INFECTED', 'QUARANTINED')).toBe('QUARANTINED');

    expectDomainError(() => transitionScanStatus('QUARANTINED', 'CLEAN'), 409, 'CONFLICT');
    expectDomainError(() => transitionScanStatus('INFECTED', 'CLEAN'), 409, 'CONFLICT');
    expectDomainError(() => transitionScanStatus('CLEAN', 'INFECTED'), 409, 'CONFLICT');

    expect(assertFileDownloadable('CLEAN', 'ACTIVE')).toBeUndefined();
    expectDomainError(() => assertFileDownloadable('PENDING_SCAN', 'ACTIVE'), 403, 'FILE_SCAN_PENDING');
    expectDomainError(() => assertFileDownloadable('INFECTED', 'ACTIVE'), 403, 'FILE_INFECTED_QUARANTINED');
    expectDomainError(() => assertFileDownloadable('QUARANTINED', 'ACTIVE'), 403, 'FILE_INFECTED_QUARANTINED');
    expectDomainError(() => assertFileDownloadable('CLEAN', 'SOFT_DELETED'), 403, 'AUTH_FORBIDDEN');
  });

  it('retentionExpiresAt !== null 空值保护、legalHold 与保留期边界（Asia/Shanghai）', () => {
    const clock = createFixedClock('2026-12-08');
    expect(computeRetentionExpiresAt(clock.now(), null)).toBeNull();
    const expiresAt = computeRetentionExpiresAt(clock.now(), 5);
    expect(expiresAt?.toISOString()).toBe('2031-12-07T16:00:00.000Z');

    const held = { lifecycleStatus: 'ACTIVE' as const, legalHold: true, retentionExpiresAt: clock.now() };
    expectDomainError(() => assertCanSoftDelete(held), 409, 'FILE_RETENTION_LOCKED');
    expectDomainError(() => assertCanPurgeOrArchive(held, clock), 409, 'FILE_RETENTION_LOCKED');
    expect(isEligibleForExpiryCleanup(held, clock)).toBe(false);

    const nullRetention = { lifecycleStatus: 'ACTIVE' as const, legalHold: false, retentionExpiresAt: null };
    expect(assertCanSoftDelete(nullRetention)).toBeUndefined();
    expect(transitionLifecycleStatus('ACTIVE', 'SOFT_DELETED', nullRetention, clock)).toBe('SOFT_DELETED');
    expectDomainError(() => assertCanPurgeOrArchive(nullRetention, clock), 409, 'FILE_RETENTION_LOCKED');
    expect(isEligibleForExpiryCleanup(nullRetention, clock)).toBe(false);

    const withRetention = { lifecycleStatus: 'SOFT_DELETED' as const, legalHold: false, retentionExpiresAt: expiresAt };
    clock.freeze('2031-12-07T15:59:59.999Z');
    expect(isEligibleForExpiryCleanup(withRetention, clock)).toBe(false);
    expectDomainError(() => assertCanPurgeOrArchive(withRetention, clock), 409, 'FILE_RETENTION_LOCKED');

    clock.freeze('2031-12-07T16:00:00.000Z');
    expect(isEligibleForExpiryCleanup(withRetention, clock)).toBe(true);
    expect(transitionLifecycleStatus('SOFT_DELETED', 'PURGED', withRetention, clock)).toBe('PURGED');
    expectDomainError(() => transitionLifecycleStatus('PURGED', 'ACTIVE', withRetention, clock), 409, 'CONFLICT');
  });

  it('短时签名 URL [issuedAt, expiresAt) 左闭右开区间边界', () => {
    const clock = createFixedClock('2026-12-08');
    const ttl = TEST_POLICY_CONFIG.signedUrlTtlSeconds.ORIGINAL_DOCUMENT;
    const { issuedAt, expiresAt } = computeSignedUrlExpiresAt(clock, ttl);
    expect(expiresAt.getTime() - issuedAt.getTime()).toBe(ttl * 1000);

    expect(assertSignedUrlValid(issuedAt, expiresAt, clock)).toBeUndefined();
    clock.advanceMs(ttl * 1000 - 1);
    expect(assertSignedUrlValid(issuedAt, expiresAt, clock)).toBeUndefined();
    clock.advanceMs(1);
    expectDomainError(() => assertSignedUrlValid(issuedAt, expiresAt, clock), 403, 'FILE_URL_EXPIRED');

    const futureClock = createFixedClock('2026-12-08');
    futureClock.advanceMs(-1);
    expectDomainError(() => assertSignedUrlValid(issuedAt, expiresAt, futureClock), 403, 'AUTH_FORBIDDEN');
  });
});
