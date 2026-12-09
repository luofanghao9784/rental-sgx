import { Injectable } from '@nestjs/common';
import type { InternalActorContext } from '../auth/auth.constants';
import { evaluatePermission } from '../auth/permission-matrix';
import { DomainHttpException } from '../common/http-envelope';

/** 审核动作码：初审 tenant:initial_review、终审 tenant:final_review（RQ-005 §3.2）。 */
export type TenantReviewPermissionCode = 'tenant:initial_review' | 'tenant:final_review';

/**
 * 审核动作授权端口（拍板点①）：
 * - 默认实现直接查权限矩阵，tenant:final_review 当前四内部角色均为 PENDING（TBD-RQ005-01 未拍板），因此 fail-closed 403；
 * - 生产代码不提供 forRoot 开关/环境变量等 grant-all 后门；
 * - 集成测试通过 Test.createTestingModule().overrideProvider(TenantReviewAuthorizer) 注入测试实现，覆盖终审成功/并发路径。
 */
@Injectable()
export class TenantReviewAuthorizer {
  assertAllowed(operationCode: TenantReviewPermissionCode, actor: InternalActorContext | undefined): void {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
    if (evaluatePermission(operationCode, actor.roles) !== 'ALLOW') {
      throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前角色无权执行该审核操作');
    }
  }
}
