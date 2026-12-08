import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import {
  PROJECT_SCOPE_SOURCE_KEY,
  ProjectScopeGuard,
  REQUIRE_PERMISSION_KEY,
  RbacPermissionGuard,
  SHARED_AUTH_ROUTE_KEY,
  SharedAuthRoute,
} from '../../src/auth/rbac.guards';
import { DomainHttpException } from '../../src/common/http-envelope';
import type { PrismaService } from '../../src/common/prisma.service';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_PROJECT_ID = '22222222-2222-4222-8222-222222222222';

type Metadata = Record<string, unknown>;

/** 直接按元数据键返回，避免构造真实 Reflector 的 handler/class 元数据。 */
class StubReflector {
  constructor(private readonly metadata: Metadata) {}
  getAllAndOverride<T>(key: string): T | undefined {
    return this.metadata[key] as T | undefined;
  }
}

class DummyController {
  @SharedAuthRoute()
  marked(): void {}

  unmarked(): void {}
}

const prismaStub = {
  project: {
    findUnique: async ({ where }: { where: { id: string } }) => (where.id === PROJECT_ID ? { id: PROJECT_ID } : null),
  },
  building: { findUnique: async () => null },
  room: { findUnique: async () => null },
} as unknown as PrismaService;

function makeActor(roles: string[], projectIds: string[] = [PROJECT_ID]): InternalActorContext {
  return {
    actorType: 'INTERNAL_STAFF',
    staffId: 'staff-1',
    sessionId: 'session-1',
    roles: roles as InternalActorContext['roles'],
    projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds },
    permissions: [],
  };
}

function context(actor?: InternalActorContext): ExecutionContext {
  return {
    getHandler: () => DummyController.prototype.marked,
    getClass: () => DummyController,
    switchToHttp: () => ({ getRequest: () => ({ actor, params: { projectId: PROJECT_ID }, query: {}, body: {} }) }),
  } as unknown as ExecutionContext;
}

function guardsFor(metadata: Metadata): { rbac: RbacPermissionGuard; scope: ProjectScopeGuard } {
  const reflector = new StubReflector(metadata);
  return {
    rbac: new RbacPermissionGuard(reflector as unknown as Reflector),
    scope: new ProjectScopeGuard(reflector as unknown as Reflector, prismaStub),
  };
}

const SHARED_MARKED = {
  [SHARED_AUTH_ROUTE_KEY]: true,
  [REQUIRE_PERMISSION_KEY]: ['room:read'],
  [PROJECT_SCOPE_SOURCE_KEY]: [{ kind: 'PROJECT', from: 'params', key: 'projectId' }],
};

function expectDomainError(run: () => unknown, code: string): void {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    expect((error as DomainHttpException).errorCode).toBe(code);
    return;
  }
  throw new Error('预期抛出 DomainHttpException，但未抛出');
}

describe('双主体共享路由标记与全局 Guard 透传', () => {
  it('@SharedAuthRoute 仅在显式标记的方法上写入元数据', () => {
    expect(Reflect.getMetadata(SHARED_AUTH_ROUTE_KEY, DummyController.prototype.marked)).toBe(true);
    expect(Reflect.getMetadata(SHARED_AUTH_ROUTE_KEY, DummyController.prototype.unmarked)).toBeUndefined();
  });

  it('标记路由在 actor 尚未注入时两个全局 Guard 均透传，交由路由级认证链处理', async () => {
    const { rbac, scope } = guardsFor(SHARED_MARKED);
    expect(rbac.canActivate(context())).toBe(true);
    await expect(scope.canActivate(context())).resolves.toBe(true);
  });

  it('标记路由认证后复跑判定：ALLOW 放行，DENY 明确 403 AUTH_FORBIDDEN', () => {
    const allowed = guardsFor(SHARED_MARKED).rbac;
    expect(allowed.canActivate(context(makeActor(['LEASING'])))).toBe(true);
    const denied = guardsFor({ ...SHARED_MARKED, [REQUIRE_PERMISSION_KEY]: ['room:write'] }).rbac;
    expectDomainError(() => denied.canActivate(context(makeActor(['FINANCE']))), 'AUTH_FORBIDDEN');
  });

  it('未标记路由缺少 actor 时仍 fail-closed 401，行为零变化', async () => {
    const unmarked = {
      [REQUIRE_PERMISSION_KEY]: ['room:read'],
      [PROJECT_SCOPE_SOURCE_KEY]: [{ kind: 'PROJECT', from: 'params', key: 'projectId' }],
    };
    const { rbac, scope } = guardsFor(unmarked);
    expectDomainError(() => rbac.canActivate(context()), 'AUTH_UNAUTHORIZED');
    await expect(scope.canActivate(context())).rejects.toMatchObject({ errorCode: 'AUTH_UNAUTHORIZED' });
  });

  it('标记路由的项目范围判定不放宽：actor 数据范围不含目标项目时 403', async () => {
    const scopeGuard = guardsFor(SHARED_MARKED).scope;
    await expect(scopeGuard.canActivate(context(makeActor(['LEASING'], [OTHER_PROJECT_ID])))).rejects.toMatchObject({
      errorCode: 'AUTH_FORBIDDEN',
    });
  });
});
