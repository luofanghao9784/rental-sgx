import { describe, expect, it } from 'vitest';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import type { UnifiedActorContext } from '../../src/external-auth/external-auth.constants';
import { TenantReadAuthorizer } from '../../src/tenant/tenant-read.authorizer';

const authorizer = new TenantReadAuthorizer();

const internal = (roles: InternalActorContext['roles']): InternalActorContext => ({
  actorType: 'INTERNAL_STAFF',
  staffId: '测试-勿用-staff-1',
  sessionId: 'session-1',
  roles,
  projectScope: { mode: 'ALL_PROJECTS', projectIds: [] },
  permissions: [],
});

const external = (externalSubjectType: 'CLIENT_READONLY' | 'TENANT'): UnifiedActorContext => ({
  actorType: 'EXTERNAL_SUBJECT',
  actorId: '测试-勿用-subject-1',
  sessionId: 'session-2',
  roles: [],
  projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: ['project-1'] },
  permissions: [],
  externalSubjectType,
});

const errorCodeOf = (action: () => void): string | undefined => {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return (error as { errorCode?: string }).errorCode;
  }
  return undefined;
};

describe('TenantReadAuthorizer（RQ-005 §3.2 拍板点②）', () => {
  it('内部员工 LEASING 走 P-01 矩阵 tenant:read 放行', () => {
    expect(errorCodeOf(() => authorizer.assertCanRead(internal(['LEASING'])))).toBeUndefined();
  });

  it('内部 FINANCE/BUSINESS_MANAGER/REGIONAL_MANAGER 待确认一律 403', () => {
    expect(errorCodeOf(() => authorizer.assertCanRead(internal(['FINANCE'])))).toBe('AUTH_FORBIDDEN');
    expect(errorCodeOf(() => authorizer.assertCanRead(internal(['BUSINESS_MANAGER'])))).toBe('AUTH_FORBIDDEN');
    expect(errorCodeOf(() => authorizer.assertCanRead(internal(['REGIONAL_MANAGER'])))).toBe('AUTH_FORBIDDEN');
    expect(errorCodeOf(() => authorizer.assertCanRead(internal(['LEASING', 'FINANCE'])))).toBe('AUTH_FORBIDDEN');
  });

  it('无角色的内部主体 fail-closed 403', () => {
    expect(errorCodeOf(() => authorizer.assertCanRead(internal([])))).toBe('AUTH_FORBIDDEN');
  });

  it('委托方只读主体经独立扩展层放行', () => {
    expect(errorCodeOf(() => authorizer.assertCanRead(external('CLIENT_READONLY')))).toBeUndefined();
  });

  it('租客外部主体不得复用共享读通道（403，与不存在资源同构）', () => {
    expect(errorCodeOf(() => authorizer.assertCanRead(external('TENANT')))).toBe('AUTH_FORBIDDEN');
  });

  it('无 actor 一律 401', () => {
    expect(errorCodeOf(() => authorizer.assertCanRead(undefined))).toBe('AUTH_UNAUTHORIZED');
  });
});
