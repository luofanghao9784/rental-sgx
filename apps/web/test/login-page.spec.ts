import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAuthSession, getBoundSessionId, getStoredTokens } from '@/lib/api';
import {
  LOGIN_THEME_STORAGE_KEY,
  persistLoginTheme,
  readStoredLoginTheme,
  resolveInitialLoginTheme,
  submitStaffLogin,
  validateLoginCredentials,
  validateSmsPhone,
} from '@/lib/login-page-state';
import { ROLES } from '@/prototype/role';

const originalFetch = globalThis.fetch;

describe('登录页主题与默认跟随系统', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('无本地偏好时默认跟随系统 prefers-color-scheme', () => {
    expect(resolveInitialLoginTheme(false, window.localStorage)).toBe('day');
    expect(resolveInitialLoginTheme(true, window.localStorage)).toBe('night');
  });

  it('已保存偏好优先于系统设置，异常值回退系统偏好', () => {
    persistLoginTheme('day', window.localStorage);
    expect(readStoredLoginTheme(window.localStorage)).toBe('day');
    expect(resolveInitialLoginTheme(true, window.localStorage)).toBe('day');

    persistLoginTheme('night', window.localStorage);
    expect(readStoredLoginTheme(window.localStorage)).toBe('night');
    expect(resolveInitialLoginTheme(false, window.localStorage)).toBe('night');

    window.localStorage.setItem(LOGIN_THEME_STORAGE_KEY, 'unknown');
    expect(readStoredLoginTheme(window.localStorage)).toBeNull();
    expect(resolveInitialLoginTheme(true, window.localStorage)).toBe('night');
  });

  it('存储写入异常时安全返回且不影响既有内存状态', () => {
    const broken = { setItem() { throw new Error('quota'); } };
    expect(persistLoginTheme('night', broken)).toBeUndefined();
    expect(readStoredLoginTheme(window.localStorage)).toBeNull();
  });
});

describe('登录表单校验与 Spec 对齐提交封装', () => {
  beforeEach(() => {
    window.localStorage.clear();
    clearAuthSession();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearAuthSession();
  });

  it('校验账号密码与短信验证码格式', () => {
    expect(validateLoginCredentials({ mode: 'password', account: ' ', password: 'x', smsCode: '' }).ok).toBe(false);
    expect(validateLoginCredentials({ mode: 'password', account: '测试-勿用-员工01', password: '', smsCode: '' }).ok).toBe(false);
    expect(validateLoginCredentials({ mode: 'password', account: '测试-勿用-员工01', password: 'sgx-demo-placeholder', smsCode: '' })).toEqual({ ok: true });

    expect(validateSmsPhone('12345').ok).toBe(false);
    expect(validateSmsPhone('19900000001')).toEqual({ ok: true });
    expect(validateLoginCredentials({ mode: 'sms', account: '19900000001', password: '', smsCode: '12' }).ok).toBe(false);
    expect(validateLoginCredentials({ mode: 'sms', account: '19900000001', password: '', smsCode: '123456' })).toEqual({ ok: true });
  });

  it('submitStaffLogin 对齐 P-01 Spec 调用 /api/v1/auth/login 并写入会话', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            sessionId: 'sess-demo-01',
            accessToken: 'tok-access-1',
            refreshToken: 'tok-refresh-1',
            expiresInSeconds: 900,
          },
          meta: { requestId: 'req-1', timestamp: '2026-12-08T00:00:00Z', pagination: null },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const result = await submitStaffLogin({ username: ' 测试-勿用-员工01 ', password: 'sgx-demo-placeholder' });
    expect(result.sessionId).toBe('sess-demo-01');
    // 旧契约响应缺少 mustChangePassword 时按 false 归一，登录页才会跳工作台。
    expect(result.mustChangePassword).toBe(false);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/auth/login');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Authorization']).toBeUndefined();
    expect(JSON.parse(String(init.body))).toEqual({ username: '测试-勿用-员工01', password: 'sgx-demo-placeholder' });
    expect(getBoundSessionId()).toBe('sess-demo-01');
    expect(getStoredTokens()).toEqual({ accessToken: 'tok-access-1', refreshToken: 'tok-refresh-1' });
  });

  it('submitStaffLogin 透传 P-01 §6.2 的 mustChangePassword 强制改密标记', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            sessionId: 'sess-must-change-01',
            accessToken: 'tok-access-must',
            refreshToken: 'tok-refresh-must',
            expiresInSeconds: 900,
            mustChangePassword: true,
          },
          meta: { requestId: 'req-1b', timestamp: '2026-12-08T00:00:00Z', pagination: null },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const result = await submitStaffLogin({ username: '测试-勿用-员工02', password: 'sgx-demo-placeholder' });
    expect(result.mustChangePassword).toBe(true);
    expect(getBoundSessionId()).toBe('sess-must-change-01');
  });

  it('账号停用或失败时抛出 ApiClientError 且不建立会话', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: false,
          error: { code: 'AUTH_ACCOUNT_INACTIVE', message: '账号已停用或离职' },
          meta: { requestId: 'req-2', timestamp: '2026-12-08T00:00:00Z', pagination: null },
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } },
      ),
    ) as typeof fetch;

    await expect(
      submitStaffLogin({ username: '测试-勿用-停用', password: 'sgx-demo-placeholder' }),
    ).rejects.toMatchObject({
      name: 'Error',
      status: 401,
      code: 'AUTH_ACCOUNT_INACTIVE',
      message: '账号已停用或离职',
    });
    expect(getBoundSessionId()).toBeNull();
  });

  it('原型角色列表维持 4 个可进入角色与 1 个委托方只读灰置项', () => {
    expect(ROLES.filter((role) => role.enabled)).toHaveLength(4);
    expect(ROLES.find((role) => role.key === 'CLIENT_READONLY')?.enabled).toBe(false);
  });
});
