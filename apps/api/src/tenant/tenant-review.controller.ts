import { Body, Controller, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import { InternalAuthGuard, type AuthenticatedRequest } from '../auth/internal-auth.guard';
import { ProjectScopeSource, RequirePermission } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import { TenantReviewAuthorizer } from './tenant-review.authorizer';
import { tenantFinalReviewSchema, tenantInitialReviewSchema } from './tenant-review.schemas';
import { TenantReviewService } from './tenant-review.service';

/**
 * RQ-005 §6.1 两级审核接口：
 * - 初审按 P-01 既有矩阵 tenant:initial_review（LEASING 允许）走 @RequirePermission 守卫；
 * - 终审矩阵当前四内部角色均为 PENDING（TBD-RQ005-01），因此不挂 @RequirePermission（守卫会先于授权端口
 *   注入直接 403），改由可注入的 TenantReviewAuthorizer 在入口 fail-closed 判定；集成测试通过
 *   overrideProvider(TenantReviewAuthorizer) 覆盖终审成功与并发路径，生产代码不留 grant-all 开关。
 * 两条路由都声明 TENANT 级项目范围来源：跨项目与不存在资源同构 403。
 */
@Controller('api/v1')
@UseGuards(InternalAuthGuard)
export class TenantReviewController {
  constructor(
    private readonly service: TenantReviewService,
    private readonly authorizer: TenantReviewAuthorizer,
  ) {}

  @Post('tenants/:tenantId/reviews/initial')
  @HttpCode(200)
  @RequirePermission('tenant:initial_review')
  @ProjectScopeSource({ kind: 'TENANT', from: 'params', key: 'tenantId' })
  async reviewInitial(@Req() req: AuthenticatedRequest, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.service.reviewInitial(tenantId, tenantInitialReviewSchema.parse(body), idempotencyKey, req.actor, req.id);
  }

  @Post('tenants/:tenantId/reviews/final')
  @HttpCode(200)
  @ProjectScopeSource({ kind: 'TENANT', from: 'params', key: 'tenantId' })
  async reviewFinal(@Req() req: AuthenticatedRequest, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    this.authorizer.assertAllowed('tenant:final_review', req.actor);
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.service.reviewFinal(tenantId, tenantFinalReviewSchema.parse(body), idempotencyKey, req.actor, req.id);
  }
}
