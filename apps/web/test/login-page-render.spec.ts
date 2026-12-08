import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LoginPage from '@/app/login/page';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

const originalMode = process.env.NEXT_PUBLIC_PROTOTYPE_MODE;

describe('LoginPage 渲染与双模式切换契约', () => {
  afterEach(() => {
    if (originalMode === undefined) delete process.env.NEXT_PUBLIC_PROTOTYPE_MODE;
    else process.env.NEXT_PUBLIC_PROTOTYPE_MODE = originalMode;
  });

  it('原型模式下输出日/夜主题切换、合规文案与原型角色切换入口', () => {
    delete process.env.NEXT_PUBLIC_PROTOTYPE_MODE;
    const html = renderToStaticMarkup(React.createElement(LoginPage));

    expect(html.includes('data-login-theme="day"')).toBe(true);
    expect(html.includes('data-testid="login-theme-day"')).toBe(true);
    expect(html.includes('data-testid="login-theme-night"')).toBe(true);
    expect(html.includes('精密秩序，掌控每一间资产')).toBe(true);
    expect(html.includes('登录内部工作台')).toBe(true);
    expect(html.includes('保持登录状态')).toBe(true);
    expect(html.includes('7 天')).toBe(false);
    expect(html.includes('data-testid="login-switch-roles"')).toBe(true);
    expect(html.includes('切换至原型演示角色')).toBe(true);
  });

  it('真实模式下隐藏原型演示角色切换入口，保留认证主表单', () => {
    process.env.NEXT_PUBLIC_PROTOTYPE_MODE = 'false';
    const html = renderToStaticMarkup(React.createElement(LoginPage));

    expect(html.includes('登录内部工作台')).toBe(true);
    expect(html.includes('保持登录状态')).toBe(true);
    expect(html.includes('data-testid="login-switch-roles"')).toBe(false);
    expect(html.includes('切换至原型演示角色')).toBe(false);
  });
});
