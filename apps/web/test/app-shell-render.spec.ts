/**
 * Issue #403：外壳（AppShell）真实模式首屏 chrome 隐藏与 hydration 稳定占位。
 *
 * 依据：P-01 §9.2 ⑫ 与 #403 验收——真实模式隐藏「基准今天」「重置演示」等原型控件，
 * 服务端首屏输出稳定的 loading 占位（消除 React #418）；原型模式保持原行为。
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from '@/components/app-shell';
import { AuthProvider } from '@/components/auth-provider';
import { WorkspaceTabsProvider } from '@/components/workspace-tabs-provider';
import { clearAuthSession } from '@/lib/api';

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
    React.createElement('a', { href, ...rest }, children),
}));

const originalMode = process.env.NEXT_PUBLIC_PROTOTYPE_MODE;

afterEach(() => {
  if (originalMode === undefined) delete process.env.NEXT_PUBLIC_PROTOTYPE_MODE;
  else process.env.NEXT_PUBLIC_PROTOTYPE_MODE = originalMode;
  clearAuthSession();
  window.localStorage.clear();
});

function renderShell(): string {
  return renderToStaticMarkup(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        WorkspaceTabsProvider,
        null,
        React.createElement(AppShell, null, React.createElement('div', { 'data-testid': 'page-content' }, '内容')),
      ),
    ),
  );
}

describe('真实模式首屏外壳 chrome（#403）', () => {
  it('真实模式隐藏「基准今天」「重置演示」与原型角色链接，首屏输出稳定 loading 占位', () => {
    process.env.NEXT_PUBLIC_PROTOTYPE_MODE = 'false';
    const html = renderShell();

    expect(html.includes('data-testid="prototype-today"')).toBe(false);
    expect(html.includes('data-testid="app-shell-reset"')).toBe(false);
    expect(html.includes('data-testid="app-shell-role"')).toBe(false);
    expect(html.includes('原型 · 测试-勿用')).toBe(false);
    expect(html.includes('原型版本')).toBe(false);
    // 服务端与客户端 hydration 首屏一致：一律渲染稳定 loading 占位，而不是匿名/未登录卡片。
    expect(html.includes('正在读取登录身份…')).toBe(true);
    expect(html.includes('data-testid="page-content"')).toBe(false);
    // 改密入口等客户端挂载后才出现，首屏不渲染，避免 hydration 不一致。
    expect(html.includes('data-testid="app-shell-change-password"')).toBe(false);
  });

  it('原型模式保持原行为：保留原型控件、原型角色链接并直接渲染页面内容', () => {
    delete process.env.NEXT_PUBLIC_PROTOTYPE_MODE;
    const html = renderShell();

    expect(html.includes('data-testid="prototype-today"')).toBe(true);
    expect(html.includes('data-testid="app-shell-reset"')).toBe(true);
    expect(html.includes('data-testid="app-shell-role"')).toBe(true);
    expect(html.includes('原型版本')).toBe(true);
    expect(html.includes('data-testid="page-content"')).toBe(true);
    expect(html.includes('正在读取登录身份…')).toBe(false);
  });
});