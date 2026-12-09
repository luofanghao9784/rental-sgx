import 'reflect-metadata';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { InternalRoleCode } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { AUDIT_REQUIRE_PERMISSION_KEY, AuditAccessGuard, AuditRequirePermission } from '../../src/audit/audit-access.guard';
import type { ProjectDataScope } from '../../src/auth/auth.constants';
import {
  AUDIT_RUNTIME_PERMISSION_MATRIX,
  EVALUATED_PERMISSION_MATRIX,
  FAIL_CLOSED_MULTI_ROLE_STRATEGY,
  MATRIX_ROLES,
  PERMISSION_MATRIX,
  RUNTIME_PERMISSION_MATRIX,
  TBD_AUDIT_PERMISSION_MATRIX,
  TBD_PERMISSION_MATRIX,
  evaluatePermission,
} from '../../src/auth/permission-matrix';
import { DomainHttpException } from '../../src/common/http-envelope';
import type { UnifiedActorContext } from '../../src/external-auth/external-auth.constants';

const AUDIT_OPERATION_CODES = ['audit:read', 'audit:read_global', 'audit:export', 'audit:verify'] as const;
const ALL_PROJECTS_SCOPE: ProjectDataScope = { mode: 'ALL_PROJECTS', projectIds: [] };

function actor(overrides: Partial<UnifiedActorContext> = {}): UnifiedActorContext {
  return {
    actorType: 'INTERNAL_STAFF', actorId: '测试-勿用-员工', staffId: '测试-勿用-员工', sessionId: '测试-勿用-会话',
    roles: ['LEASING'], projectScope: ALL_PROJECTS_SCOPE, permissions: [], ...overrides,
  };
}

function contextOf(request: { actor?: UnifiedActorContext }): ExecutionContext {
  return {
    getHandler: () => () => undefined,
    getClass: () => class TestAuditController {},
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function guardFor(codes?: readonly string[]): AuditAccessGuard {
  const reflector = { getAllAndOverride: vi.fn(() => codes) } as unknown as Reflector;
  return new AuditAccessGuard(reflector);
}

function expectDomainError(action: () => unknown, status: number, errorCode: string): DomainHttpException {
  try {
    action();
    expect.unreachable(`Expected DomainHttpException(${status}, ${errorCode})`);
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    const err = error as DomainHttpException;
    expect(err.getStatus()).toBe(status);
    expect(err.errorCode).toBe(errorCode);
    return err;
  }
}

describe('P-03 审计日志访问守卫（TBD-AUDIT-03 前 fail-closed）', () => {
  it('未声明所需审计权限时直接放行，供审计路由按需组合多权限校验', () => {
    const guard = guardFor(undefined);
    expect(guard.canActivate(contextOf({ actor: actor() }))).toBe(true);
    expect(guardFor([]).canActivate(contextOf({ actor: actor() }))).toBe(true);
    expect(guardFor(undefined).canActivate(contextOf({}))).toBe(true);
  });

  it('缺少已认证主体时返回 401 AUTH_UNAUTHORIZED', () => {
    expectDomainError(() => guardFor(['audit:read']).canActivate(contextOf({})), 401, 'AUTH_UNAUTHORIZED');
  });

  it('委托方只读主体一律 403 AUTH_FORBIDDEN，不参与审计日志读取或导出', () => {
    const entrust = actor({ actorType: 'EXTERNAL_SUBJECT', actorId: '测试-勿用-委托方', externalSubjectType: 'CLIENT_READONLY' });
    expectDomainError(() => guardFor(['audit:read']).canActivate(contextOf({ actor: entrust })), 403, 'AUTH_FORBIDDEN');
  });

  it('TBD-AUDIT-03 未拍板前所有角色对审计操作码均为 PENDING，一律 403 fail-closed', () => {
    for (const role of MATRIX_ROLES) {
      for (const code of AUDIT_OPERATION_CODES) {
        expect(evaluatePermission(code, [role as InternalRoleCode], FAIL_CLOSED_MULTI_ROLE_STRATEGY, AUDIT_RUNTIME_PERMISSION_MATRIX)).toBe('PENDING');
        expectDomainError(() => guardFor([code]).canActivate(contextOf({ actor: actor({ roles: [role] }) })), 403, 'AUTH_FORBIDDEN');
      }
    }
  });

  it('四个审计操作码登记在独立待签字扩展层，已签字矩阵与既有 TBD 扩展层长度断言保持不变', () => {
    expect(PERMISSION_MATRIX).toHaveLength(22);
    expect(TBD_PERMISSION_MATRIX.map((entry) => entry.operationCode)).toEqual(['project:create']);
    expect(EVALUATED_PERMISSION_MATRIX).toHaveLength(23);
    expect(RUNTIME_PERMISSION_MATRIX).toHaveLength(28);
    expect(TBD_AUDIT_PERMISSION_MATRIX.map((entry) => entry.operationCode).sort()).toEqual([...AUDIT_OPERATION_CODES].sort());
    expect(AUDIT_RUNTIME_PERMISSION_MATRIX).toHaveLength(32);
    for (const entry of TBD_AUDIT_PERMISSION_MATRIX) expect(Object.values(entry.decisions)).toEqual(['PENDING', 'PENDING', 'PENDING', 'PENDING']);
    expect(TBD_AUDIT_PERMISSION_MATRIX.find((entry) => entry.operationCode === 'audit:read_global')?.requiresProjectScope).toBe(false);
    expect(TBD_AUDIT_PERMISSION_MATRIX.find((entry) => entry.operationCode === 'audit:verify')?.requiresProjectScope).toBe(false);
    expect(TBD_AUDIT_PERMISSION_MATRIX.filter((entry) => entry.operationCode !== 'audit:read_global' && entry.operationCode !== 'audit:verify').every((entry) => entry.requiresProjectScope)).toBe(true);
    expect(RUNTIME_PERMISSION_MATRIX.some((entry) => entry.operationCode.startsWith('audit:'))).toBe(false);
    const runtimeAuditCodes = AUDIT_RUNTIME_PERMISSION_MATRIX.filter((entry) => AUDIT_OPERATION_CODES.includes(entry.operationCode as (typeof AUDIT_OPERATION_CODES)[number])).map((entry) => entry.operationCode);
    expect(runtimeAuditCodes.sort()).toEqual([...AUDIT_OPERATION_CODES].sort());
  });

  it('@AuditRequirePermission 将操作码写入路由元数据，多个操作码按声明顺序记录', () => {
    class TestAuditController {
      @AuditRequirePermission('audit:read', 'audit:verify')
      read(): void {}
    }
    const handler = TestAuditController.prototype.read;
    expect(Reflect.getMetadata(AUDIT_REQUIRE_PERMISSION_KEY, handler)).toEqual(['audit:read', 'audit:verify']);
  });
});
