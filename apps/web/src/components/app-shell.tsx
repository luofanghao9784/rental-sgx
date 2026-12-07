'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Building2,
  FileText,
  LayoutDashboard,
  LogOut,
  Receipt,
  Settings,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from './auth-provider';
import { useWorkspaceTabs } from './workspace-tabs-provider';

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

/** 时光序四个业务模块 + 工作台 + 规则设置。 */
const NAV_ITEMS: NavItem[] = [
  { href: '/dashboard', label: '工作台', icon: LayoutDashboard },
  { href: '/rooms', label: '房源管理', icon: Building2 },
  { href: '/contracts', label: '合同管理', icon: FileText },
  { href: '/bills', label: '账单管理', icon: Receipt },
  { href: '/tenants', label: '租客管理', icon: Users },
  { href: '/settings', label: '规则设置', icon: Settings },
];

function isActive(pathname: string, href: string): boolean {
  if (href === '/dashboard') return pathname === '/dashboard';
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * 工作区外壳：左侧导航 + 顶栏（当前成员）+ 多页签 + 内容区。
 *
 * 项目切换器不在这里取数：原型阶段是 mock 数据，由各页面在自己的工具栏里
 * 渲染受控的 `ProjectSwitcher`。外壳只负责不依赖业务数据的部分。
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { profile, status, signOut } = useAuth();
  const { tabs, activeKey, openTab, closeTab } = useWorkspaceTabs();

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="mw-glass-header sticky top-0 z-30 flex h-[62px] shrink-0 items-center justify-between gap-4 px-5">
        <div className="flex items-center gap-3">
          <span className="text-[15px] font-semibold tracking-tight text-[#191b2e]">
            时光序保租房
          </span>
          <span className="hidden text-[11px] text-[#8b8fa3] sm:inline">管理系统</span>
        </div>
        <div className="flex items-center gap-3">
          {profile ? (
            <span className="text-[12px] text-[#4f5368]" data-testid="app-shell-member">
              {profile.displayName}
            </span>
          ) : (
            <span className="text-[12px] text-[#8b8fa3]" data-testid="app-shell-anonymous">
              未登录
            </span>
          )}
          {profile && (
            <button
              type="button"
              onClick={signOut}
              aria-label="退出登录"
              className="mw-btn mw-btn-outline"
            >
              <LogOut className="h-3.5 w-3.5" />
              退出
            </button>
          )}
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <nav
          aria-label="主导航"
          className="mw-glass-rail hidden w-[188px] shrink-0 flex-col gap-1 p-3 md:flex"
        >
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = isActive(pathname, item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={(event) => {
                  event.preventDefault();
                  openTab(item.href, item.label);
                }}
                aria-current={active ? 'page' : undefined}
                className={`flex items-center gap-2 rounded-[9px] px-2.5 py-2 text-[12.5px] transition-colors ${
                  active
                    ? 'bg-[#e4eeff] font-semibold text-[#185bb1]'
                    : 'text-[#4f5368] hover:bg-white/70 hover:text-[#191b2e]'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {item.label}
              </Link>
            );
          })}
        </nav>

        <div className="flex min-w-0 flex-1 flex-col">
          <div
            className="mw-no-scrollbar flex h-[38px] shrink-0 items-center gap-1 overflow-x-auto border-b border-[#dce4ec]/70 px-4"
            role="tablist"
            aria-label="已打开的页面"
          >
            {tabs.map((tab) => (
              <div key={tab.key} className="flex items-center">
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab.key === activeKey}
                  onClick={() => openTab(tab.href)}
                  className={`mw-tab-item ${tab.key === activeKey ? 'mw-tab-item-active' : ''}`}
                >
                  {tab.title}
                </button>
                {!tab.system && (
                  <button
                    type="button"
                    aria-label={`关闭 ${tab.title}`}
                    onClick={() => closeTab(tab.key)}
                    className="-ml-1 rounded p-0.5 text-[#8b8fa3] hover:bg-[#eef4ff] hover:text-[#191b2e]"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            ))}
          </div>

          <main className="mw-page-enter min-h-0 flex-1 p-4">
            {status === 'authenticated' ? (
              children
            ) : status === 'loading' ? (
              <p className="text-[12px] text-[#8b8fa3]">正在读取登录身份…</p>
            ) : (
              <div className="mw-card mx-auto mt-16 max-w-md p-6 text-center">
                <p className="text-[14px] font-semibold text-[#191b2e]">尚未登录</p>
                <p className="mt-2 text-[12px] text-[#4f5368]">
                  原型阶段默认使用「测试-勿用」身份；接入真实登录后请把{' '}
                  <code>NEXT_PUBLIC_PROTOTYPE_MODE</code> 置为 <code>false</code>。
                </p>
              </div>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}
