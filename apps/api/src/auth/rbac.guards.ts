import { type CanActivate, type ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FastifyRequest } from 'fastify';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import type { InternalActorContext } from './auth.constants';
import { evaluatePermission } from './permission-matrix';

export const REQUIRE_PERMISSION_KEY = 'sgx:auth:requirePermission';
export const PROJECT_SCOPE_SOURCE_KEY = 'sgx:auth:projectScopeSource';

export type ProjectScopeResourceKind = 'PROJECT' | 'BUILDING' | 'ROOM';
export type ProjectScopeRequestSource = 'params' | 'query' | 'body';
export interface ProjectScopeSourceDescriptor {
  kind: ProjectScopeResourceKind;
  from: ProjectScopeRequestSource;
  key: string;
}

/** 路由声明所需操作码（P-01 §6.4）；未声明时 RbacPermissionGuard 透传，路由覆盖性由 #161 守护。 */
export const RequirePermission = (...operationCodes: string[]) => SetMetadata(REQUIRE_PERMISSION_KEY, operationCodes);

/** 声明三级档案资源来源，Guard 在服务端反查真实 projectId 后再比对 ProjectDataScope（P-01 §3.2）。 */
export const ProjectScopeSource = (...sources: ProjectScopeSourceDescriptor[]) => SetMetadata(PROJECT_SCOPE_SOURCE_KEY, sources);

type GuardedRequest = FastifyRequest & { actor?: InternalActorContext };
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class RbacPermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<string[]>(REQUIRE_PERMISSION_KEY, [context.getHandler(), context.getClass()]);
    if (!required || required.length === 0) return true;
    const actor = context.switchToHttp().getRequest<GuardedRequest>().actor;
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未提供有效认证凭据');
    const deniedOperation = required.find((operationCode) => evaluatePermission(operationCode, actor.roles) !== 'ALLOW');
    if (deniedOperation) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权执行该操作');
    return true;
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
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未提供有效认证凭据');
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
    const room = await this.prisma.room.findUnique({ where: { id: resourceId }, select: { projectId: true, building: { select: { projectId: true } } } });
    // 服务端沿 ROOM -> BUILDING -> PROJECT 反查，不轻信客户端传入的 projectId；归属不一致一律按无权处理。
    if (!room || room.building.projectId !== room.projectId) throw this.forbidden();
    return room.building.projectId;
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
