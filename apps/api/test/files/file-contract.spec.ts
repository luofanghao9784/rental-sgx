import { createHash } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { CLOCK_PORT, createFixedClock } from '@sgx/domain-rules/clock';
import { describe, expect, it } from 'vitest';
import { DomainHttpException } from '../../src/common/http-envelope';
import {
  FILES_CAPABILITY_SWITCHES,
  FILES_DEFAULT_CAPABILITY_SWITCHES,
  FILES_DEFAULT_POLICY_CONFIG,
  FILES_OBJECT_STORAGE_PORT,
  FILES_POLICY_CONFIG,
} from '../../src/files/files.constants';
import { FilesModule } from '../../src/files/files.module';
import { FILE_BIZ_TYPES, FileAssetMetadataSchema, UploadFileBodySchema } from '../../src/files/files.schemas';
import { InMemoryObjectStorage } from '../../src/files/object-storage.memory';

const VALID_UPLOAD_BODY = {
  fileName: '测试-勿用-合同扫描件.pdf',
  mimeType: 'application/pdf',
  bizType: 'CONTRACT_SCAN',
  roomId: '11111111-1111-4111-8111-111111111111',
  contentBase64: Buffer.from('测试-勿用-文件内容').toString('base64'),
  expectedSha256: '0'.repeat(64),
} as const;

describe('文件模块契约（P-02 §4.2/§6.2，无数据库）', () => {
  it('上传请求体 Zod 契约：合法载荷通过，未知字段/非法 UUID/非法业务类型/非法校验和拒绝', () => {
    expect(UploadFileBodySchema.parse({ ...VALID_UPLOAD_BODY, expectedSha256: undefined })).toMatchObject({ bizType: 'CONTRACT_SCAN' });
    expect(UploadFileBodySchema.safeParse({ ...VALID_UPLOAD_BODY, unexpected: true }).success).toBe(false);
    expect(UploadFileBodySchema.safeParse({ ...VALID_UPLOAD_BODY, contentBase64: '' }).success).toBe(false);
    expect(UploadFileBodySchema.safeParse({ ...VALID_UPLOAD_BODY, roomId: 'not-a-uuid' }).success).toBe(false);
    expect(UploadFileBodySchema.safeParse({ ...VALID_UPLOAD_BODY, bizType: 'UNKNOWN_BIZ' }).success).toBe(false);
    expect(UploadFileBodySchema.safeParse({ ...VALID_UPLOAD_BODY, expectedSha256: 'A'.repeat(64) }).success).toBe(false);
    for (const bizType of FILE_BIZ_TYPES) {
      expect(UploadFileBodySchema.safeParse({ ...VALID_UPLOAD_BODY, bizType, roomId: undefined }).success).toBe(true);
    }
  });

  it('文件元数据响应 Schema：sizeBytes 为安全整数，roomId 可为 null，扫描/生命周期状态受枚举约束', () => {
    const metadata = {
      fileId: '22222222-2222-4222-8222-222222222222',
      projectId: '33333333-3333-4333-8333-333333333333',
      roomId: null,
      bizType: 'CONTRACT_SCAN',
      sensitivity: 'GENERAL_ATTACHMENT',
      mimeType: 'application/pdf',
      sizeBytes: 1024,
      sha256: 'a'.repeat(64),
      scanStatus: 'PENDING_SCAN',
      lifecycleStatus: 'ACTIVE',
      uploadedAt: '2026-12-08T00:00:00.000Z',
      version: 0,
    };
    expect(FileAssetMetadataSchema.parse(metadata)).toEqual(metadata);
    expect(FileAssetMetadataSchema.safeParse({ ...metadata, sizeBytes: -1 }).success).toBe(false);
    expect(FileAssetMetadataSchema.safeParse({ ...metadata, scanStatus: 'UNKNOWN' }).success).toBe(false);
    expect(FileAssetMetadataSchema.safeParse({ ...metadata, sensitivity: 'SECRET' }).success).toBe(false);
  });

  it('默认策略覆盖全部 6 种业务类型，保留年限待确认前为 null，签名 TTL 为正数配置', () => {
    expect(Object.keys(FILES_DEFAULT_POLICY_CONFIG.rules).sort()).toEqual([...FILE_BIZ_TYPES].sort());
    for (const bizType of FILE_BIZ_TYPES) {
      const rule = FILES_DEFAULT_POLICY_CONFIG.rules[bizType];
      expect(rule.maxSizeBytes).toBeGreaterThan(0);
      expect(Object.keys(rule.allowedMimeTypes).length).toBeGreaterThan(0);
      expect(rule.retentionYears).toBeNull();
    }
    expect(FILES_DEFAULT_POLICY_CONFIG.signedUrlTtlSeconds.GENERAL_ATTACHMENT).toBeGreaterThan(0);
    expect(FILES_DEFAULT_POLICY_CONFIG.signedUrlTtlSeconds.ORIGINAL_DOCUMENT).toBeGreaterThan(0);
    expect(FILES_DEFAULT_CAPABILITY_SWITCHES.entrustCanViewOriginalDocs).toBe(false);
  });

  it('内存对象存储：写入/读取/签名 URL/隔离迁移/归档与物理删除，校验和不一致拒绝写入', async () => {
    const storage = new InMemoryObjectStorage();
    const body = Buffer.from('测试-勿用-对象内容');
    const sha256 = createHash('sha256')['update'](body).digest('hex');
    const objectKey = 'projects/33333333-3333-4333-8333-333333333333/CONTRACT_SCAN/2026/12/file-1';
    await storage.putObject({ objectKey, body, contentType: 'application/pdf', sha256 });
    expect(storage.hasObject(objectKey)).toBe(true);
    expect(storage.readObjectBody(objectKey).toString('utf8')).toBe('测试-勿用-对象内容');
    const chunks: Buffer[] = [];
    for await (const chunk of (await storage.getObjectStream(objectKey)) as AsyncIterable<Buffer>) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks).toString('utf8')).toBe('测试-勿用-对象内容');
    const url = await storage.createPresignedDownloadUrl({ objectKey, expiresAt: new Date('2026-12-08T01:00:00.000Z'), contentDisposition: 'attachment' });
    expect(url.includes(encodeURIComponent(objectKey))).toBe(true);

    await expect(storage.putObject({ objectKey: 'projects/p/CONTRACT_SCAN/2026/12/bad', body, contentType: 'application/pdf', sha256: '0'.repeat(64) })).rejects.toBeInstanceOf(DomainHttpException);
    try {
      await storage.putObject({ objectKey: 'projects/p/CONTRACT_SCAN/2026/12/bad-2', body, contentType: 'application/pdf', sha256: '0'.repeat(64) });
      throw new Error('期望校验和不一致被拒绝');
    } catch (error) {
      expect(error).toBeInstanceOf(DomainHttpException);
      expect((error as DomainHttpException).errorCode).toBe('FILE_CHECKSUM_MISMATCH');
      expect((error as DomainHttpException).getStatus()).toBe(400);
    }

    await storage.moveToQuarantine(objectKey, `${objectKey}.quarantine`);
    expect(storage.hasObject(objectKey)).toBe(false);
    expect(storage.hasObject(`${objectKey}.quarantine`)).toBe(true);
    await storage.archiveOrDeleteObject(`${objectKey}.quarantine`, 'ARCHIVE');
    expect(storage.hasObject(`${objectKey}.quarantine`)).toBe(true);
    await storage.archiveOrDeleteObject(`${objectKey}.quarantine`, 'PURGE');
    expect(storage.hasObject(`${objectKey}.quarantine`)).toBe(false);
  });

  it('FilesModule 装配：默认注入内存存储、默认策略与「委托方不可看原件」开关，端口可覆盖', async () => {
    const clock = createFixedClock('2026-12-08');
    const app = await NestFactory.create(FilesModule.forRoot({ clock }), new FastifyAdapter({ logger: false }), { logger: false });
    try {
      await app.init();
      expect(app.get(CLOCK_PORT)).toBe(clock);
      expect(app.get(FILES_OBJECT_STORAGE_PORT)).toBeInstanceOf(InMemoryObjectStorage);
      expect(app.get(FILES_POLICY_CONFIG)).toBe(FILES_DEFAULT_POLICY_CONFIG);
      expect(app.get(FILES_CAPABILITY_SWITCHES)).toEqual({ entrustCanViewOriginalDocs: false });
    } finally {
      await app.close();
    }

    const customStorage = new InMemoryObjectStorage();
    const customApp = await NestFactory.create(
      FilesModule.forRoot({ clock, storagePort: customStorage, capabilitySwitches: { entrustCanViewOriginalDocs: true } }),
      new FastifyAdapter({ logger: false }),
      { logger: false },
    );
    try {
      await customApp.init();
      expect(customApp.get(FILES_OBJECT_STORAGE_PORT)).toBe(customStorage);
      expect(customApp.get(FILES_CAPABILITY_SWITCHES)).toEqual({ entrustCanViewOriginalDocs: true });
    } finally {
      await customApp.close();
    }
  });
});
