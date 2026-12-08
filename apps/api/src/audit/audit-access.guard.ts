import { type CanActivate, type ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { InternalRoleCode } from '@prisma/client';
import { AUDIT_RUNTIME_PERMISSION_MATRIX, FAIL_CLOSED_MULTI_ROLE_STRATEGY, evaluatePermission } from '../auth/permission-matrix';
import { DomainHttpException } from '../common/http-envelope';
import type { UnifiedActorContext } from '../external-auth/external-auth.constants';
import type { ExternalAuthenticatedRequest } from '../external-auth/external-auth.guards';

export const AUDIT_REQUIRE_PERMISSION_KEY = 'sgx:audit:requirePermission';

/** P-03 §6.3 审计接口操作码；TBD-AUDIT-03 拍板前一律 PENDING，由守卫统一 fail-closed 403。 */
export type AuditPermissionCode = 'audit:read' | 'audit:read_global' | 'audit:export' | 'audit:verify';

/** 路由声明所需审计操作码；未声明时守卫透传（审计路由必须显式声明）。 */
export const AuditRequirePermission = (...operationCodes: AuditPermissionCode[]) => SetMetadata(AUDIT_REQUIRE_PERMISSION_KEY, operationCodes);

/** 审计日志仅对内部员工开放：委托方只读主体一律 403；权限判定复用 evaluatePermission + AUDIT_RUNTIME_PERMISSION_MATRIX（含 audit:* PENDING 行）。 */
@Injectable()
export class AuditAccessGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<AuditPermissionCode[]>(AUDIT_REQUIRE_PERMISSION_KEY, [context.getHandler(), context.getClass()]);
    if (!required || required.length === 0) return true;
    const actor = context.switchToHttp().getRequest<ExternalAuthenticatedRequest>().actor;
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未提供有效认证凭据');
    this.assertInternalStaff(actor);
    const deniedOperation = required.find(
      (operationCode) => evaluatePermission(operationCode, actor.roles as InternalRoleCode[], FAIL_CLOSED_MULTI_ROLE_STRATEGY, AUDIT_RUNTIME_PERMISSION_MATRIX) !== 'ALLOW',
    );
    if (deniedOperation) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问审计日志');
    return true;
  }

  private assertInternalStaff(actor: UnifiedActorContext): void {
    if (actor.actorType !== 'INTERNAL_STAFF') throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '委托方只读主体无权访问审计日志');
  }
}
