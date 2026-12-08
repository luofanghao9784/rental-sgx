import { Controller, Get, Param, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Public } from '../auth/auth.constants';
import { FilesDownloadService } from './files.download.service';

/** 受控流下载（P-02 §6.2）：@Public() + 验签 + 有效期 + 实时复核 CLEAN/ACTIVE，任意异常统一 403 禁 404。 */
@Controller('api/v1/files')
@Public()
export class FilesStreamController {
  constructor(private readonly filesDownloadService: FilesDownloadService) {}

  @Get('stream/:signedToken')
  async stream(@Param('signedToken') signedToken: string, @Req() request: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    const requestId = request.id || String(request.headers['x-request-id'] ?? 'req-local');
    const file = await this.filesDownloadService.openStream(signedToken, requestId);
    reply.header('Cache-Control', 'no-store');
    reply.header('Content-Type', file.mimeType);
    reply.header('Content-Disposition', `attachment; filename="${file.safeDisplayName}"`);
    await reply.send(file.stream);
  }
}
