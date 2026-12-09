import { describe, expect, it, vi } from 'vitest';
import { IS_PUBLIC_KEY } from '../../src/auth/auth.constants';
import { ProjectScopeGuard, PROJECT_SCOPE_SOURCE_KEY, RbacPermissionGuard, REQUIRE_PERMISSION_KEY, SHARED_AUTH_ROUTE_KEY } from '../../src/auth/rbac.guards';
import { DomainHttpException } from '../../src/common/http-envelope';
import type { UnifiedActorContext } from '../../src/external-auth/external-auth.constants';
import { SharedStaffAndEntrustAuthGuard } from '../../src/external-auth/external-auth.guards';
import { TenantDetailService } from '../../src/tenant/tenant-detail.service';
import { TenantReadAuthorizer } from '../../src/tenant/tenant-read.authorizer';
import { TenantReadController } from '../../src/tenant/tenant-read.controller';
import { TenantReadService } from '../../src/tenant/tenant-read.service';

const ACTOR: UnifiedActorContext = {
  actorType: 'INTERNAL_STAFF',
  actorId: '测试-勿用-staff-1',
  staffId: '测试-勿用-staff-1',
  sessionId: 'session-1',
  roles: ['LEASING'],
  projectScope: { mode: 'ALL_PROJECTS', projectIds: [] },
  permissions: [],
};

const setup = () => {
  const listService = { listProjectTenants: vi.fn().mockResolvedValue({ items: [], total: 0 }) };
  const detailService = { getTenantDetail: vi.fn().mockResolvedValue({ id: '测试-勿用-tenant-1' }) };
  const authorizer = { assertCanRead: vi.fn() };
  const controller = new TenantReadController(
    listService as unknown as TenantReadService,
    detailService as unknown as TenantDetailService,
    authorizer as unknown as TenantReadAuthorizer,
  );
  return { controller, listService, detailService, authorizer };
};

const errorOf = async (action: () => Promise<unknown>): Promise<{ errorCode?: string } | undefined> => {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return error as { errorCode?: string };
  }
  return undefined;
};

describe('TenantReadController 共享读路由（RQ-005 §3.2 拍板点②）', () => {
  it('类级采用 @Public + @SharedAuthRoute + 路由级共享守卫链，且不再挂 @RequirePermission', () => {
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, TenantReadController)).toBe(true);
    expect(Reflect.getMetadata(SHARED_AUTH_ROUTE_KEY, TenantReadController)).toBe(true);
    expect(Reflect.getMetadata('__guards__', TenantReadController)).toEqual([
      SharedStaffAndEntrustAuthGuard,
      RbacPermissionGuard,
      ProjectScopeGuard,
    ]);
    expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, TenantReadController.prototype.listProjectTenants)).toBeUndefined();
    expect(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, TenantReadController.prototype.getTenantDetail)).toBeUndefined();
  });

  it('两个读路由均声明项目范围来源（PROJECT / TENANT）', () => {
    expect(Reflect.getMetadata(PROJECT_SCOPE_SOURCE_KEY, TenantReadController.prototype.listProjectTenants)).toEqual([
      { kind: 'PROJECT', from: 'params', key: 'projectId' },
    ]);
    expect(Reflect.getMetadata(PROJECT_SCOPE_SOURCE_KEY, TenantReadController.prototype.getTenantDetail)).toEqual([
      { kind: 'TENANT', from: 'params', key: 'tenantId' },
    ]);
  });

  it('列表路由先授权再解析 query 并取数', async () => {
    const { controller, listService, authorizer } = setup();
    await controller.listProjectTenants('project-1', { stage: 'APPROVED', page: '2' }, { actor: ACTOR } as never);
    expect(authorizer.assertCanRead).toHaveBeenCalledTimes(1);
    expect(authorizer.assertCanRead).toHaveBeenCalledWith(ACTOR);
    expect(listService.listProjectTenants).toHaveBeenCalledWith('project-1', { stage: 'APPROVED', page: 2, pageSize: 20 });
  });

  it('授权失败时列表路由零取数（403 不泄露存在性）', async () => {
    const { controller, listService, authorizer } = setup();
    authorizer.assertCanRead.mockImplementationOnce(() => {
      throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权查看租客档案');
    });
    const error = await errorOf(() => controller.listProjectTenants('project-1', {}, { actor: ACTOR } as never));
    expect(error?.errorCode).toBe('AUTH_FORBIDDEN');
    expect(listService.listProjectTenants).not.toHaveBeenCalled();
  });

  it('缺少 actor 时列表路由 401 且零取数', async () => {
    const { controller, listService } = setup();
    const error = await errorOf(() => controller.listProjectTenants('project-1', {}, {} as never));
    expect(error?.errorCode).toBe('AUTH_UNAUTHORIZED');
    expect(listService.listProjectTenants).not.toHaveBeenCalled();
  });

  it('详情路由先授权再取详情', async () => {
    const { controller, detailService, authorizer } = setup();
    await controller.getTenantDetail('tenant-1', { actor: ACTOR } as never);
    expect(authorizer.assertCanRead).toHaveBeenCalledWith(ACTOR);
    expect(detailService.getTenantDetail).toHaveBeenCalledWith('tenant-1');
  });

  it('详情路由未经认证 401 且零取数', async () => {
    const { controller, detailService } = setup();
    const error = await errorOf(() => controller.getTenantDetail('tenant-1', {} as never));
    expect(error?.errorCode).toBe('AUTH_UNAUTHORIZED');
    expect(detailService.getTenantDetail).not.toHaveBeenCalled();
  });
});
