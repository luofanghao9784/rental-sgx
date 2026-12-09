import { Controller, Get, Param, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Public } from '../auth/auth.constants';
import { ProjectScopeGuard, ProjectScopeSource, SharedAuthRoute } from '../auth/rbac.guards';
import { DomainHttpException } from '../common/http-envelope';
import type { UnifiedActorContext } from '../external-auth/external-auth.constants';
import { SharedStaffAndEntrustAuthGuard } from '../external-auth/external-auth.guards';
import { housingFilingExportQuerySchema } from './contract.schemas';
import { HousingFilingExportService } from './housing-filing-export.service';

type SharedRequest = FastifyRequest & { actor?: UnifiedActorContext };

// RQ-006 §3.1：导出挂共享认证（INTERNAL_STAFF 与 CLIENT_READONLY；TENANT 401）+ 项目范围守卫；
// 权限在服务层按 contract:housing_filing_export 判定（外部只读主体按 Spec §3.2 放行）。
@Controller('api/v1/projects/:projectId/contracts/housing-filing')
@Public()
@SharedAuthRoute()
@UseGuards(SharedStaffAndEntrustAuthGuard, ProjectScopeGuard)
export class HousingFilingExportController {
  constructor(private readonly housingFilingExportService: HousingFilingExportService) {}

  @Get('export')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  async exportHousingFiling(
    @Param('projectId') projectId: string,
    @Query() query: unknown,
    @Req() request: SharedRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const actor = request.actor;
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未提供有效认证凭据');
    const requestId = request.id || String(request.headers['x-request-id'] ?? 'req-local');
    const result = await this.housingFilingExportService.exportHousingFiling(
      projectId,
      housingFilingExportQuerySchema.parse(query ?? {}),
      actor,
      requestId,
    );
    reply.header('Cache-Control', 'no-store');
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', 'attachment; filename="' + result.fileName + '"');
    await reply.send(result.content);
  }
}
