import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { DomainHttpException } from '../common/http-envelope';
import type { ObjectStoragePort } from '../file-storage/ports';

interface MemoryObject {
  body: Buffer;
  contentType: string;
  archived: boolean;
}

/**
 * 内存对象存储适配：仅供本地/CI 集成测试与 M1 演示使用（TBD-FILE-01 云厂商未定）。
 * 禁止把该适配当作生产存储；生产通过 FilesModule.forRoot({ storagePort }) 注入真实实现。
 */
export class InMemoryObjectStorage implements ObjectStoragePort {
  private readonly objects = new Map<string, MemoryObject>();

  async putObject(input: { objectKey: string; body: Buffer | NodeJS.ReadableStream; contentType: string; sha256: string }): Promise<void> {
    const body = await this.toBuffer(input.body);
    const actualSha256 = createHash('sha256')['update'](body).digest('hex');
    if (actualSha256 !== input.sha256) throw new DomainHttpException(400, 'FILE_CHECKSUM_MISMATCH', '对象存储写入校验和不一致');
    this.objects.set(input.objectKey, { body, contentType: input.contentType, archived: false });
  }

  async createPresignedDownloadUrl(input: { objectKey: string; expiresAt: Date; contentDisposition: string }): Promise<string> {
    return `https://files.test-勿用.invalid/${encodeURIComponent(input.objectKey)}?expiresAt=${encodeURIComponent(input.expiresAt.toISOString())}&disposition=${encodeURIComponent(input.contentDisposition)}`;
  }

  async getObjectStream(objectKey: string): Promise<NodeJS.ReadableStream> {
    return Readable.from(this.require(objectKey).body);
  }

  async moveToQuarantine(sourceKey: string, quarantineKey: string): Promise<void> {
    const object = this.require(sourceKey);
    this.objects.delete?.(sourceKey);
    this.objects.set(quarantineKey, object);
  }

  async archiveOrDeleteObject(objectKey: string, mode: 'ARCHIVE' | 'PURGE'): Promise<void> {
    const object = this.require(objectKey);
    if (mode === 'PURGE') this.objects.delete?.(objectKey);
    else object.archived = true;
  }

  /** 测试辅助：读取对象内容，生产代码不得使用。 */
  readObjectBody(objectKey: string): Buffer {
    return this.require(objectKey).body;
  }

  hasObject(objectKey: string): boolean {
    return this.objects.has(objectKey);
  }

  private require(objectKey: string): MemoryObject {
    const object = this.objects.get(objectKey);
    if (!object) throw new Error(`对象不存在: ${objectKey}`);
    return object;
  }

  private async toBuffer(body: Buffer | NodeJS.ReadableStream): Promise<Buffer> {
    if (Buffer.isBuffer(body)) return body;
    const chunks: Buffer[] = [];
    for await (const chunk of body) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk as Uint8Array));
    return Buffer.concat(chunks);
  }
}
