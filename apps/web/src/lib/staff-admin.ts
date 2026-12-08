import {
  ApiClientError,
  apiRequest,
  generateIdempotencyKey,
  IDEMPOTENCY_KEY_MIN_LENGTH,
  type ApiSuccessEnvelope,
} from '@/lib/api';

/**
 * 员工与权限页（/settings/staff）的纯函数与写请求契约。
 *
 * 页面只做展示，校验、请求体、幂等键、错误提示映射都放在这里，
 * 以便在 node / jsdom 环境直接单测，不依赖 React 渲染。
 */

export const STAFF_SETTINGS_PATH = '/settings/staff';

export const STAFF_ROLE_CODES = ['REGIONAL_MANAGER', 'LEASING', 'FINANCE', 'BUSINESS_MANAGER'] as const;
export type StaffRoleCode = (typeof STAFF_ROLE_CODES)[number];

export const STAFF_ROLE_LABELS: Record<StaffRoleCode, string> = {
  REGIONAL_MANAGER: '分管 / 区域经理',
  LEASING: '租赁专员',
  FINANCE: '财务',
  BUSINESS_MANAGER: '商务经理',
};

export type StaffAccountStatus = 'ACTIVE' | 'DISABLED';
export const STAFF_STATUS_LABELS: Record<StaffAccountStatus, string> = {
  ACTIVE: '启用',
  DISABLED: '停用',
};

export type StaffDataScopeMode = 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS';
export const DATA_SCOPE_LABELS: Record<StaffDataScopeMode, string> = {
  ALL_PROJECTS: '全部项目',
  ASSIGNED_PROJECTS: '指定项目',
};

/** 仅「分管 / 区域经理」可管理员工与权限（Issue #293）。 */
export const STAFF_ADMIN_ROLE: StaffRoleCode = 'REGIONAL_MANAGER';
export const STAFF_FORBIDDEN_MESSAGE = '仅「分管 / 区域经理」可管理员工与权限';

export function isStaffRoleCode(value: string): value is StaffRoleCode {
  return (STAFF_ROLE_CODES as readonly string[]).includes(value);
}

/**
 * 数据范围选项：项目列表接口（/api/v1/property/projects）接通前，真实模式只有「全部项目」可选，
 * 避免把原型占位项目 id 提交给要求 UUID 的后端契约。
 */
export function dataScopeOptions(hasProjectOptions = true): Array<{ value: StaffDataScopeMode; label: string }> {
  const modes: StaffDataScopeMode[] = hasProjectOptions ? ['ALL_PROJECTS', 'ASSIGNED_PROJECTS'] : ['ALL_PROJECTS'];
  return modes.map((value) => ({ value, label: DATA_SCOPE_LABELS[value] }));
}

/** 建员工时的默认数据范围：无可选项目时默认「全部项目」，否则默认「指定项目」。 */
export function defaultDataScopeMode(hasProjectOptions: boolean): StaffDataScopeMode {
  return hasProjectOptions ? 'ASSIGNED_PROJECTS' : 'ALL_PROJECTS';
}

export function roleLabel(code: string): string {
  return isStaffRoleCode(code) ? STAFF_ROLE_LABELS[code] : code;
}

export function statusLabel(value: string): string {
  return value === 'ACTIVE' || value === 'DISABLED' ? STAFF_STATUS_LABELS[value] : value;
}

export function scopeLabel(mode: string): string {
  return mode === 'ALL_PROJECTS' || mode === 'ASSIGNED_PROJECTS' ? DATA_SCOPE_LABELS[mode] : mode;
}

export interface StaffAccessDecision {
  allowed: boolean;
  message: string | null;
}

/** 角色可见性：只有 REGIONAL_MANAGER 可用，其他角色禁用并说明原因。 */
export function resolveStaffAccess(roleCodes: readonly string[]): StaffAccessDecision {
  return roleCodes.includes(STAFF_ADMIN_ROLE)
    ? { allowed: true, message: null }
    : { allowed: false, message: STAFF_FORBIDDEN_MESSAGE };
}

/** 兼容 /auth/me 的 `roles: string[]` 与员工列表的 `roles: [{roleCode}]` 两种形态。 */
export function normalizeRoleCodes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const codes: string[] = [];
  for (const item of value) {
    const code =
      typeof item === 'string'
        ? item
        : item && typeof item === 'object' && typeof (item as { roleCode?: unknown }).roleCode === 'string'
          ? (item as { roleCode: string }).roleCode
          : null;
    if (code && !codes.includes(code)) codes.push(code);
  }
  return codes;
}

export interface StaffProjectScope {
  mode: StaffDataScopeMode;
  projectIds: string[];
}

export interface StaffRoleBinding {
  roleCode: string;
}

/** GET /api/v1/staff 列表项（姓名、手机号由后端脱敏后返回，前端不再掩码）。 */
export interface StaffListItem {
  staffId: string;
  username: string;
  displayName: string;
  phone: string | null;
  accountStatus: string;
  roles: StaffRoleBinding[];
  projectScope: StaffProjectScope;
  version: number;
  createdAt: string;
}

export interface StaffListResponse {
  items: StaffListItem[];
  total: number;
  page: number;
  pageSize: number;
}

export type StaffStatusFilter = StaffAccountStatus | 'ALL';

export interface StaffListQuery {
  page?: number;
  pageSize?: number;
  status?: StaffStatusFilter;
}

function clampInteger(value: number | undefined, fallback: number, min: number, max: number): number {
  const parsed = Math.floor(Number.isFinite(value) ? (value as number) : fallback);
  return Math.min(max, Math.max(min, parsed));
}

export function buildStaffListPath(query: StaffListQuery = {}): string {
  const page = clampInteger(query.page, 1, 1, Number.MAX_SAFE_INTEGER);
  const pageSize = clampInteger(query.pageSize, 20, 1, 100);
  const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (query.status === 'ACTIVE' || query.status === 'DISABLED') params.set('status', query.status);
  return `/api/v1/staff?${params.toString()}`;
}

export function roleCodesOf(item: StaffListItem): string[] {
  return normalizeRoleCodes(item.roles);
}

export function formatProjectScope(
  scope: StaffProjectScope,
  projectNames?: Readonly<Record<string, string>>,
): string {
  if (scope.mode !== 'ASSIGNED_PROJECTS') return DATA_SCOPE_LABELS.ALL_PROJECTS;
  if (scope.projectIds.length === 0) return '指定项目（未分配）';
  const names = scope.projectIds.map((id) => projectNames?.[id] ?? id);
  return `指定项目：${names.join('、')}`;
}

export interface StaffProjectOption {
  value: string;
  label: string;
}

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 64;

/** 至少 12 位、至多 64 位、无空白、至少三类字符（大小写 / 数字 / 符号）。 */
export function validatePassword(password: string): string | null {
  if (!password) return '请输入密码';
  if (password.length < PASSWORD_MIN_LENGTH) return `密码至少 ${PASSWORD_MIN_LENGTH} 位`;
  if (password.length > PASSWORD_MAX_LENGTH) return `密码最多 ${PASSWORD_MAX_LENGTH} 位`;
  if (/\s/.test(password)) return '密码不能包含空格';
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((pattern) => pattern.test(password)).length;
  if (classes < 3) return '密码需包含大写字母、小写字母、数字、符号中的至少三类';
  return null;
}

const PASSWORD_LOWER = 'abcdefghijkmnpqrstuvwxyz';
const PASSWORD_UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const PASSWORD_DIGITS = '23456789';
const PASSWORD_SYMBOLS = '!@#$%^&*_+=';
const PASSWORD_ALL = PASSWORD_LOWER + PASSWORD_UPPER + PASSWORD_DIGITS + PASSWORD_SYMBOLS;
export const GENERATED_PASSWORD_LENGTH = 16;

function secureRandomInt(maxExclusive: number): number {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buffer = new Uint32Array(1);
    crypto.getRandomValues(buffer);
    return buffer[0] % maxExclusive;
  }
  return Math.floor(Math.random() * maxExclusive);
}

/** 一键生成强密码：16 位、四类字符各至少一个、排除 0O1lI 等易混淆字符。 */
export function generatePassword(randomInt: (maxExclusive: number) => number = secureRandomInt): string {
  const pools = [PASSWORD_LOWER, PASSWORD_UPPER, PASSWORD_DIGITS, PASSWORD_SYMBOLS];
  const chars = pools.map((pool) => pool[randomInt(pool.length)]);
  while (chars.length < GENERATED_PASSWORD_LENGTH) chars.push(PASSWORD_ALL[randomInt(PASSWORD_ALL.length)]);
  for (let index = chars.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(index + 1);
    [chars[index], chars[swapIndex]] = [chars[swapIndex], chars[index]];
  }
  return chars.join('');
}

/** 幂等键：优先 crypto.randomUUID()，长度不满足 ≥16 时补齐。 */
export function createStaffIdempotencyKey(): string {
  const key = generateIdempotencyKey();
  return key.length >= IDEMPOTENCY_KEY_MIN_LENGTH ? key : key.padEnd(IDEMPOTENCY_KEY_MIN_LENGTH, '0');
}

export interface CreateStaffDraft {
  username: string;
  name: string;
  phone: string;
  initialPassword: string;
  roleCodes: string[];
  dataScopeMode: StaffDataScopeMode;
  projectIds: string[];
}

export interface CreateStaffInput {
  username: string;
  name: string;
  phone: string;
  initialPassword: string;
  roleCodes: StaffRoleCode[];
  dataScopeMode: StaffDataScopeMode;
  projectIds: string[];
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; errors: Record<string, string> };

const USERNAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{2,31}$/;

function toInputCreateStaff(draft: CreateStaffDraft): CreateStaffInput {
  const roleCodes = [...new Set(draft.roleCodes)] as StaffRoleCode[];
  return {
    username: draft.username.trim(),
    name: draft.name.trim(),
    phone: draft.phone.trim(),
    initialPassword: draft.initialPassword,
    roleCodes,
    dataScopeMode: draft.dataScopeMode,
    projectIds:
      draft.dataScopeMode === 'ASSIGNED_PROJECTS'
        ? [...new Set(draft.projectIds.map((id) => id.trim()).filter(Boolean))]
        : [],
  };
}

export function validateCreateStaff(draft: CreateStaffDraft): ValidationResult<CreateStaffInput> {
  const errors: Record<string, string> = {};
  const username = draft.username.trim();
  if (!username) errors.username = '请输入用户名';
  else if (!USERNAME_PATTERN.test(username)) errors.username = '用户名需以字母开头，3-32 位字母、数字或下划线';

  const name = draft.name.trim();
  if (!name) errors.name = '请输入员工姓名';
  else if (name.length > 40) errors.name = '姓名最多 40 个字符';

  const phone = draft.phone.trim();
  if (!/^1[3-9]\d{9}$/.test(phone)) errors.phone = '请输入 11 位大陆手机号';

  const passwordError = validatePassword(draft.initialPassword);
  if (passwordError) errors.initialPassword = passwordError;

  if (draft.roleCodes.length === 0) errors.roleCodes = '请至少选择一个角色';
  else if (draft.roleCodes.some((code) => !isStaffRoleCode(code))) errors.roleCodes = '存在不支持的角色';

  if (draft.dataScopeMode !== 'ALL_PROJECTS' && draft.dataScopeMode !== 'ASSIGNED_PROJECTS') {
    errors.dataScopeMode = '请选择数据范围';
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: toInputCreateStaff(draft) };
}

export interface ResetPasswordDraft {
  newPassword: string;
  confirmPassword: string;
}

export function validateResetPassword(
  draft: ResetPasswordDraft,
): ValidationResult<{ newPassword: string }> {
  const errors: Record<string, string> = {};
  const passwordError = validatePassword(draft.newPassword);
  if (passwordError) errors.newPassword = passwordError;
  if (!draft.confirmPassword) errors.confirmPassword = '请再次输入密码';
  else if (draft.confirmPassword !== draft.newPassword) errors.confirmPassword = '两次输入的密码不一致';
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { newPassword: draft.newPassword } };
}

export function validateStatusChange(
  status: StaffAccountStatus,
  reason: string,
): ValidationResult<{ status: StaffAccountStatus; reason: string }> {
  const trimmed = reason.trim();
  if (!trimmed) return { ok: false, errors: { reason: '请填写变更原因' } };
  return { ok: true, value: { status, reason: trimmed } };
}

export interface StaffWriteRequest<TBody> {
  path: string;
  method: 'POST' | 'PATCH';
  body: TBody;
  withIdempotency: true;
}

export function buildCreateStaffRequest(input: CreateStaffInput): StaffWriteRequest<CreateStaffInput> {
  return { path: '/api/v1/staff', method: 'POST', body: input, withIdempotency: true };
}

export function buildResetPasswordRequest(
  staffId: string,
  newPassword: string,
  expectedVersion: number,
): StaffWriteRequest<{ newPassword: string; expectedVersion: number }> {
  return {
    path: `/api/v1/staff/${encodeURIComponent(staffId)}/reset-password`,
    method: 'POST',
    body: { newPassword, expectedVersion },
    withIdempotency: true,
  };
}

export function buildStatusRequest(
  staffId: string,
  status: StaffAccountStatus,
  reason: string,
  expectedVersion: number,
): StaffWriteRequest<{ status: StaffAccountStatus; reason: string; expectedVersion: number }> {
  return {
    path: `/api/v1/staff/${encodeURIComponent(staffId)}/status`,
    method: 'PATCH',
    body: { status, reason, expectedVersion },
    withIdempotency: true,
  };
}

export interface CreateStaffResponse {
  staffId: string;
  username: string;
  displayName: string;
  accountStatus: string;
  roles: string[];
  projectScope: StaffProjectScope;
  version: number;
}

export interface ResetPasswordResponse {
  staffId: string;
  version: number;
  revokedSessionCount: number;
}

export interface UpdateStaffStatusResponse {
  staffId: string;
  status: string;
  revokedSessionCount: number;
  version: number;
}

/**
 * 统一响应信封 → 列表视图模型：后端 `GET /api/v1/staff` 的 `data` 是员工数组，
 * 分页信息在 `meta.pagination`（统一响应包口径）。早期按 `data.items` 解析会在
 * 真实模式渲染 `items.length` 时抛错（#324）。
 */
export function mapStaffListEnvelope(
  response: ApiSuccessEnvelope<StaffListItem[]>,
): StaffListResponse {
  const items = Array.isArray(response.data) ? response.data : [];
  const pagination = response.meta?.pagination ?? null;
  return {
    items,
    total: pagination?.total ?? items.length,
    page: pagination?.page ?? 1,
    pageSize: pagination?.pageSize ?? 20,
  };
}

export async function fetchStaffList(query: StaffListQuery = {}): Promise<StaffListResponse> {
  const response = await apiRequest<StaffListItem[]>(buildStaffListPath(query));
  return mapStaffListEnvelope(response);
}

export async function createStaff(input: CreateStaffInput): Promise<CreateStaffResponse> {
  const request = buildCreateStaffRequest(input);
  const response = await apiRequest<CreateStaffResponse>(request.path, {
    method: request.method,
    body: request.body,
    withIdempotency: request.withIdempotency,
  });
  return response.data;
}

export async function resetStaffPassword(
  staffId: string,
  newPassword: string,
  expectedVersion: number,
): Promise<ResetPasswordResponse> {
  const request = buildResetPasswordRequest(staffId, newPassword, expectedVersion);
  const response = await apiRequest<ResetPasswordResponse>(request.path, {
    method: request.method,
    body: request.body,
    withIdempotency: request.withIdempotency,
  });
  return response.data;
}

export async function updateStaffStatus(
  staffId: string,
  status: StaffAccountStatus,
  reason: string,
  expectedVersion: number,
): Promise<UpdateStaffStatusResponse> {
  const request = buildStatusRequest(staffId, status, reason, expectedVersion);
  const response = await apiRequest<UpdateStaffStatusResponse>(request.path, {
    method: request.method,
    body: request.body,
    withIdempotency: request.withIdempotency,
  });
  return response.data;
}

export const STAFF_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  AUTH_FORBIDDEN: '当前账号没有员工管理权限，请联系「分管 / 区域经理」',
  AUTH_UNAUTHORIZED: '登录状态已失效，请重新登录',
  AUTH_SESSION_REVOKED: '登录状态已失效，请重新登录',
  AUTH_TOKEN_EXPIRED: '登录状态已失效，请重新登录',
  NOT_FOUND: '员工账号不存在或已被删除，请刷新列表',
  CONFLICT: '员工账号数据已更新，请刷新后重试',
  VALIDATION_ERROR: '提交内容不符合要求，请检查后重试',
  IDEMPOTENCY_KEY_REQUIRED: '请求缺少有效的幂等键，请重试',
  IDEMPOTENCY_KEY_TOO_SHORT: '请求缺少有效的幂等键，请重试',
};

export const STAFF_ERROR_FALLBACK = '操作失败，请稍后重试';

/** 错误码 → 可操作中文提示；未知错误码保留后端 message，非接口错误用兜底文案。 */
export function describeStaffError(error: unknown, fallback: string = STAFF_ERROR_FALLBACK): string {
  if (error instanceof ApiClientError) {
    return STAFF_ERROR_MESSAGES[error.code] ?? (error.message || fallback);
  }
  return fallback;
}