import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Public } from '../auth/auth.constants';
import { InternalAuthGuard, type AuthenticatedRequest } from '../auth/internal-auth.guard';
import { ProjectScopeGuard, ProjectScopeSource, RbacPermissionGuard, RequirePermission, SharedAuthRoute } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import type { UnifiedActorContext } from '../external-auth/external-auth.constants';
import { SharedStaffAndEntrustAuthGuard } from '../external-auth/external-auth.guards';
import { AcceptWorkOrderBodySchema, CompleteWorkOrderBodySchema, CreateWorkOrderBodySchema, JudgeResponsibilityBodySchema, ListWorkOrdersQuerySchema } from './work-order.schemas';
import { WorkOrderService, type WorkOrderActor } from './work-order.service';

const PROJECT_SCOPE = { kind: 'PROJECT', from: 'params', key: 'projectId' } as const;

function resolveRequestId(request: FastifyRequest): string {
  return request.id || String(request.headers['x-request-id'] ?? 'req-local');
}

function toInternalActor(request: AuthenticatedRequest): WorkOrderActor {
  const actor = request.actor;
  if (!actor || actor.actorType !== 'INTERNAL_STAFF') throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权执行该操作');
  return { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, roles: actor.roles };
}

function toSharedActor(request: FastifyRequest): WorkOrderActor {
  const actor = (request as FastifyRequest & { actor?: UnifiedActorContext }).actor;
  if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未提供有效认证凭据');
  return { actorType: actor.actorType, actorId: actor.actorType === 'INTERNAL_STAFF' ? (actor.staffId ?? actor.actorId) : actor.actorId, roles: actor.roles };
}

/** 纯内部路由：内部员工代录报修工单（RQ-010 §6.1 POST /projects/:projectId/repairs）。 */
@Controller('api/v1')
@UseGuards(InternalAuthGuard)
export class InternalWorkOrdersController {
  constructor(private readonly service: WorkOrderService) {}

  @Post('projects/:projectId/repairs')
  @HttpCode(201)
  @RequirePermission('repair:create_internal')
  @ProjectScopeSource(PROJECT_SCOPE)
  async create(@Req() request: AuthenticatedRequest, @Param('projectId') projectId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(request.headers);
    return this.service.createWorkOrder({
      projectId,
      actor: toInternalActor(request),
      body: CreateWorkOrderBodySchema.parse(body),
      idempotencyKey,
      requestId: resolveRequestId(request),
    });
  }
}

/** 项目共享路由：内部员工与委托方只读主体（RBAC/ProjectScope 在共享认证后复跑，PENDING 一律 403）。 */
@Controller('api/v1/projects/:projectId/repairs')
@Public()
@SharedAuthRoute()
@UseGuards(SharedStaffAndEntrustAuthGuard, RbacPermissionGuard, ProjectScopeGuard)
export class SharedWorkOrdersController {
  constructor(private readonly service: WorkOrderService) {}

  @Get()
  @RequirePermission('repair:read')
  @ProjectScopeSource(PROJECT_SCOPE)
  async list(@Req() request: FastifyRequest, @Param('projectId') projectId: string, @Query() query: unknown) {
    return this.service.listWorkOrders(projectId, ListWorkOrdersQuerySchema.parse(query ?? {}));
  }

  @Get(':workOrderId')
  @RequirePermission('repair:read')
  @ProjectScopeSource(PROJECT_SCOPE)
  async detail(@Param('projectId') projectId: string, @Param('workOrderId') workOrderId: string) {
    return this.service.getWorkOrder(projectId, workOrderId);
  }

  @Post(':workOrderId/accept')
  @HttpCode(200)
  @RequirePermission('repair:handle')
  @ProjectScopeSource(PROJECT_SCOPE)
  async accept(@Req() request: FastifyRequest, @Param('projectId') projectId: string, @Param('workOrderId') workOrderId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(request.headers);
    return this.service.acceptWorkOrder({
      projectId, workOrderId, actor: toSharedActor(request),
      body: { ...AcceptWorkOrderBodySchema.parse(body) } as never,
      idempotencyKey, requestId: resolveRequestId(request),
    });
  }

  @Post(':workOrderId/complete')
  @HttpCode(200)
  @RequirePermission('repair:handle')
  @ProjectScopeSource(PROJECT_SCOPE)
  async complete(@Req() request: FastifyRequest, @Param('projectId') projectId: string, @Param('workOrderId') workOrderId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(request.headers);
    return this.service.completeWorkOrder({
      projectId, workOrderId, actor: toSharedActor(request),
      body: { ...CompleteWorkOrderBodySchema.parse(body) } as never,
      idempotencyKey, requestId: resolveRequestId(request),
    });
  }

  @Post(':workOrderId/responsibility')
  @HttpCode(200)
  @RequirePermission('repair:judge_responsibility')
  @ProjectScopeSource(PROJECT_SCOPE)
  async judge(@Req() request: FastifyRequest, @Param('projectId') projectId: string, @Param('workOrderId') workOrderId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(request.headers);
    return this.service.judgeWorkOrder({
      projectId, workOrderId, actor: toSharedActor(request),
      body: JudgeResponsibilityBodySchema.parse(body),
      idempotencyKey, requestId: resolveRequestId(request),
    });
  }
}
