import { Body, Controller, Delete, HttpCode, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Public } from '../auth/auth.constants';
import { ProjectScopeGuard, ProjectScopeSource, RbacPermissionGuard, RequirePermission, SharedAuthRoute } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { SharedStaffAndEntrustAuthGuard } from '../external-auth/external-auth.guards';
import type { UnifiedActorContext } from '../external-auth/external-auth.constants';
import { FilesLifecycleService } from './files.lifecycle.service';
import { FilesOriginalGrantService } from './files.original-grant.service';
import { CreateOriginalGrantBodySchema, SetLegalHoldBodySchema, SoftDeleteFileBodySchema, UuidSchema } from './files.schemas';

function requireStaffActor(request: FastifyRequest): { staffId: string; roles: string[] } {
  const actor = (request as FastifyRequest & { actor?: UnifiedActorContext }).actor;
  if (!actor || actor.actorType !== 'INTERNAL_STAFF' || !actor.staffId) {
    throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权执行该操作');
  }
  return { staffId: actor.staffId, roles: actor.roles };
}

function resolveRequestId(request: FastifyRequest): string {
  return request.id || String(request.headers['x-request-id'] ?? 'req-local');
}

@Controller('api/v1/projects/:projectId/files')
@Public()
@SharedAuthRoute()
@UseGuards(SharedStaffAndEntrustAuthGuard, RbacPermissionGuard, ProjectScopeGuard)
export class ProjectFileLifecycleController {
  constructor(private readonly lifecycle: FilesLifecycleService, private readonly originalGrant: FilesOriginalGrantService) {}

  @Delete(':fileId')
  @HttpCode(200)
  @RequirePermission('file:delete')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  async softDelete(@Param('projectId') projectId: string, @Param('fileId') fileId: string, @Body() body: unknown, @Req() request: FastifyRequest) {
    const actor = requireStaffActor(request);
    const payload = SoftDeleteFileBodySchema.parse(body);
    return this.lifecycle.softDeleteFile({ projectId, fileId: UuidSchema.parse(fileId), ...payload, ...actor, requestId: resolveRequestId(request), idempotencyKey: extractIdempotencyKey(request.headers) });
  }

  @Post(':fileId/original-grants')
  @HttpCode(201)
  @RequirePermission('file:original_grant')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  async createOriginalGrant(@Param('projectId') projectId: string, @Param('fileId') fileId: string, @Body() body: unknown, @Req() request: FastifyRequest) {
    const actor = requireStaffActor(request);
    const payload = CreateOriginalGrantBodySchema.parse(body);
    return this.originalGrant.createOriginalGrant({ projectId, fileId: UuidSchema.parse(fileId), ...payload, staffId: actor.staffId, roles: actor.roles, requestId: resolveRequestId(request), idempotencyKey: extractIdempotencyKey(request.headers) });
  }

  @Patch(':fileId/legal-hold')
  @HttpCode(200)
  @RequirePermission('file:legal_hold')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  async setLegalHold(@Param('projectId') projectId: string, @Param('fileId') fileId: string, @Body() body: unknown, @Req() request: FastifyRequest) {
    const actor = requireStaffActor(request);
    const payload = SetLegalHoldBodySchema.parse(body);
    return this.lifecycle.setLegalHold({ projectId, fileId: UuidSchema.parse(fileId), ...payload, ...actor, requestId: resolveRequestId(request), idempotencyKey: extractIdempotencyKey(request.headers) });
  }
}
