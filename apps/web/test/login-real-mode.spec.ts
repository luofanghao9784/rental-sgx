/**
 * Issue #165 真实登录收口：错误码中文提示映射、忘记密码管理员重置说明、双模式入口显隐。
 *
 * 依据：P-01 Spec §6.1 / §6.3（登录错误码与前端提示契约）与 #288 决策
 * （2026-12-09：员工账号仅管理员建档、忘记密码走管理员重置、不提供自助找回）。
 * 测试只增不减；本文件只新增断言，不修改既有用例。
 */
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LoginPage from '@/app/login/page';
import { LoginForgotPasswordDialog } from '@/components/login-forgot-password-dialog';
import { ApiClientError, clearAuthSession, getBoundSessionId } from '@/lib/api';
import {
  LOGIN_FORGOT_PASSWORD_NOTICE,
  LOGIN_NETWORK_ERROR_MESSAGE,
  mapLoginError,
} from '@/lib/login-page-state';

const pushMock = vi.hoisted(() => vi.fn());

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}));

const originalMode = process.env.NEXT_PUBLIC_PROTOTYPE_MODE;
const originalFetch = globalThis.fetch;

afterEach(() => {
  if (originalMode === undefined) delete process.env.NEXT_PUBLIC_PROTOTYPE_MODE;
  else process.env.NEXT_PUBLIC_PROTOTYPE_MODE = originalMode;
  globalThis.fetch = originalFetch;
  clearAuthSession();
  pushMock.mockClear();
  document.body.innerHTML = '';
});

function loginSuccessResponse(): Response {
  return new Response(
    JSON.stringify({
      success: true,
      data: {
        sessionId: 'sess-real-01',
        accessToken: 'tok-access-real',
        refreshToken: 'tok-refresh-real',
        expiresInSeconds: 900,
      },
      meta: { requestId: 'req-login-1', timestamp: '2026-12-08T00:00:00Z', pagination: null },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function loginErrorResponse(status: number, code: string, message: string): Response {
  return new Response(
    JSON.stringify({
      success: false,
      error: { code, message },
      meta: { requestId: 'req-login-2', timestamp: '2026-12-08T00:00:00Z', pagination: null },
    }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );
}

async function mountLoginPage(): Promise<{ container: HTMLDivElement; root: ReturnType<typeof createRoot> }> {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(React.createElement(LoginPage));
  });
  return { container, root };
}

async function fillCredentials(container: HTMLElement, account: string, password: string): Promise<void> {
  const setValue = (input: HTMLInputElement | null, value: string) => {
    expect(input).not.toBeNull();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input!.dispatchEvent(new Event('input', { bubbles: true }));
  };
  await act(async () => {
    setValue(container.querySelector('#loginAccount'), account);
    setValue(container.querySelector('#loginPassword'), password);
  });
}

async function clickSubmit(container: HTMLElement): Promise<void> {
  const submit = container.querySelector('[data-testid="login-submit"]');
  expect(submit).not.toBeNull();
  await act(async () => {
    submit!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
}

async function flushAsyncWork(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('真实登录错误码提示映射（P-01 §6.3）', () => {
  it.each<[string, number, string]>([
    ['AUTH_INVALID_CREDENTIALS', 401, '账号或密码错误，请重新输入。'],
    ['AUTH_ACCOUNT_INACTIVE', 401, '账号已停用或离职，请联系管理员。'],
    ['AUTH_ACCOUNT_DISABLED', 401, '账号已停用或离职，请联系管理员。'],
    ['AUTH_ACCOUNT_RESIGNED', 401, '账号已停用或离职，请联系管理员。'],
    ['AUTH_UNAUTHORIZED', 401, '登录状态已失效，请重新登录。'],
    ['AUTH_TOKEN_EXPIRED', 401, '登录状态已失效，请重新登录。'],
    ['AUTH_SESSION_REVOKED', 401, '登录状态已失效，请重新登录。'],
  ])('%s 映射为固定中文提示', (code, status, text) => {
    expect(mapLoginError(new ApiClientError(status, code, '服务端原始说明'))).toEqual({ code, text });
  });

  it('400 / 409 / 429 / 5xx 与未知错误码均有兜底提示', () => {
    expect(mapLoginError(new ApiClientError(400, 'VALIDATION_ERROR', 'password too short')).text).toBe(
      '提交信息有误，请检查后重试。',
    );
    expect(mapLoginError(new ApiClientError(409, 'CONFLICT', 'conflict')).text).toBe('操作冲突，请稍后重试。');
    expect(mapLoginError(new ApiClientError(429, 'RATE_LIMITED', 'slow down')).text).toBe(
      '尝试次数过多，请稍后重试。',
    );
    expect(mapLoginError(new ApiClientError(500, 'INTERNAL_ERROR', 'boom')).text).toBe(
      '服务器繁忙，请稍后重试。',
    );
    expect(mapLoginError(new ApiClientError(403, 'AUTH_FORBIDDEN', '无权限访问')).text).toBe('无权限访问');
    expect(mapLoginError(new ApiClientError(418, 'UNKNOWN', '')).text).toBe('登录失败，请稍后重试。');
  });

  it('网络异常与非 ApiClientError 统一提示网络错误', () => {
    expect(mapLoginError(new TypeError('fetch failed'))).toEqual({
      code: null,
      text: LOGIN_NETWORK_ERROR_MESSAGE,
    });
    expect(mapLoginError('unexpected')).toEqual({ code: null, text: LOGIN_NETWORK_ERROR_MESSAGE });
  });
});

describe('忘记密码管理员重置说明（#288 决策）', () => {
  it('说明文案采用管理员重置口径且明确不提供自助找回', () => {
    expect(LOGIN_FORGOT_PASSWORD_NOTICE).toContain('区域经理');
    expect(LOGIN_FORGOT_PASSWORD_NOTICE).toContain('重置密码');
    expect(LOGIN_FORGOT_PASSWORD_NOTICE).toContain('不提供自助找回');
    expect(LOGIN_FORGOT_PASSWORD_NOTICE).not.toContain('短信');
    expect(LOGIN_FORGOT_PASSWORD_NOTICE).not.toContain('邮件');
  });

  it('弹窗打开时渲染 role=dialog 与说明文案，关闭时不渲染', () => {
    const open = renderToStaticMarkup(
      React.createElement(LoginForgotPasswordDialog, { open: true, onClose: () => undefined }),
    );
    expect(open.includes('data-testid="login-forgot-password-dialog"')).toBe(true);
    expect(open.includes('role="dialog"')).toBe(true);
    expect(open.includes('aria-modal="true"')).toBe(true);
    expect(open.includes('忘记密码请联系管理员重置')).toBe(true);
    expect(open.includes(LOGIN_FORGOT_PASSWORD_NOTICE)).toBe(true);
    expect(open.includes('data-testid="login-forgot-password-close"')).toBe(true);

    const closed = renderToStaticMarkup(
      React.createElement(LoginForgotPasswordDialog, { open: false, onClose: () => undefined }),
    );
    expect(closed).toBe('');
  });
});

describe('登录页双模式入口显隐', () => {
  it('两种模式都保留「忘记密码？」入口；真实模式隐藏原型角色切换', () => {
    delete process.env.NEXT_PUBLIC_PROTOTYPE_MODE;
    const prototypeHtml = renderToStaticMarkup(React.createElement(LoginPage));
    expect(prototypeHtml.includes('data-testid="login-forgot-password"')).toBe(true);
    expect(prototypeHtml.includes('忘记密码？')).toBe(true);
    expect(prototypeHtml.includes('data-testid="login-switch-roles"')).toBe(true);

    process.env.NEXT_PUBLIC_PROTOTYPE_MODE = 'false';
    const realHtml = renderToStaticMarkup(React.createElement(LoginPage));
    expect(realHtml.includes('data-testid="login-forgot-password"')).toBe(true);
    expect(realHtml.includes('data-testid="login-switch-roles"')).toBe(false);
    expect(realHtml.includes('选择演示角色')).toBe(false);
  });
});

describe('忘记密码弹窗交互', () => {
  it('点击入口打开说明弹窗，点击「我知道了」收起', async () => {
    process.env.NEXT_PUBLIC_PROTOTYPE_MODE = 'false';
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(React.createElement(LoginPage));
    });
    expect(container.querySelector('[data-testid="login-forgot-password-dialog"]')).toBeNull();

    const trigger = container.querySelector('[data-testid="login-forgot-password"]');
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    const dialog = container.querySelector('[data-testid="login-forgot-password-dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain(LOGIN_FORGOT_PASSWORD_NOTICE);

    const close = container.querySelector('[data-testid="login-forgot-password-close"]');
    await act(async () => {
      close!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelector('[data-testid="login-forgot-password-dialog"]')).toBeNull();

    await act(async () => {
      root.unmount();
    });
  });
});
describe('真实模式账号密码表单提交（#165）', () => {
  it('提交中禁用按钮并显示验证文案，成功后写入会话并跳转 /dashboard', async () => {
    process.env.NEXT_PUBLIC_PROTOTYPE_MODE = 'false';
    let resolveLogin!: (response: Response) => void;
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
    fetchMock.mockImplementation(
      () => new Promise<Response>((resolve) => { resolveLogin = resolve; }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { container, root } = await mountLoginPage();
    await fillCredentials(container, '测试-勿用-员工01', 'sgx-demo-placeholder');
    await clickSubmit(container);

    const submit = container.querySelector('[data-testid="login-submit"]') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(submit.textContent).toContain('正在验证身份');

    await act(async () => {
      resolveLogin(loginSuccessResponse());
    });
    await flushAsyncWork();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/auth/login');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      username: '测试-勿用-员工01',
      password: 'sgx-demo-placeholder',
    });
    expect(getBoundSessionId()).toBe('sess-real-01');
    expect(pushMock).toHaveBeenCalledWith('/dashboard');

    await act(async () => {
      root.unmount();
    });
  });

  it('密码错误时展示固定中文提示、不跳转且恢复可提交', async () => {
    process.env.NEXT_PUBLIC_PROTOTYPE_MODE = 'false';
    globalThis.fetch = vi.fn().mockResolvedValue(
      loginErrorResponse(401, 'AUTH_INVALID_CREDENTIALS', '账号或密码错误'),
    ) as unknown as typeof fetch;

    const { container, root } = await mountLoginPage();
    await fillCredentials(container, '测试-勿用-员工01', 'wrong-password');
    await clickSubmit(container);
    await flushAsyncWork();

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('账号或密码错误，请重新输入。');
    expect(pushMock).not.toHaveBeenCalled();
    const submit = container.querySelector('[data-testid="login-submit"]') as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    expect(submit.textContent).toContain('进入工作台');

    await act(async () => {
      root.unmount();
    });
  });

  it('网络异常时展示网络错误提示且不跳转', async () => {
    process.env.NEXT_PUBLIC_PROTOTYPE_MODE = 'false';
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('fetch failed')) as unknown as typeof fetch;

    const { container, root } = await mountLoginPage();
    await fillCredentials(container, '测试-勿用-员工01', 'sgx-demo-placeholder');
    await clickSubmit(container);
    await flushAsyncWork();

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(LOGIN_NETWORK_ERROR_MESSAGE);
    expect(pushMock).not.toHaveBeenCalled();

    await act(async () => {
      root.unmount();
    });
  });

  it('mustChangePassword=true 时跳转 /change-password?reason=first-login 且不清会话（#402）', async () => {
    process.env.NEXT_PUBLIC_PROTOTYPE_MODE = 'false';
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            sessionId: 'sess-real-must-change',
            accessToken: 'tok-access-must-change',
            refreshToken: 'tok-refresh-must-change',
            expiresInSeconds: 900,
            mustChangePassword: true,
          },
          meta: { requestId: 'req-login-3', timestamp: '2026-12-08T00:00:00Z', pagination: null },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ) as unknown as typeof fetch;

    const { container, root } = await mountLoginPage();
    await fillCredentials(container, '测试-勿用-员工03', 'sgx-demo-placeholder');
    await clickSubmit(container);
    await flushAsyncWork();

    expect(pushMock).toHaveBeenCalledWith('/change-password?reason=first-login');
    expect(pushMock).not.toHaveBeenCalledWith('/dashboard');
    expect(getBoundSessionId()).toBe('sess-real-must-change');

    await act(async () => {
      root.unmount();
    });
  });
});
