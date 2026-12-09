import { Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Public } from '../auth/auth.constants';
import { ProjectScopeGuard, ProjectScopeSource, RbacPermissionGuard, SharedAuthRoute } from '../auth/rbac.guards';
import { DomainHttpException } from '../common/http-envelope';
import type { UnifiedActorContext } from '../external-auth/external-auth.constants';
import { SharedStaffAndEntrustAuthGuard } from '../external-auth/external-auth.guards';
import { TenantDetailService } from './tenant-detail.service';
import { TenantReadAuthorizer } from './tenant-read.authorizer';
import { TenantReadService } from './tenant-read.service';
import { tenantListQuerySchema, type TenantListQuery } from './tenant.schemas';

type SharedRequest = FastifyRequest & { actor?: UnifiedActorContext };

/**
 * 租客只读共享路由（RQ-005 §3.2/§3.3，拍板点②）：
 * 复用 #22 已合入的 @Public + @SharedAuthRoute + SharedStaffAndEntrustAuthGuard 机制，
 * 内部员工与委托方只读主体都可进入；RbacPermissionGuard 保持全局 fail-closed，本路由不再挂
 * @RequirePermission，改由可注入 TenantReadAuthorizer 在取数前按矩阵判定（内部 P-01 矩阵 /
 * 委托方独立扩展层），跨项目与不存在资源由 ProjectScopeGuard 统一 403。写接口仍走
 * InternalAuthGuard，外部令牌在认证层 401，不经本控制器。
 */
@Controller('api/v1')
@Public()
@SharedAuthRoute()
@UseGuards(SharedStaffAndEntrustAuthGuard, RbacPermissionGuard, ProjectScopeGuard)
export class TenantReadController {
  constructor(
    private readonly service: TenantReadService,
    private readonly detailService: TenantDetailService,
    private readonly authorizer: TenantReadAuthorizer,
  ) {}

  @Get('projects/:projectId/tenants')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  listProjectTenants(@Param('projectId') projectId: string, @Query() query: Record<string, unknown>, @Req() request: SharedRequest) {
    this.authorizer.assertCanRead(requireActor(request));
    return this.service.listProjectTenants(projectId, tenantListQuerySchema.parse(query) as TenantListQuery);
  }

  @Get('tenants/:tenantId')
  @ProjectScopeSource({ kind: 'TENANT', from: 'params', key: 'tenantId' })
  getTenantDetail(@Param('tenantId') tenantId: string, @Req() request: SharedRequest) {
    this.authorizer.assertCanRead(requireActor(request));
    return this.detailService.getTenantDetail(tenantId);
  }
}

function requireActor(request: SharedRequest): UnifiedActorContext {
  const actor = request.actor;
  if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未提供有效认证凭据');
  return actor;
}
