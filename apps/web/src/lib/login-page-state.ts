import { apiRequest, startAuthSession } from '@/lib/api';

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
  return response.data;
}
