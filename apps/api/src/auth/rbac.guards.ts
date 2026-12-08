import { type CanActivate, type ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import type { InternalActorContext } from './auth.constants';
import { evaluatePermission } from './permission-matrix';

export const REQUIRE_PERMISSION_KEY = 'sgx:auth:requirePermission';
export const REQUIRE_ANY_PERMISSION_KEY = 'sgx:auth:requireAnyPermission';
export const PROJECT_SCOPE_SOURCE_KEY = 'sgx:auth:projectScopeSource';
export const SHARED_AUTH_ROUTE_KEY = 'sgx:auth:sharedAuthRoute';

export type ProjectScopeResourceKind = 'PROJECT' | 'BUILDING' | 'ROOM' | 'TENANT' | 'COHABITANT';
export type ProjectScopeRequestSource = 'params' | 'query' | 'body';
export interface ProjectScopeSourceDescriptor {
  kind: ProjectScopeResourceKind;
  from: ProjectScopeRequestSource;
  key: string;
}

/** 路由声明所需操作码（P-01 §6.4）；未声明时 RbacPermissionGuard 透传，路由覆盖性由 #161 守护。 */
export const RequirePermission = (...operationCodes: string[]) => SetMetadata(REQUIRE_PERMISSION_KEY, operationCodes);

/** 路由声明「至少持有其一」的操作码（P-02 §6.3 下载链：file:download 或 document:view_original）。 */
export const RequireAnyPermission = (...operationCodes: string[]) => SetMetadata(REQUIRE_ANY_PERMISSION_KEY, operationCodes);

/** 声明三级档案资源来源，Guard 在服务端反查真实 projectId 后再比对 ProjectDataScope（P-01 §3.2）。 */
export const ProjectScopeSource = (...sources: ProjectScopeSourceDescriptor[]) => SetMetadata(PROJECT_SCOPE_SOURCE_KEY, sources);

/**
 * 双主体共享路由标记（P-02 §6.2）：文件域路由由路由级 SharedStaffAndEntrustAuthGuard 先完成认证，
 * 全局 RbacPermissionGuard / ProjectScopeGuard 仅在「显式标记 + actor 尚未注入」时透传，
 * 由路由级 Guard 链在认证后复跑同一套判定与 403 语义；未标记路由行为不变（仍 fail-closed）。
 */
export const SharedAuthRoute = () => SetMetadata(SHARED_AUTH_ROUTE_KEY, true);

type GuardedRequest = FastifyRequest & { actor?: InternalActorContext };
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class RbacPermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const actor = context.switchToHttp().getRequest<GuardedRequest>().actor;
    const requiredAny = this.reflector.getAllAndOverride<string[]>(REQUIRE_ANY_PERMISSION_KEY, [context.getHandler(), context.getClass()]);
    if (requiredAny && requiredAny.length > 0) {
      if (!actor) {
        if (this.isSharedAuthRoute(context)) return true;
        throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未提供有效认证凭据');
      }
      const anyAllowed = requiredAny.some((operationCode) => evaluatePermission(operationCode, actor.roles) === 'ALLOW');
      if (!anyAllowed) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权执行该操作');
      return true;
    }
    const required = this.reflector.getAllAndOverride<string[]>(REQUIRE_PERMISSION_KEY, [context.getHandler(), context.getClass()]);
    if (!required || required.length === 0) return true;
    if (!actor) {
      if (this.isSharedAuthRoute(context)) return true;
      throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未提供有效认证凭据');
    }
    const deniedOperation = required.find((operationCode) => evaluatePermission(operationCode, actor.roles) !== 'ALLOW');
    if (deniedOperation) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权执行该操作');
    return true;
  }

  private isSharedAuthRoute(context: ExecutionContext): boolean {
    return this.reflector.getAllAndOverride<boolean>(SHARED_AUTH_ROUTE_KEY, [context.getHandler(), context.getClass()]) === true;
  }
}

@Injectable()
export class ProjectScopeGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const sources = this.reflector.getAllAndOverride<ProjectScopeSourceDescriptor[]>(PROJECT_SCOPE_SOURCE_KEY, [context.getHandler(), context.getClass()]);
    if (!sources || sources.length === 0) return true;
    const req = context.switchToHttp().getRequest<GuardedRequest>();
    const actor = req.actor;
    if (!actor) {
      if (this.isSharedAuthRoute(context)) return true;
      throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未提供有效认证凭据');
    }
    let resolvedProjectId: string | null = null;
    for (const source of sources) {
      const projectId = await this.resolveProjectId(source, req);
      if (resolvedProjectId !== null && resolvedProjectId !== projectId) throw this.forbidden();
      resolvedProjectId = projectId;
    }
    if (resolvedProjectId === null) throw this.forbidden();
    if (actor.projectScope.mode === 'ALL_PROJECTS') return true;
    if (actor.projectScope.projectIds.includes(resolvedProjectId)) return true;
    throw this.forbidden();
  }

  private async resolveProjectId(source: ProjectScopeSourceDescriptor, req: GuardedRequest): Promise<string> {
    const resourceId = readRequestValue(req, source);
    if (typeof resourceId !== 'string' || !UUID_PATTERN.test(resourceId)) throw this.forbidden();
    if (source.kind === 'PROJECT') {
      const project = await this.prisma.project.findUnique({ where: { id: resourceId }, select: { id: true } });
      if (!project) throw this.forbidden();
      return project.id;
    }
    if (source.kind === 'BUILDING') {
      const building = await this.prisma.building.findUnique({ where: { id: resourceId }, select: { projectId: true } });
      if (!building) throw this.forbidden();
      return building.projectId;
    }
    if (source.kind === 'TENANT') {
      // RQ-005：租客路由只带 tenantId，服务端反查真实 projectId 后再比对数据范围；跨项目与不存在资源同构 403。
      const tenant = await this.prisma.tenant.findUnique({ where: { id: resourceId }, select: { projectId: true } });
      if (!tenant) throw this.forbidden();
      return tenant.projectId;
    }
    if (source.kind === 'COHABITANT') {
      // RQ-005：同住人同时校验自身项目列与所属租客项目列一致，防止脏数据绕过项目范围。
      const cohabitant = await this.prisma.cohabitant.findUnique({ where: { id: resourceId }, select: { projectId: true, tenant: { select: { projectId: true } } } });
      if (!cohabitant || cohabitant.tenant.projectId !== cohabitant.projectId) throw this.forbidden();
      return cohabitant.projectId;
    }
    const room = await this.prisma.room.findUnique({ where: { id: resourceId }, select: { projectId: true, building: { select: { projectId: true } } } });
    // 服务端沿 ROOM -> BUILDING -> PROJECT 反查，不轻信客户端传入的 projectId；归属不一致一律按无权处理。
    if (!room || room.building.projectId !== room.projectId) throw this.forbidden();
    return room.building.projectId;
  }

  private isSharedAuthRoute(context: ExecutionContext): boolean {
    return this.reflector.getAllAndOverride<boolean>(SHARED_AUTH_ROUTE_KEY, [context.getHandler(), context.getClass()]) === true;
  }

  /** 所有拒绝统一 403 AUTH_FORBIDDEN，EXISTING 与 MISSING 资源响应同构，避免存在性泄露。 */
  private forbidden(): DomainHttpException {
    return new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该项目资源');
  }
}

function readRequestValue(req: GuardedRequest, source: ProjectScopeSourceDescriptor): unknown {
  const container = source.from === 'params'
    ? (req.params as Record<string, unknown> | undefined)
    : source.from === 'query'
      ? (req.query as Record<string, unknown> | undefined)
      : (req.body as Record<string, unknown> | undefined);
  return container?.[source.key];
}
