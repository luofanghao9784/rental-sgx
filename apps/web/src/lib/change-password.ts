'use client';

import { ApiClientError, apiRequest, startAuthSession } from '@/lib/api';
import type { AuthProfile } from '@/components/auth-provider';

/**
 * 首次登录强制改密与自助改密的纯函数与请求封装（#402）。
 *
 * 依据 P-01 Spec §4「首次登录强制改密」/ §6.2 `POST /api/v1/auth/change-password`
 * 与登录响应 `mustChangePassword` / §6.3 错误码契约。页面只做展示与交互，
 * 校验、跳转决策与错误映射都放在这里，便于在 node / jsdom 环境直接单测。
 */

/** P-01 §4 STAFF_PASSWORD_POLICY：长度 12–64，至少 3 类字符。 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 64;
export const PASSWORD_MIN_CHARACTER_CLASSES = 3;

export const CHANGE_PASSWORD_PATH = '/change-password';
export const CHANGE_PASSWORD_FIRST_LOGIN_REASON = 'first-login';
export const CHANGE_PASSWORD_FIRST_LOGIN_PATH = '/change-password?reason=first-login';
export const POST_LOGIN_PATH = '/dashboard';

/** 固定中文文案：错误码一律映射为不可区分内部细节的提示（§6.3）。 */
export const CHANGE_PASSWORD_MESSAGES = {
  currentRequired: '请输入当前密码。',
  newRequired: '请输入新密码。',
  newTooShort: '新密码至少需要 12 个字符。',
  newTooLong: '新密码不能超过 64 个字符。',
  newTooSimple: '新密码需至少包含大写字母、小写字母、数字、符号中的 3 类。',
  sameAsCurrent: '新密码不能与当前密码相同。',
  confirmRequired: '请再次输入新密码。',
  confirmMismatch: '两次输入的新密码不一致。',
  currentInvalid: '当前密码不正确。',
  validation: '新密码不符合密码策略，请检查后重试。',
  sessionInvalid: '登录状态已失效，请重新登录。',
  forbidden: '当前账号无权修改密码，请联系管理员。',
  conflict: '操作冲突，请稍后重试。',
  rateLimited: '尝试次数过多，请稍后重试。',
  serverBusy: '服务器繁忙，请稍后重试。',
  network: '网络错误，请稍后重试。',
  fallback: '修改密码失败，请稍后重试。',
} as const;

export type ChangePasswordField = 'currentPassword' | 'newPassword' | 'confirmPassword';
export type ChangePasswordFieldErrors = Partial<Record<ChangePasswordField, string>>;

export interface ChangePasswordDraft {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}

export type ChangePasswordValidationResult =
  | { ok: true }
  | { ok: false; errors: ChangePasswordFieldErrors };

/** 统计密码覆盖的字符类别数：大写 / 小写 / 数字 / 符号（非字母数字）。 */
export function countPasswordCharacterClasses(password: string): number {
  let classes = 0;
  if (/[A-Z]/.test(password)) classes += 1;
  if (/[a-z]/.test(password)) classes += 1;
  if (/[0-9]/.test(password)) classes += 1;
  if (/[^A-Za-z0-9]/.test(password)) classes += 1;
  return classes;
}

/** 字段级校验：当前密码必填，新密码满足策略且不得与当前密码相同，确认密码须一致。 */
export function validateChangePasswordDraft(draft: ChangePasswordDraft): ChangePasswordValidationResult {
  const errors: ChangePasswordFieldErrors = {};

  if (draft.currentPassword.trim().length === 0) {
    errors.currentPassword = CHANGE_PASSWORD_MESSAGES.currentRequired;
  }

  const newPassword = draft.newPassword;
  if (newPassword.trim().length === 0) {
    errors.newPassword = CHANGE_PASSWORD_MESSAGES.newRequired;
  } else if (newPassword.length < PASSWORD_MIN_LENGTH) {
    errors.newPassword = CHANGE_PASSWORD_MESSAGES.newTooShort;
  } else if (newPassword.length > PASSWORD_MAX_LENGTH) {
    errors.newPassword = CHANGE_PASSWORD_MESSAGES.newTooLong;
  } else if (countPasswordCharacterClasses(newPassword) < PASSWORD_MIN_CHARACTER_CLASSES) {
    errors.newPassword = CHANGE_PASSWORD_MESSAGES.newTooSimple;
  } else if (draft.currentPassword.length > 0 && newPassword === draft.currentPassword) {
    errors.newPassword = CHANGE_PASSWORD_MESSAGES.sameAsCurrent;
  }

  if (draft.confirmPassword.trim().length === 0) {
    errors.confirmPassword = CHANGE_PASSWORD_MESSAGES.confirmRequired;
  } else if (draft.confirmPassword !== newPassword) {
    errors.confirmPassword = CHANGE_PASSWORD_MESSAGES.confirmMismatch;
  }

  return Object.keys(errors).length === 0 ? { ok: true } : { ok: false, errors };
}

/** 登录成功后的落地路径：首次登录（或管理员重置后）先改密，其余进入工作台。 */
export function resolvePostLoginPath(input: { mustChangePassword: boolean }): string {
  return input.mustChangePassword ? CHANGE_PASSWORD_FIRST_LOGIN_PATH : POST_LOGIN_PATH;
}

/**
 * 真实模式下强制改密期间，除 `/change-password` 外一律由外壳重定向；
 * 原型模式不做真实身份校验，保持原有可点击行为。
 */
export function shouldRedirectToForcedChangePassword(input: {
  prototypeMode: boolean;
  mustChangePassword: boolean | undefined;
  pathname: string;
}): boolean {
  if (input.prototypeMode) return false;
  if (input.mustChangePassword !== true) return false;
  return !input.pathname.startsWith(CHANGE_PASSWORD_PATH);
}

export interface ChangePasswordErrorNotice {
  code: string | null;
  text: string;
  /** 可按字段展示的错误定位；表单级错误为 null。 */
  field: ChangePasswordField | null;
}

/** 把改密失败异常映射为页面提示（P-01 §6.3）。 */
export function mapChangePasswordError(error: unknown): ChangePasswordErrorNotice {
  if (!(error instanceof ApiClientError)) {
    return { code: null, text: CHANGE_PASSWORD_MESSAGES.network, field: null };
  }

  const { code, status } = error;
  if (code === 'AUTH_CURRENT_PASSWORD_INVALID') {
    return { code, text: CHANGE_PASSWORD_MESSAGES.currentInvalid, field: 'currentPassword' };
  }
  if (code === 'VALIDATION_ERROR') {
    return { code, text: CHANGE_PASSWORD_MESSAGES.validation, field: 'newPassword' };
  }
  if (code === 'AUTH_SESSION_REVOKED' || code === 'AUTH_TOKEN_EXPIRED' || code === 'AUTH_UNAUTHORIZED') {
    return { code, text: CHANGE_PASSWORD_MESSAGES.sessionInvalid, field: null };
  }
  if (code === 'AUTH_FORBIDDEN') {
    return { code, text: CHANGE_PASSWORD_MESSAGES.forbidden, field: null };
  }
  if (code === 'CONFLICT' || status === 409) {
    return { code, text: CHANGE_PASSWORD_MESSAGES.conflict, field: null };
  }
  if (status === 429) {
    return { code, text: CHANGE_PASSWORD_MESSAGES.rateLimited, field: null };
  }
  if (status >= 500) {
    return { code, text: CHANGE_PASSWORD_MESSAGES.serverBusy, field: null };
  }
  const serverMessage = error.message.trim();
  return { code, text: serverMessage || CHANGE_PASSWORD_MESSAGES.fallback, field: null };
}

export interface ChangePasswordResponse {
  sessionId: string;
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
  mustChangePassword: boolean;
  profile: AuthProfile;
}

/**
 * 对齐 P-01 Spec §6.2：改密成功后服务端撤销全部旧会话并签发新令牌对，
 * 前端必须用返回的 `sessionId` / 令牌重建本地会话（`auth-session.ts` 为冻结文件，只调用公开函数）。
 */
export async function submitPasswordChange(input: {
  currentPassword: string;
  newPassword: string;
}): Promise<AuthProfile> {
  const response = await apiRequest<ChangePasswordResponse>('/api/v1/auth/change-password', {
    method: 'POST',
    body: { currentPassword: input.currentPassword, newPassword: input.newPassword },
  });
  const { sessionId, accessToken, refreshToken, profile } = response.data;
  startAuthSession(sessionId, accessToken, refreshToken);
  return { ...profile, mustChangePassword: false };
}