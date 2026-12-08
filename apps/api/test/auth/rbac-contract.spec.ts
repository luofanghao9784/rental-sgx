import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { UpdateStaffProjectScopesBodySchema, UpdateStaffRolesBodySchema } from '../../src/auth/auth.controller';

const StaffAccessSummaryResponseSchema = z.object({
  staffId: z.string().uuid(),
  displayName: z.string().min(1),
  accountStatus: z.enum(['ACTIVE', 'DISABLED', 'RESIGNED']),
  roles: z.array(z.enum(['LEASING', 'FINANCE', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER'])),
  projectScope: z.object({ mode: z.enum(['ALL_PROJECTS', 'ASSIGNED_PROJECTS']), projectIds: z.array(z.string().uuid()) }),
  version: z.number().int().nonnegative(),
});
const PROJECT_ID = '00000000-0000-4000-8000-000000000001';

describe('员工角色与项目范围分配接口契约', () => {
  it('角色分配请求只接受四种内部角色与整型版本号', () => {
    expect(UpdateStaffRolesBodySchema.parse({ roleCodes: ['LEASING', 'REGIONAL_MANAGER'], expectedVersion: 3 })).toEqual({ roleCodes: ['LEASING', 'REGIONAL_MANAGER'], expectedVersion: 3 });
    expect(() => UpdateStaffRolesBodySchema.parse({ roleCodes: ['CLIENT_READONLY'], expectedVersion: 0 })).toThrow();
    expect(() => UpdateStaffRolesBodySchema.parse({ roleCodes: ['LEASING'], expectedVersion: -1 })).toThrow();
    expect(() => UpdateStaffRolesBodySchema.parse({ roleCodes: ['LEASING'], expectedVersion: 1.5 })).toThrow();
  });

  it('项目范围分配请求限制数据范围模式与项目 ID 格式', () => {
    const valid = { mode: 'ASSIGNED_PROJECTS', projectIds: [PROJECT_ID], expectedVersion: 0 };
    expect(UpdateStaffProjectScopesBodySchema.parse(valid)).toEqual(valid);
    expect(UpdateStaffProjectScopesBodySchema.parse({ mode: 'ALL_PROJECTS', projectIds: [], expectedVersion: 0 }).mode).toBe('ALL_PROJECTS');
    expect(() => UpdateStaffProjectScopesBodySchema.parse({ mode: 'SOME_PROJECTS', projectIds: [], expectedVersion: 0 })).toThrow();
    expect(() => UpdateStaffProjectScopesBodySchema.parse({ mode: 'ASSIGNED_PROJECTS', projectIds: ['not-a-uuid'], expectedVersion: 0 })).toThrow();
  });

  it('分配响应契约包含脱敏摘要、角色、项目范围与最新版本号', () => {
    const sample = { staffId: '00000000-0000-4000-8000-000000000002', displayName: '张*', accountStatus: 'ACTIVE', roles: ['LEASING'], projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [PROJECT_ID] }, version: 1 };
    expect(StaffAccessSummaryResponseSchema.parse(sample)).toEqual(sample);
    expect(() => StaffAccessSummaryResponseSchema.parse({ ...sample, version: -1 })).toThrow();
    expect(() => StaffAccessSummaryResponseSchema.parse({ ...sample, projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: ['bad'] } })).toThrow();
  });
});
