import { describe, expect, it } from 'vitest';
import { ApiClientError } from '@/lib/api';
import {
  DATA_SCOPE_LABELS,
  PASSWORD_MIN_LENGTH,
  STAFF_ERROR_MESSAGES,
  STAFF_ROLE_LABELS,
  STAFF_STATUS_LABELS,
  buildCreateStaffRequest,
  buildResetPasswordRequest,
  buildStaffListPath,
  buildStatusRequest,
  createStaffIdempotencyKey,
  describeStaffError,
  formatProjectScope,
  generatePassword,
  mapStaffListEnvelope,
  defaultDataScopeMode,
  dataScopeOptions,
  normalizeRoleCodes,
  resolveStaffAccess,
  roleLabel,
  scopeLabel,
  statusLabel,
  validateCreateStaff,
  validatePassword,
  validateResetPassword,
  validateStatusChange,
  type StaffListItem,
} from '@/lib/staff-admin';

function seededRandom(seed: number): (maxExclusive: number) => number {
  let state = seed >>> 0;
  return (maxExclusive: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % maxExclusive;
  };
}

const validDraft = {
  username: 'zhangsan',
  name: '测试-勿用-张三',
  phone: '13800001234',
  initialPassword: 'SgxTestPass!2026',
  roleCodes: ['LEASING'],
  dataScopeMode: 'ASSIGNED_PROJECTS' as const,
  projectIds: ['proj-1'],
};

describe('员工与权限：角色 / 状态 / 数据范围文案', () => {
  it('四类内部角色有中文文案，未知角色码原样返回', () => {
    expect(STAFF_ROLE_LABELS.REGIONAL_MANAGER).toBe('分管 / 区域经理');
    expect(STAFF_ROLE_LABELS.LEASING).toBe('租赁专员');
    expect(STAFF_ROLE_LABELS.FINANCE).toBe('财务');
    expect(STAFF_ROLE_LABELS.BUSINESS_MANAGER).toBe('商务经理');
    expect(roleLabel('LEASING')).toBe('租赁专员');
    expect(roleLabel('UNKNOWN_ROLE')).toBe('UNKNOWN_ROLE');
  });

  it('账号状态与数据范围映射为中文，未知值原样返回', () => {
    expect(STAFF_STATUS_LABELS.ACTIVE).toBe('启用');
    expect(STAFF_STATUS_LABELS.DISABLED).toBe('停用');
    expect(statusLabel('DISABLED')).toBe('停用');
    expect(statusLabel('RESIGNED')).toBe('RESIGNED');
    expect(DATA_SCOPE_LABELS.ALL_PROJECTS).toBe('全部项目');
    expect(DATA_SCOPE_LABELS.ASSIGNED_PROJECTS).toBe('指定项目');
    expect(scopeLabel('ASSIGNED_PROJECTS')).toBe('指定项目');
  });
});

describe('员工与权限：管理员可见性判定', () => {
  it('分管 / 区域经理可管理员工', () => {
    const access = resolveStaffAccess(['LEASING', 'REGIONAL_MANAGER']);
    expect(access.allowed).toBe(true);
    expect(access.message).toBeNull();
  });

  it('其他内部角色被禁用并给出区域经理权限说明', () => {
    const access = resolveStaffAccess(['LEASING', 'FINANCE']);
    expect(access.allowed).toBe(false);
    expect(access.message).toBe('仅「分管 / 区域经理」可管理员工与权限');
  });

  it('原型通配权限不视为管理员，空角色集合一律禁用', () => {
    expect(resolveStaffAccess([]).allowed).toBe(false);
    expect(resolveStaffAccess(['*']).allowed).toBe(false);
  });

  it('normalizeRoleCodes 兼容字符串与 {roleCode} 两种形态并去重', () => {
    expect(normalizeRoleCodes(['LEASING', 'LEASING', 'REGIONAL_MANAGER'])).toEqual([
      'LEASING',
      'REGIONAL_MANAGER',
    ]);
    expect(
      normalizeRoleCodes([{ roleCode: 'FINANCE' }, { roleCode: 'FINANCE' }, 'BUSINESS_MANAGER', 42, null]),
    ).toEqual(['FINANCE', 'BUSINESS_MANAGER']);
    expect(normalizeRoleCodes(undefined)).toEqual([]);
    expect(normalizeRoleCodes('LEASING')).toEqual([]);
  });
});

describe('员工与权限：列表查询与项目范围展示', () => {
  it('分页参数被抓平到合法区间，状态为 ALL 时不带 status', () => {
    expect(buildStaffListPath({ page: 2, pageSize: 20 })).toBe('/api/v1/staff?page=2&pageSize=20');
    expect(buildStaffListPath({ page: 0, pageSize: 999 })).toBe('/api/v1/staff?page=1&pageSize=100');
    expect(buildStaffListPath({ page: Number.NaN, pageSize: 20, status: 'ALL' })).toBe(
      '/api/v1/staff?page=1&pageSize=20',
    );
    expect(buildStaffListPath({ page: 3, pageSize: 20, status: 'DISABLED' })).toBe(
      '/api/v1/staff?page=3&pageSize=20&status=DISABLED',
    );
  });

  it('项目范围展示全部项目 / 未分配 / 项目名列表三种形态', () => {
    expect(formatProjectScope({ mode: 'ALL_PROJECTS', projectIds: [] })).toBe('全部项目');
    expect(formatProjectScope({ mode: 'ASSIGNED_PROJECTS', projectIds: [] })).toBe('指定项目（未分配）');
    expect(
      formatProjectScope(
        { mode: 'ASSIGNED_PROJECTS', projectIds: ['proj-1', 'proj-2'] },
        { 'proj-1': '测试-勿用-时光序项目' },
      ),
    ).toBe('指定项目：测试-勿用-时光序项目、proj-2');
  });
});

describe('员工与权限：密码策略与生成器', () => {
  it('密码至少 12 位、最多 64 位、不含空白且至少三类字符', () => {
    expect(PASSWORD_MIN_LENGTH).toBe(12);
    expect(validatePassword('')).toBe('请输入密码');
    expect(validatePassword('Ab1!')).toBe('密码至少 12 位');
    expect(validatePassword('SgxTest Pass!2026')).toBe('密码不能包含空格');
    expect(validatePassword('aaaaaaaaaaaaaa')).toBe('密码需包含大写字母、小写字母、数字、符号中的至少三类');
    expect(validatePassword('SgxTestPass2026')).toBeNull();
    expect(validatePassword(`Aa1!${'x'.repeat(61)}`)).toBe('密码最多 64 位');
  });

  it('生成器输出 16 位、覆盖四类字符且不含易混淆字符，可被密码策略接受', () => {
    const generated = generatePassword(seededRandom(42));
    expect(generated).toHaveLength(16);
    expect(generated).toMatch(/[a-z]/);
    expect(generated).toMatch(/[A-Z]/);
    expect(generated).toMatch(/\d/);
    expect(generated).toMatch(/[!@#$%^&*_\-+=]/);
    expect(generated).not.toMatch(/[0O1lI]/);
    expect(validatePassword(generated)).toBeNull();
    expect(generatePassword(seededRandom(7))).not.toBe(generated);
  });
});

describe('员工与权限：建档 / 重置密码 / 启停用校验', () => {
  it('合法建档草稿被裁剪并去重，全部项目时清空 projectIds', () => {
    const result = validateCreateStaff({
      ...validDraft,
      username: '  zhangsan  ',
      roleCodes: ['LEASING', 'LEASING', 'FINANCE'],
      dataScopeMode: 'ALL_PROJECTS',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.username).toBe('zhangsan');
    expect(result.value.roleCodes).toEqual(['LEASING', 'FINANCE']);
    expect(result.value.projectIds).toEqual([]);
  });

  it('缺字段与格式错误逐项给出中文提示', () => {
    const result = validateCreateStaff({
      username: '1a',
      name: '',
      phone: '1234',
      initialPassword: 'short',
      roleCodes: [],
      dataScopeMode: 'ASSIGNED_PROJECTS',
      projectIds: [],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.username).toBe('用户名需以字母开头，3-32 位字母、数字或下划线');
    expect(result.errors.name).toBe('请输入员工姓名');
    expect(result.errors.phone).toBe('请输入 11 位大陆手机号');
    expect(result.errors.initialPassword).toBe('密码至少 12 位');
    expect(result.errors.roleCodes).toBe('请至少选择一个角色');
  });

  it('非法角色码与超长姓名被拒绝', () => {
    const result = validateCreateStaff({
      ...validDraft,
      name: `测试-勿用-${'名'.repeat(60)}`,
      roleCodes: ['SUPER_ADMIN'],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.name).toBe('姓名最多 40 个字符');
    expect(result.errors.roleCodes).toBe('存在不支持的角色');
  });

  it('重置密码要求两次一致且符合密码策略', () => {
    const mismatch = validateResetPassword({
      newPassword: 'SgxTestPass!2026',
      confirmPassword: 'SgxTestPass!2027',
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.errors.confirmPassword).toBe('两次输入的密码不一致');

    const missing = validateResetPassword({ newPassword: 'SgxTestPass!2026', confirmPassword: '' });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.errors.confirmPassword).toBe('请再次输入密码');

    const weak = validateResetPassword({ newPassword: 'weak', confirmPassword: 'weak' });
    expect(weak.ok).toBe(false);
    if (!weak.ok) expect(weak.errors.newPassword).toBe('密码至少 12 位');

    const ok = validateResetPassword({
      newPassword: 'SgxTestPass!2026',
      confirmPassword: 'SgxTestPass!2026',
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value.newPassword).toBe('SgxTestPass!2026');
  });

  it('启停用必须填写原因，原因裁剪首尾空白', () => {
    const empty = validateStatusChange('DISABLED', '   ');
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.errors.reason).toBe('请填写变更原因');

    const ok = validateStatusChange('DISABLED', '  测试-勿用-长期请假  ');
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.value).toEqual({ status: 'DISABLED', reason: '测试-勿用-长期请假' });
  });
});

describe('员工与权限：写请求契约与幂等键', () => {
  it('建档请求固定 POST /api/v1/staff 且强制幂等', () => {
    const input = validateCreateStaff(validDraft);
    expect(input.ok).toBe(true);
    if (!input.ok) return;
    const request = buildCreateStaffRequest(input.value);
    expect(request.path).toBe('/api/v1/staff');
    expect(request.method).toBe('POST');
    expect(request.withIdempotency).toBe(true);
    expect(request.body).toEqual(input.value);
  });

  it('重置密码与启停用请求路径、方法、body 与契约一致', () => {
    const reset = buildResetPasswordRequest('staff-1', 'SgxTestPass!2026', 3);
    expect(reset.path).toBe('/api/v1/staff/staff-1/reset-password');
    expect(reset.method).toBe('POST');
    expect(reset.withIdempotency).toBe(true);
    expect(reset.body).toEqual({ newPassword: 'SgxTestPass!2026', expectedVersion: 3 });

    const status = buildStatusRequest('staff-1', 'DISABLED', '测试-勿用-离职', 4);
    expect(status.path).toBe('/api/v1/staff/staff-1/status');
    expect(status.method).toBe('PATCH');
    expect(status.withIdempotency).toBe(true);
    expect(status.body).toEqual({ status: 'DISABLED', reason: '测试-勿用-离职', expectedVersion: 4 });
  });

  it('幂等键长度不小于 16 且每次不同', () => {
    const first = createStaffIdempotencyKey();
    const second = createStaffIdempotencyKey();
    expect(first.length).toBeGreaterThanOrEqual(16);
    expect(second.length).toBeGreaterThanOrEqual(16);
    expect(first).not.toBe(second);
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  });
});

describe('员工与权限：错误码中文提示', () => {
  it('常见错误码映射为可操作的中文提示', () => {
    expect(describeStaffError(new ApiClientError(403, 'AUTH_FORBIDDEN', '当前账号无权执行该操作'))).toBe(
      '当前账号没有员工管理权限，请联系「分管 / 区域经理」',
    );
    expect(describeStaffError(new ApiClientError(401, 'AUTH_SESSION_REVOKED', '会话已失效'))).toBe(
      '登录状态已失效，请重新登录',
    );
    expect(describeStaffError(new ApiClientError(404, 'NOT_FOUND', '员工账号不存在'))).toBe(
      '员工账号不存在或已被删除，请刷新列表',
    );
    expect(describeStaffError(new ApiClientError(409, 'CONFLICT', '员工账号版本冲突'))).toBe(
      '员工账号数据已更新，请刷新后重试',
    );
    expect(describeStaffError(new ApiClientError(400, 'VALIDATION_ERROR', '参数不合法'))).toBe(
      '提交内容不符合要求，请检查后重试',
    );
    expect(describeStaffError(new ApiClientError(400, 'IDEMPOTENCY_KEY_REQUIRED', '缺少幂等键'))).toBe(
      '请求缺少有效的幂等键，请重试',
    );
    expect(STAFF_ERROR_MESSAGES.AUTH_FORBIDDEN).toBe(
      '当前账号没有员工管理权限，请联系「分管 / 区域经理」',
    );
  });

  it('未知错误码回退后端 message，非接口错误用兜底文案', () => {
    expect(describeStaffError(new ApiClientError(500, 'INTERNAL_ERROR', '服务异常'))).toBe('服务异常');
    expect(describeStaffError(new ApiClientError(500, 'INTERNAL_ERROR', ''), '操作失败')).toBe(
      '操作失败',
    );
    expect(describeStaffError(new TypeError('Failed to fetch'))).toBe('操作失败，请稍后重试');
    expect(describeStaffError(new TypeError('Failed to fetch'), '网络异常')).toBe('网络异常');
  });
});

describe('mapStaffListEnvelope（#324 统一信封解析）', () => {
  const item: StaffListItem = {
    staffId: '040bb042-73e5-46f3-a60e-1da90c3d350e',
    username: 'test_accept00001',
    displayName: '测*********',
    phone: '132****0001',
    accountStatus: 'ACTIVE',
    roles: [{ roleCode: 'LEASING' }],
    projectScope: { mode: 'ALL_PROJECTS', projectIds: [] },
    version: 0,
    createdAt: '2026-12-09T00:00:00.000Z',
  };

  it('data 数组 + meta.pagination 映射为 items/total/page/pageSize', () => {
    const mapped = mapStaffListEnvelope({
      success: true,
      data: [item],
      meta: {
        requestId: 'req-1',
        timestamp: '2026-12-09T00:00:00.000Z',
        pagination: { page: 2, pageSize: 20, total: 41 },
      },
    });
    expect(mapped.items).toHaveLength(1);
    expect(mapped.items[0]?.username).toBe('test_accept00001');
    expect(mapped.total).toBe(41);
    expect(mapped.page).toBe(2);
    expect(mapped.pageSize).toBe(20);
  });

  it('缺省分页信息时回退数组长度与默认分页', () => {
    const mapped = mapStaffListEnvelope({
      success: true,
      data: [item],
      meta: { requestId: 'req-2', timestamp: '2026-12-09T00:00:00.000Z', pagination: null },
    });
    expect(mapped.items).toHaveLength(1);
    expect(mapped.total).toBe(1);
    expect(mapped.page).toBe(1);
    expect(mapped.pageSize).toBe(20);
  });
});

describe('真实模式数据范围降级：项目列表接口未接通', () => {
  it('有可选项目时提供全部项目与指定项目两个选项，默认指定项目', () => {
    expect(dataScopeOptions(true).map((option) => option.value)).toEqual(['ALL_PROJECTS', 'ASSIGNED_PROJECTS']);
    expect(defaultDataScopeMode(true)).toBe('ASSIGNED_PROJECTS');
  });

  it('无可选项目时只提供「全部项目」，避免提交非 UUID 的原型项目 id', () => {
    expect(dataScopeOptions(false)).toEqual([{ value: 'ALL_PROJECTS', label: '全部项目' }]);
    expect(defaultDataScopeMode(false)).toBe('ALL_PROJECTS');
  });
});
