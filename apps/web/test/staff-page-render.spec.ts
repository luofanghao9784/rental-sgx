import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const authState = vi.hoisted(() => ({
  prototype: true,
  profile: null as null | {
    memberId: string;
    displayName: string;
    projectId: string | null;
    projectName: string | null;
    permissions: string[];
    roles: string[];
  },
}));

vi.mock('@/components/auth-provider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/auth-provider')>();
  return {
    ...actual,
    isPrototypeMode: () => authState.prototype,
    useAuth: () => ({
      profile: authState.profile,
      status: authState.profile ? 'authenticated' : 'anonymous',
      signOut: () => {},
    }),
  };
});

import StaffPage from '@/app/settings/staff/page';
import { StaffPageView } from '@/components/staff/staff-admin-view';
import { setRole } from '@/prototype/store';

const originalMode = process.env.NEXT_PUBLIC_PROTOTYPE_MODE;

function createButtonTag(html: string): string {
  return html.match(/<button[^>]*data-testid="staff-create-button"[^>]*>/)?.[0] ?? '';
}

/** 只认真正的 disabled 属性，避开 className 里的 disabled:opacity-50。 */
function isButtonDisabled(tag: string): boolean {
  return /\sdisabled(?:=|\s|>)/.test(tag);
}

describe('员工与权限页：原型模式与权限静态渲染契约', () => {
  afterEach(() => {
    authState.prototype = true;
    authState.profile = null;
    setRole('LEASING');
    if (originalMode === undefined) delete process.env.NEXT_PUBLIC_PROTOTYPE_MODE;
    else process.env.NEXT_PUBLIC_PROTOTYPE_MODE = originalMode;
  });

  it('原型模式展示 NoticeBar 并禁用写操作按钮', () => {
    const html = renderToStaticMarkup(
      React.createElement(StaffPageView, {
        prototypeMode: true,
        roleCodes: ['REGIONAL_MANAGER'],
        projectOptions: [{ value: 'proj-1', label: '测试-勿用-时光序项目' }],
      }),
    );

    expect(html.includes('data-testid="staff-page"')).toBe(true);
    expect(html.includes('data-testid="staff-prototype-notice"')).toBe(true);
    expect(html.includes('原型模式：员工管理需要真实后端')).toBe(true);
    expect(createButtonTag(html)).toContain('data-testid="staff-create-button"');
    expect(isButtonDisabled(createButtonTag(html))).toBe(true);
    expect(html.includes('data-testid="staff-access-denied"')).toBe(false);
  });

  it('非区域经理角色展示禁用说明，且不渲染员工列表与写操作', () => {
    const html = renderToStaticMarkup(
      React.createElement(StaffPageView, {
        prototypeMode: false,
        roleCodes: ['LEASING', 'FINANCE'],
      }),
    );

    expect(html.includes('data-testid="staff-access-denied"')).toBe(true);
    expect(html.includes('仅「分管 / 区域经理」可管理员工与权限')).toBe(true);
    expect(html.includes('data-testid="staff-list-loading"')).toBe(false);
    expect(html).not.toMatch(/data-testid="staff-create-button"/);
  });

  it('区域经理在真实模式看到列表加载态与可用写操作入口', () => {
    const html = renderToStaticMarkup(
      React.createElement(StaffPageView, {
        prototypeMode: false,
        roleCodes: ['REGIONAL_MANAGER'],
      }),
    );

    expect(html.includes('员工与权限')).toBe(true);
    expect(createButtonTag(html)).toContain('data-testid="staff-create-button"');
    expect(isButtonDisabled(createButtonTag(html))).toBe(false);
    expect(html.includes('data-testid="staff-list-loading"')).toBe(true);
    expect(html.includes('data-testid="staff-status-filter"')).toBe(true);
    expect(html).not.toMatch(/data-testid="staff-access-denied"/);
  });

  it('页面默认导出按原型模式与登录角色接线：原型展示提示，普通角色被禁用', () => {
    process.env.NEXT_PUBLIC_PROTOTYPE_MODE = 'true';
    authState.prototype = true;
    authState.profile = null;
    setRole('REGIONAL_MANAGER');
    const prototypeHtml = renderToStaticMarkup(React.createElement(StaffPage));
    expect(prototypeHtml.includes('data-testid="staff-prototype-notice"')).toBe(true);

    process.env.NEXT_PUBLIC_PROTOTYPE_MODE = 'false';
    authState.prototype = false;
    authState.profile = {
      memberId: 'staff-1',
      displayName: '测试-勿用-租赁专员',
      projectId: 'proj-1',
      projectName: '测试-勿用-时光序项目',
      permissions: [],
      roles: ['LEASING'],
    };
    const deniedHtml = renderToStaticMarkup(React.createElement(StaffPage));
    expect(deniedHtml.includes('data-testid="staff-access-denied"')).toBe(true);
    expect(deniedHtml.includes('仅「分管 / 区域经理」可管理员工与权限')).toBe(true);
  });
});