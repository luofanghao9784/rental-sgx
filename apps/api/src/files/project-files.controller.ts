import { Body, Controller, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Public } from '../auth/auth.constants';
import { ProjectScopeGuard, ProjectScopeSource, RbacPermissionGuard, RequirePermission, SharedAuthRoute } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import type { UnifiedActorContext } from '../external-auth/external-auth.constants';
import { SharedStaffAndEntrustAuthGuard } from '../external-auth/external-auth.guards';
import { UploadFileBodySchema } from './files.schemas';
import { FilesService } from './files.service';

type SharedRequest = FastifyRequest & { actor?: UnifiedActorContext };

/** 项目文件共享路由（P-02 §6.2）：SharedStaffAndEntrustAuthGuard -> RBAC -> ProjectScopeGuard。 */
@Controller('api/v1/projects/:projectId/files')
@Public()
@SharedAuthRoute()
@UseGuards(SharedStaffAndEntrustAuthGuard, RbacPermissionGuard, ProjectScopeGuard)
export class ProjectFilesController {
  constructor(private readonly filesService: FilesService) {}

  @Post()
  @HttpCode(201)
  @RequirePermission('file:upload')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  async upload(@Param('projectId') projectId: string, @Body() body: unknown, @Req() request: SharedRequest) {
    const actor = request.actor;
    if (!actor || actor.actorType !== 'INTERNAL_STAFF' || !actor.staffId) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权执行该操作');
    extractIdempotencyKey(request.headers);
    return this.filesService.uploadFile({ staffId: actor.staffId, roles: actor.roles, projectId, body: UploadFileBodySchema.parse(body), headers: request.headers, requestId: resolveRequestId(request) });
  }
}

function resolveRequestId(request: FastifyRequest): string {
  return request.id || String(request.headers['x-request-id'] ?? 'req-local');
}
