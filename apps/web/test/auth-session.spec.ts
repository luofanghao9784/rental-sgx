import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AUTH_SESSION_STORAGE_KEY,
  clearAuthSession,
  clearAuthSessionIfOwned,
  getAuthSessionEpoch,
  getBoundSessionId,
  getStoredTokens,
  isStoredAuthSessionCurrent,
  resetAuthSessionMirrorForTest,
  setStoredTokens,
  startAuthSession,
  subscribeAuthSessionChange,
  type AuthSessionChange,
} from '@/lib/auth-session';

function writeRawSession(sessionId: string, accessToken: string, refreshToken: string | null): void {
  window.localStorage.setItem(
    AUTH_SESSION_STORAGE_KEY,
    JSON.stringify({ sessionId, tokens: { accessToken, refreshToken } }),
  );
}

function dispatchStorageEvent(): void {
  window.dispatchEvent(new StorageEvent('storage', { key: AUTH_SESSION_STORAGE_KEY }));
}

beforeEach(() => {
  window.localStorage.clear();
  resetAuthSessionMirrorForTest();
});

afterEach(() => {
  window.localStorage.clear();
});

describe('会话读写', () => {
  it('未登录时不返回任何令牌', () => {
    expect(getStoredTokens()).toEqual({ accessToken: '', refreshToken: null });
    expect(getBoundSessionId()).toBeNull();
  });

  it('登录后令牌与会话 id 一起绑定，并递增会话代号', () => {
    const before = getAuthSessionEpoch();

    startAuthSession('s1', 'access-1', 'refresh-1');

    expect(getStoredTokens()).toEqual({ accessToken: 'access-1', refreshToken: 'refresh-1' });
    expect(getBoundSessionId()).toBe('s1');
    expect(getAuthSessionEpoch()).toBe(before + 1);
  });

  it('同会话内轮换令牌不递增会话代号', () => {
    startAuthSession('s1', 'access-1', 'refresh-1');
    const epoch = getAuthSessionEpoch();

    setStoredTokens('access-2', 'refresh-2');

    expect(getStoredTokens()).toEqual({ accessToken: 'access-2', refreshToken: 'refresh-2' });
    expect(getAuthSessionEpoch()).toBe(epoch);
  });

  it('未登录时轮换令牌是空操作，不会凭空造出会话', () => {
    setStoredTokens('access-x', 'refresh-x');

    expect(getBoundSessionId()).toBeNull();
    expect(getStoredTokens()).toEqual({ accessToken: '', refreshToken: null });
  });

  it('登出后存储被清空且会话代号递增', () => {
    startAuthSession('s1', 'access-1', 'refresh-1');
    const epoch = getAuthSessionEpoch();

    clearAuthSession();

    expect(window.localStorage.getItem(AUTH_SESSION_STORAGE_KEY)).toBeNull();
    expect(getBoundSessionId()).toBeNull();
    expect(getAuthSessionEpoch()).toBe(epoch + 1);
  });

  it('存档损坏时按未登录处理，不抛错也不猜内容', () => {
    window.localStorage.setItem(AUTH_SESSION_STORAGE_KEY, '{ not json');
    resetAuthSessionMirrorForTest();

    expect(getBoundSessionId()).toBeNull();
    expect(getStoredTokens()).toEqual({ accessToken: '', refreshToken: null });
  });
});

describe('按会话归属清理', () => {
  it('只清理本标签页仍持有的会话', () => {
    startAuthSession('s1', 'access-1', 'refresh-1');

    clearAuthSessionIfOwned('other-session');

    expect(getBoundSessionId()).toBe('s1');
  });

  it('持有匹配会话时才清理', () => {
    startAuthSession('s1', 'access-1', 'refresh-1');

    clearAuthSessionIfOwned('s1');

    expect(getBoundSessionId()).toBeNull();
  });
});

describe('跨标签页变更', () => {
  it('其它标签页改写存储但事件未到达时，本页会话判为已过期', () => {
    startAuthSession('s1', 'access-1', 'refresh-1');

    writeRawSession('s2', 'access-2', 'refresh-2');

    expect(isStoredAuthSessionCurrent()).toBe(false);
  });

  it('存储事件到达后采纳新会话并递增会话代号', () => {
    startAuthSession('s1', 'access-1', 'refresh-1');
    const epoch = getAuthSessionEpoch();

    writeRawSession('s2', 'access-2', 'refresh-2');
    dispatchStorageEvent();

    expect(getAuthSessionEpoch()).toBe(epoch + 1);
    expect(getBoundSessionId()).toBe('s2');
    expect(isStoredAuthSessionCurrent()).toBe(true);
  });

  it('无关键的存储事件不影响会话', () => {
    startAuthSession('s1', 'access-1', 'refresh-1');
    const epoch = getAuthSessionEpoch();

    window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated-key' }));

    expect(getAuthSessionEpoch()).toBe(epoch);
    expect(getBoundSessionId()).toBe('s1');
  });
});

describe('变更订阅', () => {
  it('本地登录与跨标签页变更都会通知，退订后不再通知', () => {
    const changes: AuthSessionChange[] = [];
    const unsubscribe = subscribeAuthSessionChange((change) => changes.push(change));

    startAuthSession('s1', 'access-1', 'refresh-1');
    writeRawSession('s2', 'access-2', 'refresh-2');
    dispatchStorageEvent();

    unsubscribe();
    startAuthSession('s3', 'access-3', 'refresh-3');

    expect(changes.map((change) => change.source)).toEqual(['local', 'storage']);
    expect(changes.map((change) => change.sessionId)).toEqual(['s1', 's2']);
  });
});
