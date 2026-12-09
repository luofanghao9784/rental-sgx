/**
 * Issue #402 首次登录强制改密与自助改密（前端）。
 *
 * 依据：P-01 Spec §4 强制改密 / §6.2 `POST /api/v1/auth/change-password` 与登录响应
 * `mustChangePassword` / §6.3 错误码 / §7 AC-8。测试只增不减。
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiClientError,
  clearAuthSession,
  getBoundSessionId,
  getStoredTokens,
  startAuthSession,
} from '@/lib/api';
import {
  CHANGE_PASSWORD_FIRST_LOGIN_PATH,
  CHANGE_PASSWORD_MESSAGES,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_CHARACTER_CLASSES,
  PASSWORD_MIN_LENGTH,
  countPasswordCharacterClasses,
  mapChangePasswordError,
  resolvePostLoginPath,
  shouldRedirectToForcedChangePassword,
  submitPasswordChange,
  validateChangePasswordDraft,
} from '@/lib/change-password';
import {
  ChangePasswordCard,
  ChangePasswordStatusCard,
} from '@/components/change-password/change-password-card';
import ChangePasswordPage from '@/app/change-password/page';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
    React.createElement('a', { href, ...rest }, children),
}));

const originalFetch = globalThis.fetch;
const originalMode = process.env.NEXT_PUBLIC_PROTOTYPE_MODE;

const VALID_DRAFT = {
  currentPassword: 'sgx-demo-placeholder',
  newPassword: 'Sgx-New-Pass-2026',
  confirmPassword: 'Sgx-New-Pass-2026',
};

afterEach(() => {
  globalThis.fetch = originalFetch;
  clearAuthSession();
  if (originalMode === undefined) delete process.env.NEXT_PUBLIC_PROTOTYPE_MODE;
  else process.env.NEXT_PUBLIC_PROTOTYPE_MODE = originalMode;
});

beforeEach(() => {
  window.localStorage.clear();
  clearAuthSession();
});

describe('validateChangePasswordDraft 密码策略与字段级校验（P-01 §4）', () => {
  it('合法草稿通过校验', () => {
    expect(validateChangePasswordDraft(VALID_DRAFT)).toEqual({ ok: true });
  });

  it('当前密码 / 新密码 / 确认密码缺失时分别返回字段级错误', () => {
    const missingCurrent = validateChangePasswordDraft({ ...VALID_DRAFT, currentPassword: '' });
    expect(missingCurrent).toEqual({
      ok: false,
      errors: { currentPassword: CHANGE_PASSWORD_MESSAGES.currentRequired },
    });

    const blankCurrent = validateChangePasswordDraft({ ...VALID_DRAFT, currentPassword: '   ' });
    expect(blankCurrent).toEqual({
      ok: false,
      errors: { currentPassword: CHANGE_PASSWORD_MESSAGES.currentRequired },
    });

    const missingNew = validateChangePasswordDraft({ ...VALID_DRAFT, newPassword: '', confirmPassword: '' });
    expect(missingNew.ok).toBe(false);
    if (!missingNew.ok) {
      expect(missingNew.errors.newPassword).toBe(CHANGE_PASSWORD_MESSAGES.newRequired);
      expect(missingNew.errors.confirmPassword).toBe(CHANGE_PASSWORD_MESSAGES.confirmRequired);
    }
  });

  it('新密码长度边界：恰好 12 字符通过、11 字符与超过 64 字符被拒', () => {
    expect(PASSWORD_MIN_LENGTH).toBe(12);
    expect(PASSWORD_MAX_LENGTH).toBe(64);
    const exactlyMin = { ...VALID_DRAFT, newPassword: 'Abcdefgh-123', confirmPassword: 'Abcdefgh-123' };
    expect(exactlyMin.newPassword.length).toBe(12);
    expect(validateChangePasswordDraft(exactlyMin)).toEqual({ ok: true });

    const tooShort = validateChangePasswordDraft({
      ...VALID_DRAFT,
      newPassword: 'Abcdefgh-12',
      confirmPassword: 'Abcdefgh-12',
    });
    expect(tooShort.ok).toBe(false);
    if (!tooShort.ok) expect(tooShort.errors.newPassword).toBe(CHANGE_PASSWORD_MESSAGES.newTooShort);

    const overlong = `${'A'.repeat(40)}b1-${'c'.repeat(30)}`;
    expect(overlong.length).toBeGreaterThan(PASSWORD_MAX_LENGTH);
    const tooLong = validateChangePasswordDraft({ ...VALID_DRAFT, newPassword: overlong, confirmPassword: overlong });
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) expect(tooLong.errors.newPassword).toBe(CHANGE_PASSWORD_MESSAGES.newTooLong);
  });

  it('字符类别统计覆盖大写 / 小写 / 数字 / 符号四类', () => {
    expect(PASSWORD_MIN_CHARACTER_CLASSES).toBe(3);
    expect(countPasswordCharacterClasses('')).toBe(0);
    expect(countPasswordCharacterClasses('abcdefgh')).toBe(1);
    expect(countPasswordCharacterClasses('abcdefgh1234')).toBe(2);
    expect(countPasswordCharacterClasses('Abcdefgh1234')).toBe(3);
    expect(countPasswordCharacterClasses('Abcdefgh-1234')).toBe(4);
  });

  it('不足 3 类字符的新密码被拒（单类与两类）', () => {
    const singleClass = validateChangePasswordDraft({
      ...VALID_DRAFT,
      newPassword: 'aaaaaaaaaaaa',
      confirmPassword: 'aaaaaaaaaaaa',
    });
    expect(singleClass.ok).toBe(false);
    if (!singleClass.ok) expect(singleClass.errors.newPassword).toBe(CHANGE_PASSWORD_MESSAGES.newTooSimple);

    const twoClasses = validateChangePasswordDraft({
      ...VALID_DRAFT,
      newPassword: 'aaaaaaaaaa11',
      confirmPassword: 'aaaaaaaaaa11',
    });
    expect(twoClasses.ok).toBe(false);
    if (!twoClasses.ok) expect(twoClasses.errors.newPassword).toBe(CHANGE_PASSWORD_MESSAGES.newTooSimple);
  });

  it('新密码不得与当前密码相同', () => {
    const same = validateChangePasswordDraft({
      currentPassword: 'Sgx-New-Pass-2026',
      newPassword: 'Sgx-New-Pass-2026',
      confirmPassword: 'Sgx-New-Pass-2026',
    });
    expect(same.ok).toBe(false);
    if (!same.ok) expect(same.errors.newPassword).toBe(CHANGE_PASSWORD_MESSAGES.sameAsCurrent);
  });

  it('确认密码不一致返回确认字段错误', () => {
    const mismatch = validateChangePasswordDraft({ ...VALID_DRAFT, confirmPassword: 'Sgx-New-Pass-2027' });
    expect(mismatch).toEqual({
      ok: false,
      errors: { confirmPassword: CHANGE_PASSWORD_MESSAGES.confirmMismatch },
    });
  });
});

describe('登录后跳转决策与强制改密重定向判定', () => {
  it('mustChangePassword 为 true 时进入首次登录改密页，否则进入工作台', () => {
    expect(resolvePostLoginPath({ mustChangePassword: true })).toBe(CHANGE_PASSWORD_FIRST_LOGIN_PATH);
    expect(CHANGE_PASSWORD_FIRST_LOGIN_PATH).toBe('/change-password?reason=first-login');
    expect(resolvePostLoginPath({ mustChangePassword: false })).toBe('/dashboard');
  });

  it('真实模式强制改密期间除改密页外一律重定向', () => {
    expect(
      shouldRedirectToForcedChangePassword({
        prototypeMode: false,
        mustChangePassword: true,
        pathname: '/dashboard',
      }),
    ).toBe(true);
    expect(
      shouldRedirectToForcedChangePassword({
        prototypeMode: false,
        mustChangePassword: true,
        pathname: '/change-password',
      }),
    ).toBe(false);
    expect(
      shouldRedirectToForcedChangePassword({
        prototypeMode: false,
        mustChangePassword: false,
        pathname: '/dashboard',
      }),
    ).toBe(false);
    expect(
      shouldRedirectToForcedChangePassword({
        prototypeMode: false,
        mustChangePassword: undefined,
        pathname: '/dashboard',
      }),
    ).toBe(false);
    expect(
      shouldRedirectToForcedChangePassword({
        prototypeMode: true,
        mustChangePassword: true,
        pathname: '/dashboard',
      }),
    ).toBe(false);
  });
});

describe('mapChangePasswordError 错误码中文映射（P-01 §6.3）', () => {
  it('当前密码错误固定提示且定位到当前密码字段', () => {
    expect(mapChangePasswordError(new ApiClientError(400, 'AUTH_CURRENT_PASSWORD_INVALID', 'raw'))).toEqual({
      code: 'AUTH_CURRENT_PASSWORD_INVALID',
      text: CHANGE_PASSWORD_MESSAGES.currentInvalid,
      field: 'currentPassword',
    });
  });

  it('密码策略校验失败定位到新密码字段', () => {
    expect(mapChangePasswordError(new ApiClientError(400, 'VALIDATION_ERROR', 'password too short'))).toEqual({
      code: 'VALIDATION_ERROR',
      text: CHANGE_PASSWORD_MESSAGES.validation,
      field: 'newPassword',
    });
  });

  it('会话失效、无权限、冲突、限流与 5xx 均有固定中文兜底', () => {
    expect(mapChangePasswordError(new ApiClientError(401, 'AUTH_SESSION_REVOKED', 'x')).text).toBe(
      CHANGE_PASSWORD_MESSAGES.sessionInvalid,
    );
    expect(mapChangePasswordError(new ApiClientError(401, 'AUTH_TOKEN_EXPIRED', 'x')).text).toBe(
      CHANGE_PASSWORD_MESSAGES.sessionInvalid,
    );
    expect(mapChangePasswordError(new ApiClientError(403, 'AUTH_FORBIDDEN', 'x')).text).toBe(
      CHANGE_PASSWORD_MESSAGES.forbidden,
    );
    expect(mapChangePasswordError(new ApiClientError(409, 'CONFLICT', 'x')).text).toBe(
      CHANGE_PASSWORD_MESSAGES.conflict,
    );
    expect(mapChangePasswordError(new ApiClientError(429, 'RATE_LIMITED', 'x')).text).toBe(
      CHANGE_PASSWORD_MESSAGES.rateLimited,
    );
    expect(mapChangePasswordError(new ApiClientError(500, 'INTERNAL_ERROR', 'x')).text).toBe(
      CHANGE_PASSWORD_MESSAGES.serverBusy,
    );
    expect(mapChangePasswordError(new ApiClientError(400, 'UNKNOWN', '')).text).toBe(
      CHANGE_PASSWORD_MESSAGES.fallback,
    );
  });

  it('网络异常统一提示网络错误', () => {
    expect(mapChangePasswordError(new TypeError('fetch failed'))).toEqual({
      code: null,
      text: CHANGE_PASSWORD_MESSAGES.network,
      field: null,
    });
  });
});

function changePasswordSuccessResponse(): Response {
  return new Response(
    JSON.stringify({
      success: true,
      data: {
        sessionId: 'sess-changed-01',
        accessToken: 'tok-access-new',
        refreshToken: 'tok-refresh-new',
        expiresInSeconds: 900,
        mustChangePassword: false,
        profile: {
          memberId: '测试-勿用-员工-01',
          sessionId: 'sess-changed-01',
          displayName: '测试-勿用-张*',
          accountStatus: 'ACTIVE',
          roles: ['LEASING'],
          projectId: null,
          projectName: null,
          projectScope: { mode: 'ALL_PROJECTS', projectIds: [] },
          permissions: ['room:read'],
          mustChangePassword: false,
        },
      },
      meta: { requestId: 'req-change-1', timestamp: '2026-12-08T00:00:00Z', pagination: null },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function changePasswordErrorResponse(status: number, code: string, message: string): Response {
  return new Response(
    JSON.stringify({
      success: false,
      error: { code, message },
      meta: { requestId: 'req-change-2', timestamp: '2026-12-08T00:00:00Z', pagination: null },
    }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('submitPasswordChange 对齐 P-01 §6.2 接口契约', () => {
  it('携带当前会话调用改密接口，成功后用新令牌重建会话并返回新 profile', async () => {
    startAuthSession('sess-old-01', 'tok-access-old', 'tok-refresh-old');
    const fetchMock = vi.fn().mockResolvedValue(changePasswordSuccessResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const profile = await submitPasswordChange({
      currentPassword: 'sgx-demo-placeholder',
      newPassword: 'Sgx-New-Pass-2026',
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/auth/change-password');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer tok-access-old');
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBeUndefined();
    expect(JSON.parse(String(init.body))).toEqual({
      currentPassword: 'sgx-demo-placeholder',
      newPassword: 'Sgx-New-Pass-2026',
    });

    expect(getBoundSessionId()).toBe('sess-changed-01');
    expect(getStoredTokens()).toEqual({ accessToken: 'tok-access-new', refreshToken: 'tok-refresh-new' });
    expect(profile).toMatchObject({
      memberId: '测试-勿用-员工-01',
      displayName: '测试-勿用-张*',
      mustChangePassword: false,
    });
  });

  it('当前密码错误时抛出 ApiClientError，不重建会话且映射为固定提示', async () => {
    startAuthSession('sess-old-02', 'tok-access-old-2', 'tok-refresh-old-2');
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(changePasswordErrorResponse(400, 'AUTH_CURRENT_PASSWORD_INVALID', '当前密码不正确')) as unknown as typeof fetch;

    const error = await submitPasswordChange({
      currentPassword: 'wrong-password',
      newPassword: 'Sgx-New-Pass-2026',
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiClientError);
    expect(error).toMatchObject({ status: 400, code: 'AUTH_CURRENT_PASSWORD_INVALID' });
    expect(mapChangePasswordError(error)).toMatchObject({
      text: CHANGE_PASSWORD_MESSAGES.currentInvalid,
      field: 'currentPassword',
    });
    expect(getBoundSessionId()).toBe('sess-old-02');
    expect(getStoredTokens()).toEqual({ accessToken: 'tok-access-old-2', refreshToken: 'tok-refresh-old-2' });
  });
});

describe('改密页静态渲染契约', () => {
  it('默认渲染三个密码字段、密码策略说明与提交按钮', () => {
    const html = renderToStaticMarkup(React.createElement(ChangePasswordCard, {}));

    expect(html.includes('data-testid="change-password-form"')).toBe(true);
    expect(html.includes('data-testid="change-password-current"')).toBe(true);
    expect(html.includes('data-testid="change-password-new"')).toBe(true);
    expect(html.includes('data-testid="change-password-confirm"')).toBe(true);
    expect(html.includes('data-testid="change-password-submit"')).toBe(true);
    expect(html.includes('修改密码')).toBe(true);
    expect(html.includes('当前密码')).toBe(true);
    expect(html.includes('确认新密码')).toBe(true);
    expect(html.includes('12 个字符')).toBe(true);
    expect(html.includes('data-testid="change-password-first-login-hint"')).toBe(false);
    expect(html.includes('data-testid="change-password-success"')).toBe(false);
  });

  it('reason=first-login 时展示首次登录提示与不可返回工作台', () => {
    const html = renderToStaticMarkup(
      React.createElement(ChangePasswordCard, { reason: 'first-login' }),
    );

    expect(html.includes('data-testid="change-password-first-login-hint"')).toBe(true);
    expect(html.includes('首次登录请先修改初始密码')).toBe(true);
    expect(html.includes('data-testid="change-password-back"')).toBe(false);
  });

  it('字段错误、表单错误与提交中状态分别渲染', () => {
    const html = renderToStaticMarkup(
      React.createElement(ChangePasswordCard, {
        currentPassword: 'x',
        errors: { currentPassword: CHANGE_PASSWORD_MESSAGES.currentInvalid },
        formError: CHANGE_PASSWORD_MESSAGES.serverBusy,
        submitting: true,
      }),
    );

    expect(html.includes('data-testid="change-password-error-currentPassword"')).toBe(true);
    expect(html.includes(CHANGE_PASSWORD_MESSAGES.currentInvalid)).toBe(true);
    expect(html.includes('data-testid="change-password-form-error"')).toBe(true);
    expect(html.includes(CHANGE_PASSWORD_MESSAGES.serverBusy)).toBe(true);
    expect(html.includes('正在修改密码')).toBe(true);
    expect(html.includes('disabled')).toBe(true);
  });

  it('提交成功后展示成功态并提示正在进入工作台', () => {
    const html = renderToStaticMarkup(React.createElement(ChangePasswordCard, { success: true }));

    expect(html.includes('data-testid="change-password-success"')).toBe(true);
    expect(html.includes('密码修改成功')).toBe(true);
    expect(html.includes('正在进入工作台')).toBe(true);
    expect(html.includes('data-testid="change-password-form"')).toBe(false);
  });

  it('状态卡片承载服务端首屏与原型模式提示', () => {
    const checking = renderToStaticMarkup(
      React.createElement(ChangePasswordStatusCard, {
        testId: 'change-password-checking',
        title: '正在校验登录状态…',
        description: '请稍候',
      }),
    );
    expect(checking.includes('data-testid="change-password-checking"')).toBe(true);
    expect(checking.includes('正在校验登录状态…')).toBe(true);

    const prototype = renderToStaticMarkup(
      React.createElement(ChangePasswordCard, { prototypeMode: true }),
    );
    expect(prototype.includes('data-testid="change-password-prototype-notice"')).toBe(true);
    expect(prototype.includes('原型演示环境无需修改密码')).toBe(true);
    expect(prototype.includes('data-testid="change-password-form"')).toBe(false);
  });

  it('服务端首屏只渲染稳定占位，不在挂载前渲染表单（避免 hydration 不一致）', () => {
    process.env.NEXT_PUBLIC_PROTOTYPE_MODE = 'false';
    const html = renderToStaticMarkup(React.createElement(ChangePasswordPage));

    expect(html.includes('data-testid="change-password-checking"')).toBe(true);
    expect(html.includes('data-testid="change-password-form"')).toBe(false);
  });
});