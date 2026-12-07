'use client';

/**
 * 登录会话存储（时光序版）。
 *
 * 与参考实现的差异：时光序是单租户系统，没有「切企业」场景，因此不需要
 * Web Locks / IndexedDB 轮换锁、跨标签页删除阻塞与历史键迁移。
 * 这里保留的是仍然成立的安全约束：
 *
 * 1. 令牌与会话 id 一起存，任何一次会话变更都会递增 `epoch`；
 * 2. 其它标签页改写存储时，本标签页的 `epoch` 立即递增，
 *    旧页面在途的请求凭旧 epoch 会被 `apiRequest` 判为 SESSION_CHANGED 丢弃，
 *    不会把新身份的响应当成旧身份的结果；
 * 3. 令牌只放 localStorage，绝不写日志、URL 或 DOM 属性。
 *
 * 多标签页「同一时刻只允许一个标签页轮换刷新令牌」的互斥，
 * 留到接入真实登录（刷新令牌轮换）时再补，届时用 Web Locks 实现。
 */

export const AUTH_SESSION_STORAGE_KEY = 'sgx_auth_session_v1';

export interface AuthSessionTokens {
  accessToken: string;
  refreshToken: string | null;
}

export interface AuthSession {
  sessionId: string;
  tokens: AuthSessionTokens;
}

export type AuthSessionChangeSource = 'local' | 'storage';

export interface AuthSessionChange {
  source: AuthSessionChangeSource;
  sessionId: string | null;
}

const EMPTY_TOKENS: AuthSessionTokens = { accessToken: '', refreshToken: null };

let epoch = 0;
let mirror: AuthSession | null = null;
const listeners = new Set<(change: AuthSessionChange) => void>();

function readStorage(): AuthSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(AUTH_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AuthSession> | null;
    if (!parsed || typeof parsed.sessionId !== 'string' || !parsed.sessionId) return null;
    const tokens = parsed.tokens;
    if (!tokens || typeof tokens.accessToken !== 'string') return null;
    return {
      sessionId: parsed.sessionId,
      tokens: {
        accessToken: tokens.accessToken,
        refreshToken: typeof tokens.refreshToken === 'string' ? tokens.refreshToken : null,
      },
    };
  } catch {
    // 存档损坏一律按未登录处理，不猜内容。
    return null;
  }
}

function writeStorage(session: AuthSession | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (session) window.localStorage.setItem(AUTH_SESSION_STORAGE_KEY, JSON.stringify(session));
    else window.localStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
  } catch {
    // 隐私模式或配额不足时写入失败：镜像仍然更新，本次会话内可用。
  }
}

function notify(source: AuthSessionChangeSource): void {
  const change: AuthSessionChange = { source, sessionId: mirror?.sessionId ?? null };
  for (const listener of listeners) listener(change);
}

if (typeof window !== 'undefined') {
  mirror = readStorage();
  window.addEventListener('storage', (event) => {
    if (event.key !== null && event.key !== AUTH_SESSION_STORAGE_KEY) return;
    const next = readStorage();
    if (next?.sessionId === mirror?.sessionId) return;
    mirror = next;
    epoch += 1;
    notify('storage');
  });
}

export function getAuthSessionEpoch(): number {
  return epoch;
}

export function getStoredTokens(): AuthSessionTokens {
  return mirror?.tokens ?? EMPTY_TOKENS;
}

export function getBoundSessionId(): string | null {
  return mirror?.sessionId ?? null;
}

/**
 * 本标签页缓存的会话是否仍然是存储里的当前会话。
 * 其它标签页登出 / 换会话后必须返回 false，让在途请求放弃。
 */
export function isStoredAuthSessionCurrent(): boolean {
  const stored = readStorage();
  return (stored?.sessionId ?? null) === (mirror?.sessionId ?? null);
}

export function startAuthSession(
  sessionId: string,
  accessToken: string,
  refreshToken: string | null,
): void {
  mirror = { sessionId, tokens: { accessToken, refreshToken } };
  epoch += 1;
  writeStorage(mirror);
  notify('local');
}

/** 同一会话内轮换令牌：不换 sessionId，因此不递增 epoch。 */
export function setStoredTokens(accessToken: string, refreshToken: string | null): void {
  if (!mirror) return;
  mirror = { sessionId: mirror.sessionId, tokens: { accessToken, refreshToken } };
  writeStorage(mirror);
}

export function clearAuthSession(): void {
  if (mirror === null && readStorage() === null) return;
  mirror = null;
  epoch += 1;
  writeStorage(null);
  notify('local');
}

/** 只有本标签页仍持有该 sessionId 时才清理，避免清掉别的标签页刚建立的新会话。 */
export function clearAuthSessionIfOwned(sessionId: string): void {
  if (mirror?.sessionId !== sessionId) return;
  clearAuthSession();
}

export function subscribeAuthSessionChange(
  listener: (change: AuthSessionChange) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 仅供测试与调试：把内存镜像重置为存储当前值。 */
export function resetAuthSessionMirrorForTest(): void {
  mirror = readStorage();
  epoch += 1;
}
