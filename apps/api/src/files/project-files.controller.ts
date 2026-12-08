import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Public } from '../auth/auth.constants';
import { ProjectScopeGuard, ProjectScopeSource, RbacPermissionGuard, RequireAnyPermission, RequirePermission, SharedAuthRoute } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import type { UnifiedActorContext } from '../external-auth/external-auth.constants';
import { SharedStaffAndEntrustAuthGuard } from '../external-auth/external-auth.guards';
import { FilesDownloadService } from './files.download.service';
import { DownloadModeQuerySchema, UploadFileBodySchema, UuidSchema } from './files.schemas';
import { FilesService } from './files.service';

type SharedRequest = FastifyRequest & { actor?: UnifiedActorContext };

/** 项目文件共享路由（P-02 §6.2）：SharedStaffAndEntrustAuthGuard -> RBAC -> ProjectScopeGuard。 */
@Controller('api/v1/projects/:projectId/files')
@Public()
@SharedAuthRoute()
@UseGuards(SharedStaffAndEntrustAuthGuard, RbacPermissionGuard, ProjectScopeGuard)
export class ProjectFilesController {
  constructor(
    private readonly filesService: FilesService,
    private readonly filesDownloadService: FilesDownloadService,
  ) {}

  @Post()
  @HttpCode(201)
  @RequirePermission('file:upload')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  async upload(@Param('projectId') projectId: string, @Body() body: unknown, @Req() request: SharedRequest) {
    const actor = requireActor(request);
    if (actor.actorType !== 'INTERNAL_STAFF' || !actor.staffId) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权执行该操作');
    extractIdempotencyKey(request.headers);
    return this.filesService.uploadFile({ staffId: actor.staffId, roles: actor.roles, projectId, body: UploadFileBodySchema.parse(body), headers: request.headers, requestId: resolveRequestId(request) });
  }

  /** 详情（粗粒度 file:download | document:view_original，服务层再按 sensitivity 精校）。 */
  @Get(':fileId')
  @HttpCode(200)
  @RequireAnyPermission('file:download', 'document:view_original')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  async metadata(@Param('projectId') projectId: string, @Param('fileId') fileId: string, @Req() request: SharedRequest) {
    return this.filesDownloadService.getFileMetadata({ fileId: UuidSchema.parse(fileId), projectId, actor: requireActor(request), requestId: resolveRequestId(request) });
  }

  @Get(':fileId/download-url')
  @HttpCode(200)
  @RequireAnyPermission('file:download', 'document:view_original')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  async downloadUrl(@Param('projectId') projectId: string, @Param('fileId') fileId: string, @Query() query: unknown, @Req() request: SharedRequest) {
    const { mode } = DownloadModeQuerySchema.parse(query ?? {});
    return this.filesDownloadService.createDownloadUrl({ fileId: UuidSchema.parse(fileId), projectId, actor: requireActor(request), requestId: resolveRequestId(request) }, mode);
  }
}

function requireActor(request: SharedRequest): UnifiedActorContext {
  const actor = request.actor;
  if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未提供有效认证凭据');
  return actor;
}

function resolveRequestId(request: FastifyRequest): string {
  return request.id || String(request.headers['x-request-id'] ?? 'req-local');
}
