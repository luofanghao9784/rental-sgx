import { ApiClientError, apiRequest, startAuthSession } from '@/lib/api';

export type LoginTheme = 'day' | 'night';
export type LoginAuthMode = 'password' | 'sms';
export type LoginCardView = 'login' | 'roles';

export const LOGIN_THEME_STORAGE_KEY = 'sgx_login_theme_v1';

export type ValidationResult = { ok: true } | { ok: false; message: string };

export interface StaffLoginResponse {
  sessionId: string;
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
  /** P-01 §6.2：管理员建档 / 重置密码后的首次登录必须改密。 */
  mustChangePassword: boolean;
}

export function readStoredLoginTheme(storage?: Pick<Storage, 'getItem'> | null): LoginTheme | null {
  try {
    const raw = storage?.getItem(LOGIN_THEME_STORAGE_KEY);
    return raw === 'day' || raw === 'night' ? raw : null;
  } catch {
    return null;
  }
}

export function resolveInitialLoginTheme(
  prefersDark: boolean,
  storage?: Pick<Storage, 'getItem'> | null,
): LoginTheme {
  return readStoredLoginTheme(storage) ?? (prefersDark ? 'night' : 'day');
}

export function persistLoginTheme(
  theme: LoginTheme,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    storage?.setItem(LOGIN_THEME_STORAGE_KEY, theme);
  } catch {
    // 隐私模式或存储受限时忽略写入错误，保留当次会话内切换状态。
  }
}

export function validateSmsPhone(phone: string): ValidationResult {
  return /^1\d{10}$/.test(phone.trim())
    ? { ok: true }
    : { ok: false, message: '请输入 11 位有效手机号。' };
}

export function validateLoginCredentials(input: {
  mode: LoginAuthMode;
  account: string;
  password: string;
  smsCode: string;
}): ValidationResult {
  if (input.mode === 'password') {
    if (!input.account.trim()) return { ok: false, message: '请输入员工账号或手机号。' };
    if (!input.password.trim()) return { ok: false, message: '请输入登录密码。' };
    return { ok: true };
  }
  const phoneCheck = validateSmsPhone(input.account);
  if (!phoneCheck.ok) return phoneCheck;
  return /^\d{6}$/.test(input.smsCode.trim())
    ? { ok: true }
    : { ok: false, message: '请输入 6 位数字验证码。' };
}

/** 网络不可达 / 请求被浏览器拦截时的统一提示（不含服务端错误码）。 */
export const LOGIN_NETWORK_ERROR_MESSAGE = '网络错误，请稍后重试。';

/** 无法识别的异常统一兜底提示，不透出原始异常或内网细节。 */
export const LOGIN_FALLBACK_ERROR_MESSAGE = '登录失败，请稍后重试。';

/**
 * 「忘记密码」管理员重置说明（#288 决策：员工账号仅管理员建档，忘记密码走管理员重置，
 * 不提供自助找回；管理员由 REGIONAL_MANAGER 承担，不接短信 / 邮件找回通道）。
 * 前端只展示说明，不调用任何后端接口。
 */
export const LOGIN_FORGOT_PASSWORD_NOTICE =
  '系统不提供自助找回密码。请联系区域经理（管理员）重置密码，重置后使用新密码重新登录。';

/** P-01 §6.3 登录相关错误码 → 用户可读中文提示（固定文案，禁止区分账号不存在与密码错）。 */
const LOGIN_ERROR_CODE_MESSAGES: Record<string, string> = {
  AUTH_INVALID_CREDENTIALS: '账号或密码错误，请重新输入。',
  AUTH_ACCOUNT_INACTIVE: '账号已停用或离职，请联系管理员。',
  // 后端如按停用 / 离职拆码，同样归一到同一提示，避免暴露账号细节。
  AUTH_ACCOUNT_DISABLED: '账号已停用或离职，请联系管理员。',
  AUTH_ACCOUNT_RESIGNED: '账号已停用或离职，请联系管理员。',
  AUTH_UNAUTHORIZED: '登录状态已失效，请重新登录。',
  AUTH_TOKEN_EXPIRED: '登录状态已失效，请重新登录。',
  AUTH_SESSION_REVOKED: '登录状态已失效，请重新登录。',
};

export interface LoginErrorNotice {
  code: string | null;
  text: string;
}

/**
 * 把登录失败异常映射为页面提示（P-01 §6.1 / §6.3）：
 * 已知错误码用固定文案；400 / 409 / 429 / 5xx 与未知码兜底；网络异常单独提示。
 */
export function mapLoginError(error: unknown): LoginErrorNotice {
  if (error instanceof ApiClientError) {
    const mapped = LOGIN_ERROR_CODE_MESSAGES[error.code];
    if (mapped) return { code: error.code, text: mapped };
    if (error.status === 400) return { code: error.code, text: '提交信息有误，请检查后重试。' };
    if (error.status === 409) return { code: error.code, text: '操作冲突，请稍后重试。' };
    if (error.status === 429) return { code: error.code, text: '尝试次数过多，请稍后重试。' };
    if (error.status >= 500) return { code: error.code, text: '服务器繁忙，请稍后重试。' };
    const serverMessage = error.message.trim();
    return { code: error.code, text: serverMessage || LOGIN_FALLBACK_ERROR_MESSAGE };
  }
  return { code: null, text: LOGIN_NETWORK_ERROR_MESSAGE };
}

/** 对齐 P-01 Spec §6.2 登录契约并写入既有会话上下文（不改动冻结文件 auth-session.ts）。 */
export async function submitStaffLogin(input: {
  username: string;
  password: string;
}): Promise<StaffLoginResponse> {
  const response = await apiRequest<StaffLoginResponse>('/api/v1/auth/login', {
    method: 'POST',
    skipAuth: true,
    body: { username: input.username.trim(), password: input.password },
  });
  startAuthSession(response.data.sessionId, response.data.accessToken, response.data.refreshToken);
  // 兼容旧契约（未返回 mustChangePassword）时按 false 处理，避免页面按 undefined 分支跳转。
  return { ...response.data, mustChangePassword: response.data.mustChangePassword === true };
}
