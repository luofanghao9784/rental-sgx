import { Injectable } from '@nestjs/common';
import type { InternalRoleCode } from '@prisma/client';
import type { InternalActorContext } from '../auth/auth.constants';
import { evaluatePermission } from '../auth/permission-matrix';
import { evaluateClientReadonlyViewPermission } from '../auth/tbd-client-readonly-view-matrix';
import { DomainHttpException } from '../common/http-envelope';
import type { UnifiedActorContext } from '../external-auth/external-auth.constants';

export type TenantReadActor = InternalActorContext | UnifiedActorContext;

/**
 * 租客只读授权（RQ-005 §3.2 拍板点②）：
 * - 内部员工沿用 P-01 矩阵 tenant:read（LEASING 允许，其余未签字 PENDING fail-closed 403）；
 * - 委托方只读主体走独立 TBD_CLIENT_READONLY_VIEW_MATRIX 扩展层（tenant:read 允许），
 *   且租客外部主体（TENANT）不得复用共享读通道（403），全部拒绝统一 403 防存在性泄露。
 * 生产代码不提供 grant-all 开关；集成测试对内部矩阵走真实令牌，对委托方走真实外部令牌。
 */
@Injectable()
export class TenantReadAuthorizer {
  assertCanRead(actor: TenantReadActor | undefined): void {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未提供有效认证凭据');
    if (actor.actorType === 'EXTERNAL_SUBJECT') {
      if (actor.externalSubjectType !== 'CLIENT_READONLY' || evaluateClientReadonlyViewPermission('tenant:read') !== 'ALLOW') {
        throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权查看租客档案');
      }
      return;
    }
    if (evaluatePermission('tenant:read', actor.roles as InternalRoleCode[]) !== 'ALLOW') {
      throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权查看租客档案');
    }
  }
}
