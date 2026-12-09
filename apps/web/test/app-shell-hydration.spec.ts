/**
 * Issue #403：真实模式外壳在客户端挂载后展示真实角色标签与「修改密码」入口。
 *
 * 依据：P-01 §9.2 ⑫ 与 #403 验收——真实模式隐藏原型控件、展示真实角色中文标签，
 * 客户端挂载后 chrome 与原型模式不同（服务端首屏由 app-shell-render.spec.ts 守护）。
 *
 * 说明：本文件只验证 AppShell 外壳 chrome，身份状态通过 mock `useAuth` 固定注入，
 * 不依赖真实网络与 react-query 异步时序；AuthProvider 的真实状态流转由 auth-provider 相关测试覆盖。
 */
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from '@/components/app-shell';
import { WorkspaceTabsProvider } from '@/components/workspace-tabs-provider';

interface ShellProfile {
  memberId: string;
  displayName: string;
  projectId: string | null;
  projectName: string | null;
  permissions: string[];
  roles?: string[];
  mustChangePassword?: boolean;
}

const authState = vi.hoisted(() => ({
  profile: null as ShellProfile | null,
  status: 'loading' as 'loading' | 'authenticated' | 'anonymous',
  prototypeMode: false,
  signOut: {} as () => void,
}));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ profile: authState.profile, status: authState.status, signOut: authState.signOut }),
  isPrototypeMode: () => authState.prototypeMode,
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(''),
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
    React.createElement('a', { href, ...rest }, children),
}));

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function renderShell(): string {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(
      React.createElement(
        WorkspaceTabsProvider,
        null,
        React.createElement(
          AppShell,
          null,
          React.createElement('div', { 'data-testid': 'page-content' }, '内容'),
        ),
      ),
    );
  });
  return container.innerHTML;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // jsdom 未实现滚动 API，外壳挂载时会调用 main.scrollTo。
  HTMLElement.prototype.scrollTo = vi.fn() as unknown as typeof HTMLElement.prototype.scrollTo;
  HTMLElement.prototype.scrollIntoView = vi.fn() as unknown as typeof HTMLElement.prototype.scrollIntoView;
  authState.profile = null;
  authState.status = 'authenticated';
  authState.prototypeMode = false;
  authState.signOut = vi.fn();
});

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
  }
  container?.remove();
  root = null;
  container = null;
  vi.clearAllMocks();
});

describe('真实模式客户端挂载后的外壳 chrome（#403）', () => {
  it('挂载后展示真实角色中文标签与「修改密码」入口，隐藏原型控件并保留成员与退出', () => {
    authState.profile = {
      memberId: '测试-勿用-成员-403',
      displayName: '测试-勿用-王五',
      projectId: '测试-勿用-项目-001',
      projectName: '测试-勿用-时光序项目',
      permissions: ['staff:read'],
      roles: ['FINANCE', 'LEASING'],
      mustChangePassword: false,
    };
    authState.status = 'authenticated';

    const html = renderShell();

    expect(html.includes('data-testid="app-shell-real-role"')).toBe(true);
    expect(html.includes('财务 / 租赁专员')).toBe(true);
    expect(html.includes('data-testid="app-shell-change-password"')).toBe(true);
    expect(html.includes('修改密码')).toBe(true);
    expect(html.includes('data-testid="app-shell-member"')).toBe(true);
    expect(html.includes('退出')).toBe(true);
    expect(html.includes('data-testid="page-content"')).toBe(true);
    // 真实模式不展示原型控件。
    expect(html.includes('data-testid="prototype-today"')).toBe(false);
    expect(html.includes('data-testid="app-shell-reset"')).toBe(false);
    expect(html.includes('原型版本')).toBe(false);
  });

  it('角色映射缺失时回退「内部员工」，不因未知 code 崩溃', () => {
    authState.profile = {
      memberId: '测试-勿用-成员-403',
      displayName: '测试-勿用-王五',
      projectId: null,
      projectName: null,
      permissions: [],
      roles: [],
      mustChangePassword: false,
    };

    const html = renderShell();

    expect(html.includes('data-testid="app-shell-real-role"')).toBe(true);
    expect(html.includes('内部员工')).toBe(true);
  });

  it('原型模式挂载后保持原有原型控件与角色链接，不展示真实角色标签', () => {
    authState.prototypeMode = true;
    authState.status = 'authenticated';

    const html = renderShell();

    expect(html.includes('data-testid="prototype-today"')).toBe(true);
    expect(html.includes('data-testid="app-shell-reset"')).toBe(true);
    expect(html.includes('data-testid="app-shell-role"')).toBe(true);
    expect(html.includes('原型版本')).toBe(true);
    expect(html.includes('data-testid="app-shell-real-role"')).toBe(false);
    expect(html.includes('data-testid="app-shell-change-password"')).toBe(false);
  });
});