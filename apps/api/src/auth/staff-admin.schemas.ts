import { z } from 'zod';

/** P-01 §6.2 `/api/v1/staff/**` 入参契约（单一数据源：控制器、契约测试与 rbac-contract 测试共用）。 */
export const STAFF_ROLE_CODES = ['LEASING', 'FINANCE', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER'] as const;
export const DATA_SCOPE_MODES = ['ALL_PROJECTS', 'ASSIGNED_PROJECTS'] as const;
export const STAFF_ACCOUNT_STATUSES = ['ACTIVE', 'DISABLED', 'RESIGNED'] as const;

const UsernameSchema = z
  .string()
  .min(3)
  .max(32)
  .regex(/^[a-z][a-z0-9_]{2,31}$/, '用户名须以小写字母开头，仅含小写字母、数字与下划线');
const PhoneSchema = z.string().regex(/^1[3-9]\d{9}$/, '手机号须为 11 位大陆手机号');

export const UpdateStaffStatusBodySchema = z.object({
  status: z.enum(STAFF_ACCOUNT_STATUSES),
  reason: z.string().min(1),
  expectedVersion: z.number().int().nonnegative(),
});

export const UpdateStaffRolesBodySchema = z.object({
  roleCodes: z.array(z.enum(STAFF_ROLE_CODES)),
  expectedVersion: z.number().int().nonnegative(),
});

export const UpdateStaffProjectScopesBodySchema = z.object({
  mode: z.enum(DATA_SCOPE_MODES),
  projectIds: z.array(z.string().uuid()),
  expectedVersion: z.number().int().nonnegative(),
});

export const CreateStaffBodySchema = z
  .object({
    username: UsernameSchema,
    name: z.string().min(2).max(20),
    phone: PhoneSchema,
    initialPassword: z.string().min(1).max(256),
    roleCodes: z.array(z.enum(STAFF_ROLE_CODES)).min(1),
    dataScopeMode: z.enum(DATA_SCOPE_MODES).optional(),
    projectIds: z.array(z.string().uuid()).optional(),
  })
  .superRefine((body, ctx) => {
    if (body.dataScopeMode === 'ALL_PROJECTS' && (body.projectIds ?? []).length > 0) {
      ctx.addIssue({ code: 'custom', path: ['projectIds'], message: 'ALL_PROJECTS 模式不得指定项目范围' });
    }
  });

export const ListStaffQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(STAFF_ACCOUNT_STATUSES).optional(),
});

export const ResetStaffPasswordBodySchema = z.object({
  newPassword: z.string().min(1).max(256),
  expectedVersion: z.number().int().nonnegative(),
});

/** 建档/列表/状态变更共用的脱敏员工摘要响应契约（P-01 §6.2）。 */
export const StaffSummaryResponseDataSchema = z.object({
  staffId: z.string().uuid(),
  username: z.string().min(1),
  displayName: z.string().min(1),
  phone: z.string().min(1),
  accountStatus: z.enum(STAFF_ACCOUNT_STATUSES),
  roles: z.array(z.enum(STAFF_ROLE_CODES)),
  projectScope: z.object({ mode: z.enum(DATA_SCOPE_MODES), projectIds: z.array(z.string().uuid()) }),
  version: z.number().int().nonnegative(),
});
export const StaffListResponseDataSchema = z.array(StaffSummaryResponseDataSchema);
export const ResetStaffPasswordResponseDataSchema = z.object({
  staffId: z.string().uuid(),
  version: z.number().int().nonnegative(),
  revokedSessionCount: z.number().int().nonnegative(),
});