'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  BarChart3,
  Building2,
  Calendar,
  ClipboardCheck,
  DoorOpen,
  Eye,
  FileStack,
  FileText,
  FolderKanban,
  Gauge,
  LayoutDashboard,
  LogOut,
  Receipt,
  RotateCcw,
  Settings,
  Smartphone,
  UserCog,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { isDateStr } from '@/prototype/date';
import { roleName } from '@/prototype/role';
import { resetDemo, setToday, usePrototypeState } from '@/prototype/store';
import { useAuth } from './auth-provider';
import { useWorkspaceTabs } from './workspace-tabs-provider';

interface NavEntry {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  disabled?: boolean;
  disabledReason?: string;
}

interface NavGroup {
  title: string;
  items: NavEntry[];
}

/** 需求基线 §2.5 的 21 个路由 + 本轮明确灰置的入口。 */
const NAV_GROUPS: NavGroup[] = [
  {
    title: '概览',
    items: [{ href: '/dashboard', label: '工作台', icon: LayoutDashboard }],
  },
  {
    title: '房源',
    items: [
      { href: '/rooms', label: '房态总览', icon: Building2 },
      { href: '/rooms/list', label: '房源档案', icon: FolderKanban },
      { href: '/projects', label: '项目与楼栋', icon: FolderKanban },
    ],
  },
  {
    title: '租客',
    items: [
      { href: '/tenants', label: '租客档案', icon: Users },
      { href: '/tenants/new', label: '租客登记', icon: UserCog },
    ],
  },
  {
    title: '合同',
    items: [
      { href: '/contracts', label: '合同管理', icon: FileText },
      { href: '/contracts/new', label: '新签合同', icon: FileText },
    ],
  },
  {
    title: '账单',
    items: [
      { href: '/bills', label: '账单管理', icon: Receipt },
      { href: '/finance/arrears', label: '逾期催收', icon: Receipt },
    ],
  },
  {
    title: '退租',
    items: [
      { href: '/checkouts', label: '退租管理', icon: DoorOpen },
      { href: '/checkouts/new', label: '发起退租', icon: DoorOpen },
      { href: '/approvals', label: '审批中心', icon: ClipboardCheck },
    ],
  },
  {
    title: '本轮不做',
    items: [
      { href: '/mobile', label: '租客手机端', icon: Smartphone, disabled: true, disabledReason: 'M1 交付，本轮不做内容' },
      { href: '/client', label: '委托方只读账号', icon: Eye, disabled: true, disabledReason: 'M1 交付，本轮不做内容' },
      { href: '/performance', label: '业绩核算', icon: BarChart3, disabled: true, disabledReason: 'M1 交付，本轮不做内容' },
      { href: '/paper', label: '纸质件领用', icon: FileStack, disabled: true, disabledReason: 'M1 交付，本轮不做内容' },
      { href: '/repairs', label: '报修', icon: Wrench, disabled: true, disabledReason: 'M1 交付，本轮不做内容' },
      { href: '/meters', label: '智能电表管理', icon: Gauge, disabled: true, disabledReason: 'M1 交付，本轮不做内容' },
      { href: '/settings', label: '规则设置', icon: Settings, disabled: true, disabledReason: '规则配置页本轮不做内容' },
    ],
  },
];

function isActive(pathname: string, href: string): boolean {
  if (href === '/dashboard') return pathname === '/dashboard';
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** 同一路由被多个前缀命中时取最长前缀，避免 `/rooms/list` 同时点亮 `/rooms`。 */
function activeHref(pathname: string): string | null {
  let best: string | null = null;
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      if (item.disabled) continue;
      if (!isActive(pathname, item.href)) continue;
      if (best === null || item.href.length > best.length) best = item.href;
    }
  }
  return best;
}

/**
 * 工作区外壳：左侧导航 + 顶栏（当前成员 / 角色 / 基准今天）+ 多页签 + 内容区。
 *
 * `/login` 是角色选择页，不套外壳。
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { profile, status, signOut } = useAuth();
  const { tabs, activeKey, openTab, closeTab } = useWorkspaceTabs();
  const { today, role } = usePrototypeState();
  const current = activeHref(pathname);

  if (pathname.startsWith('/login')) {
    return <div className="mw-workspace-bg min-h-dvh">{children}</div>;
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="mw-glass-header sticky top-0 z-30 flex h-[62px] shrink-0 items-center justify-between gap-4 px-5">
        <div className="flex items-center gap-3">
          <span className="text-[15px] font-semibold tracking-tight text-[#191b2e]">
            时光序保租房
          </span>
          <span className="hidden text-[11px] text-[#8b8fa3] sm:inline">原型 · 测试-勿用</span>
        </div>
        <div className="flex items-center gap-2.5">
          <label className="hidden items-center gap-1.5 text-[12px] text-[#4f5368] lg:flex">
            <Calendar className="h-3.5 w-3.5 text-[#8b8fa3]" />
            基准今天
            <input
              type="date"
              aria-label="基准今天"
              data-testid="prototype-today"
              value={today}
              onChange={(event) => {
                const next = event.target.value;
                if (isDateStr(next)) setToday(next);
              }}
              className="mw-input h-7 w-[136px] px-2 text-[12px]"
            />
          </label>
          <Link href="/login" className="mw-btn mw-btn-outline" data-testid="app-shell-role">
            <UserCog className="h-3.5 w-3.5" />
            {roleName(role)}
          </Link>
          <button
            type="button"
            onClick={resetDemo}
            className="mw-btn mw-btn-outline"
            data-testid="app-shell-reset"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            重置演示
          </button>
          {profile ? (
            <span className="hidden text-[12px] text-[#4f5368] xl:inline" data-testid="app-shell-member">
              {profile.displayName}
            </span>
          ) : (
            <span className="hidden text-[12px] text-[#8b8fa3] xl:inline" data-testid="app-shell-anonymous">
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
          className="mw-glass-rail hidden w-[196px] shrink-0 flex-col gap-3 overflow-y-auto p-3 md:flex"
        >
          {NAV_GROUPS.map((group) => (
            <div key={group.title} className="flex flex-col gap-0.5">
              <span className="px-2.5 pb-1 text-[10.5px] font-medium tracking-wide text-[#8b8fa3]">
                {group.title}
              </span>
              {group.items.map((item) => {
                const Icon = item.icon;
                if (item.disabled) {
                  return (
                    <span
                      key={item.href}
                      title={item.disabledReason}
                      aria-disabled="true"
                      data-testid={`nav-disabled-${item.href.replace(/\//g, '-')}`}
                      className="flex cursor-not-allowed items-center gap-2 rounded-[9px] px-2.5 py-2 text-[12.5px] text-[#b4b8c8]"
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      {item.label}
                    </span>
                  );
                }
                const active = current === item.href;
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
            </div>
          ))}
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
