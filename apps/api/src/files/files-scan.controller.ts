import { Body, Controller, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { extractIdempotencyKey } from '../common/concurrency';
import { FilesService } from './files.service';
import { ScanResultBodySchema, UuidSchema } from './files.schemas';

/** 纯内部病毒扫描回调（P-02 §6.2）：依赖全局 InternalAuthGuard 拒收外部令牌，不挂 RBAC 矩阵操作码。 */
@Controller('api/v1/files')
export class FilesScanController {
  constructor(private readonly files: FilesService) {}

  @Post(':fileId/scan-result')
  @HttpCode(200)
  applyScanResult(@Param('fileId') fileId: string, @Body() body: unknown, @Req() req: FastifyRequest & { id?: string }) {
    const parsedFileId = UuidSchema.parse(fileId);
    const parsedBody = ScanResultBodySchema.parse(body);
    const requestId = req.id || String(req.headers['x-request-id'] ?? 'req-local');
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.files.applyScanResult({ fileId: parsedFileId, body: parsedBody, requestId, idempotencyKey });
  }
}
