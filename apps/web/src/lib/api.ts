'use client';

import {
  clearAuthSessionIfOwned,
  getAuthSessionEpoch,
  getBoundSessionId,
  getStoredTokens,
  isStoredAuthSessionCurrent,
  setStoredTokens,
} from './auth-session';

export {
  AUTH_SESSION_STORAGE_KEY,
  clearAuthSession,
  clearAuthSessionIfOwned,
  getAuthSessionEpoch,
  getBoundSessionId,
  getStoredTokens,
  isStoredAuthSessionCurrent,
  setStoredTokens,
  startAuthSession,
  subscribeAuthSessionChange,
} from './auth-session';
export type {
  AuthSessionChange,
  AuthSessionChangeSource,
  AuthSessionTokens,
} from './auth-session';

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
}

export interface ApiMeta {
  requestId: string;
  timestamp: string;
  pagination: PaginationMeta | null;
}

export interface ApiSuccessEnvelope<T> {
  success: true;
  data: T;
  meta: ApiMeta;
}

export interface ApiErrorEnvelope {
  success: false;
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>[];
  };
  meta: ApiMeta;
}

export class ApiClientError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** 写接口幂等键的最小长度（工程红线）。低于它服务端视为缺失。 */
export const IDEMPOTENCY_KEY_MIN_LENGTH = 16;

export function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(16).slice(2, 14)}`;
}

function requireCurrentSession(epoch: number): void {
  if (epoch !== getAuthSessionEpoch() || !isStoredAuthSessionCurrent()) {
    throw new ApiClientError(401, 'SESSION_CHANGED', '登录身份已切换，已取消原请求');
  }
}

async function fetchWithSession(
  send: (token: string | null) => Promise<Response>,
  epoch: number,
  clearOnRefreshRejection = true,
): Promise<Response> {
  requireCurrentSession(epoch);
  const tokens = getStoredTokens();
  const sessionId = getBoundSessionId();
  const response = await send(tokens.accessToken || null);
  if (response.status !== 401) return response;
  // 没有刷新令牌就没有可轮换的凭据：把 401 原样交回调用方，由服务端错误码决定后续处理。
  if (!tokens.refreshToken) return response;

  const refreshed = await fetch(`${process.env.NEXT_PUBLIC_API_BASE_URL || ''}/api/v1/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refreshToken: tokens.refreshToken }),
  });
  requireCurrentSession(epoch);
  if (!refreshed.ok) {
    if (refreshed.status === 401 && clearOnRefreshRejection && sessionId) {
      clearAuthSessionIfOwned(sessionId);
    }
    throw new ApiClientError(refreshed.status, 'REFRESH_FAILED', '登录凭据刷新失败');
  }
  const payload = (await refreshed.json()) as ApiSuccessEnvelope<{
    accessToken: string;
    refreshToken: string;
  }>;
  requireCurrentSession(epoch);
  setStoredTokens(payload.data.accessToken, payload.data.refreshToken);
  return send(payload.data.accessToken);
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    /**
     * 写接口必须显式打开。打开后 POST / PUT / PATCH 会带 `Idempotency-Key`，
     * 长度不低于 IDEMPOTENCY_KEY_MIN_LENGTH。
     */
    withIdempotency?: boolean;
    skipAuth?: boolean;
    /** 页面随登录会话重建时传入会话代号；期间会话变更则丢弃结果。 */
    sessionEpoch?: number;
  } = {},
): Promise<ApiSuccessEnvelope<T>> {
  const method = options.method || 'GET';
  const base = process.env.NEXT_PUBLIC_API_BASE_URL || '';
  const sessionEpoch = options.sessionEpoch ?? getAuthSessionEpoch();

  const buildHeaders = (token: string | null) => {
    const headers: Record<string, string> = {};
    if (!options.skipAuth && token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (options.withIdempotency && (method === 'POST' || method === 'PUT' || method === 'PATCH')) {
      headers['Idempotency-Key'] = generateIdempotencyKey();
    }
    return headers;
  };

  const sendFetch = (token: string | null) =>
    fetch(`${base}${path}`, {
      method,
      headers: buildHeaders(token),
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

  const res = options.skipAuth
    ? await sendFetch(null)
    // 刷新被拒也可能是令牌已轮换。退出须保留现场，直到服务端确认原会话撤销。
    : await fetchWithSession(sendFetch, sessionEpoch, path !== '/api/v1/auth/logout');

  requireCurrentSession(sessionEpoch);

  if (res.status === 204) {
    return {
      success: true,
      data: undefined as T,
      meta: { requestId: 'web', timestamp: new Date().toISOString(), pagination: null },
    };
  }

  const json = (await res.json()) as ApiSuccessEnvelope<T> | ApiErrorEnvelope;
  requireCurrentSession(sessionEpoch);
  if (!res.ok || !json.success) {
    const err = json as ApiErrorEnvelope;
    throw new ApiClientError(
      res.status,
      err?.error?.code || 'REQUEST_FAILED',
      err?.error?.message || res.statusText,
    );
  }
  return json as ApiSuccessEnvelope<T>;
}

/**
 * 下载需要鉴权的二进制文件（例如服务端生成的 Excel），走 Blob URL。
 */
export async function apiDownloadFile(
  path: string,
  fallbackFilename: string,
  onDownloaded?: (headers: Headers) => void,
): Promise<string> {
  const base = process.env.NEXT_PUBLIC_API_BASE_URL || '';
  const sessionEpoch = getAuthSessionEpoch();

  const doFetch = (token: string | null) =>
    fetch(`${base}${path}`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });

  const res = await fetchWithSession(doFetch, sessionEpoch);
  requireCurrentSession(sessionEpoch);
  if (!res.ok) {
    let msg = res.statusText || '下载失败';
    let code = 'DOWNLOAD_FAILED';
    try {
      const errJson = (await res.json()) as ApiErrorEnvelope;
      if (errJson?.error?.message) msg = errJson.error.message;
      if (errJson?.error?.code) code = errJson.error.code;
    } catch {
      // 非 JSON 错误体，保留状态文本。
    }
    throw new ApiClientError(res.status, code, msg);
  }

  const disposition = res.headers.get('Content-Disposition') || '';
  let filename = fallbackFilename;
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  const plainMatch = disposition.match(/filename="([^"]+)"/i);
  if (utf8Match?.[1]) {
    try {
      filename = decodeURIComponent(utf8Match[1]);
    } catch {
      filename = utf8Match[1];
    }
  } else if (plainMatch?.[1]) {
    filename = plainMatch[1];
  }

  const blob = await res.blob();
  requireCurrentSession(sessionEpoch);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  onDownloaded?.(res.headers);
  return filename;
}
