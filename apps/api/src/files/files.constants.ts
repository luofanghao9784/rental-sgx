import type { FileStoragePolicyConfig } from '../file-storage/ports';

/** FilesModule 依赖注入 token（端口与配置解耦，禁止在业务代码直接 new 云厂商客户端）。 */
export const FILES_OBJECT_STORAGE_PORT = Symbol('FILES_OBJECT_STORAGE_PORT');
export const FILES_VIRUS_SCANNER_PORT = Symbol('FILES_VIRUS_SCANNER_PORT');
export const FILES_POLICY_CONFIG = Symbol('FILES_POLICY_CONFIG');
export const FILES_CAPABILITY_SWITCHES = Symbol('FILES_CAPABILITY_SWITCHES');
export const FILES_STREAM_TOKEN_SECRET = Symbol('FILES_STREAM_TOKEN_SECRET');

/** 本地/CI 默认签名密钥；生产必须通过环境变量 FILES_STREAM_TOKEN_SECRET 注入。 */
export const FILES_DEV_STREAM_TOKEN_SECRET = 'sgx-dev-files-stream-token-secret-change-me';

export interface FileCapabilitySwitches {
  /** #26 决策已定默认口径：委托方默认不可查看证件原件；TBD-FILE-08 拍板前保持 false。 */
  readonly entrustCanViewOriginalDocs: boolean;
}

export const FILES_DEFAULT_CAPABILITY_SWITCHES: FileCapabilitySwitches = Object.freeze({ entrustCanViewOriginalDocs: false });

const MB = 1024 * 1024;
const IMAGE_OR_PDF: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'image/jpeg': Object.freeze(['jpg', 'jpeg']),
  'image/png': Object.freeze(['png']),
  'application/pdf': Object.freeze(['pdf']),
});
const IMAGE_ONLY: Readonly<Record<string, readonly string[]>> = Object.freeze({
  'image/jpeg': Object.freeze(['jpg', 'jpeg']),
  'image/png': Object.freeze(['png']),
  'image/webp': Object.freeze(['webp']),
});

/**
 * 默认策略仅供本地/CI 与开发环境使用：TBD-FILE-03（大小/MIME/扩展名白名单）与 TBD-FILE-04（保留年限）
 * 尚未拍板，具体值由部署配置经 FilesModule.forRoot({ policyConfig }) 注入，禁止在业务代码写死。
 * retentionYears 一律为 null：确认前不自动物理清理（P-02 §4.4）。
 */
export const FILES_DEFAULT_POLICY_CONFIG: FileStoragePolicyConfig = Object.freeze({
  rules: Object.freeze({
    TENANT_ID_ORIGINAL: Object.freeze({ maxSizeBytes: 10 * MB, allowedMimeTypes: IMAGE_OR_PDF, retentionYears: null }),
    TENANT_QUALIFICATION_DOC: Object.freeze({ maxSizeBytes: 10 * MB, allowedMimeTypes: IMAGE_OR_PDF, retentionYears: null }),
    CONTRACT_SCAN: Object.freeze({ maxSizeBytes: 20 * MB, allowedMimeTypes: IMAGE_OR_PDF, retentionYears: null }),
    REPAIR_PHOTO: Object.freeze({ maxSizeBytes: 10 * MB, allowedMimeTypes: IMAGE_ONLY, retentionYears: null }),
    CHECKOUT_INSPECTION_PHOTO: Object.freeze({ maxSizeBytes: 10 * MB, allowedMimeTypes: IMAGE_ONLY, retentionYears: null }),
    PROPERTY_ATTACHMENT: Object.freeze({ maxSizeBytes: 20 * MB, allowedMimeTypes: IMAGE_OR_PDF, retentionYears: null }),
  }),
  signedUrlTtlSeconds: Object.freeze({ GENERAL_ATTACHMENT: 300, ORIGINAL_DOCUMENT: 60 }),
});
