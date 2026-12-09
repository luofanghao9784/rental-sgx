'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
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
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  Receipt,
  RotateCcw,
  Smartphone,
  UserCog,
  Users,
  UsersRound,
  Wrench,
  X,
} from 'lucide-react';
import { isDateStr } from '@/prototype/date';
import { roleName } from '@/prototype/role';
import { resetDemo, setToday, usePrototypeState } from '@/prototype/store';
import { normalizeRoleCodes, resolveStaffAccess, STAFF_SETTINGS_PATH, type StaffAccessDecision } from '@/lib/staff-admin';
import {
  CHANGE_PASSWORD_FIRST_LOGIN_PATH,
  shouldRedirectToForcedChangePassword,
} from '@/lib/change-password';
import {
  resolveInitialAuthStatus,
  resolveRoleLabels,
  resolveShellChrome,
} from '@/lib/app-shell-chrome';
import { isPrototypeMode, useAuth, type AuthProfile } from './auth-provider';
import { NotificationCenterDrawer } from './notification-center-drawer';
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
    title: '设置',
    items: [{ href: STAFF_SETTINGS_PATH, label: '员工与权限', icon: UsersRound }],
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
    ],
  },
];

function isActive(pathname: string, href: string): boolean {
  if (href === '/dashboard') return pathname === '/dashboard';
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** 同一路由被多个前缀命中时取最长前缀，避免 `/rooms/list` 同时点亮 `/rooms`。 */
function activeHref(pathname: string, staffAccess: StaffAccessDecision): string | null {
  let best: string | null = null;
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      if (item.disabled) continue;
      if (item.href === STAFF_SETTINGS_PATH && !staffAccess.allowed) continue;
      if (!isActive(pathname, item.href)) continue;
      if (best === null || item.href.length > best.length) best = item.href;
    }
  }
  return best;
}

function NavList({
  current,
  staffAccess,
  onOpen,
  onNavigate,
}: {
  current: string | null;
  staffAccess: StaffAccessDecision;
  onOpen: (href: string, title?: string) => void;
  onNavigate?: () => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      {NAV_GROUPS.map((group) => (
        <div key={group.title} className="flex flex-col gap-0.5">
          <span className="mw-nav-group-label">{group.title}</span>
          {group.items.map((item) => {
            const Icon = item.icon;
            const lockedByRole = item.href === STAFF_SETTINGS_PATH && !staffAccess.allowed;
            if (item.disabled || lockedByRole) {
              return (
                <span
                  key={item.href}
                  title={lockedByRole ? staffAccess.message ?? undefined : item.disabledReason}
                  aria-disabled="true"
                  data-testid={`nav-disabled-${item.href.replace(/\//g, '-')}`}
                  className="mw-nav-item mw-nav-item-disabled"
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
                  onOpen(item.href, item.label);
                  onNavigate?.();
                }}
                aria-current={active ? 'page' : undefined}
                className={`mw-nav-item ${active ? 'mw-nav-item-active' : ''}`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {item.label}
              </Link>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/**
 * 工作区外壳：左侧导航 + 顶栏（当前成员 / 角色 / 基准今天）+ 多页签 + 内容区。
 *
 * `/login` 是角色选择页，不套外壳。
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { profile, status, signOut } = useAuth();
  const { tabs, activeKey, openTab, closeTab } = useWorkspaceTabs();
  const { today, role } = usePrototypeState();
  const prototypeMode = isPrototypeMode();
  const staffRoleCodes = prototypeMode
    ? [role]
    : normalizeRoleCodes((profile as (AuthProfile & { roles?: unknown }) | null)?.roles);
  const staffAccess = resolveStaffAccess(staffRoleCodes);
  const current = activeHref(pathname, staffAccess);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  // #403：客户端挂载标记。首屏统一输出稳定 loading 占位（服务端与 hydration 一致），
  // 同时真实模式的「修改密码」入口等客户端 chrome 等挂载后再展示。
  const [mounted, setMounted] = useState(false);
  const tabBarRef = useRef<HTMLDivElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    setMobileNavOpen(false);
    mainRef.current?.scrollTo({ top: 0 });
  }, [pathname]);

  // 页签过多时，把当前页签滚进可视区域，避免激活项停在裁切边缘。
  useEffect(() => {
    const activeTab = tabBarRef.current?.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]',
    );
    activeTab?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeKey]);

  // #402：真实模式下首次登录未改密前，除改密页外一律重定向回改密页。
  useEffect(() => {
    if (
      shouldRedirectToForcedChangePassword({
        prototypeMode,
        mustChangePassword: profile?.mustChangePassword,
        pathname,
      })
    ) {
      router.replace(CHANGE_PASSWORD_FIRST_LOGIN_PATH);
    }
  }, [prototypeMode, profile?.mustChangePassword, pathname, router]);

  // #403：真实模式隐藏「基准今天」「重置演示」等原型控件；原型模式行为保持不变。
  const chrome = resolveShellChrome({ prototypeMode, mounted });
  // 真实模式首屏一律输出稳定 loading 占位，避免服务端匿名态与客户端 loading 态不一致（React #418）。
  const shellStatus = prototypeMode ? status : resolveInitialAuthStatus(status, mounted);
  // 真实模式顶栏展示员工真实角色中文标签（映射缺失回退原始 code / 「内部员工」）。
  const realRoleLabels = prototypeMode ? [] : resolveRoleLabels(staffRoleCodes);

  if (pathname.startsWith('/login') || pathname.startsWith('/change-password')) {
    return <div className="mw-workspace-bg min-h-dvh">{children}</div>;
  }

  const memberInitial = profile?.displayName?.slice(0, 1) ?? '未';

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <header className="mw-app-header shrink-0">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            aria-label="打开导航菜单"
            aria-expanded={mobileNavOpen}
            data-testid="app-shell-menu"
            className="mw-btn mw-btn-ghost -ml-1 h-8 w-8 px-0 md:hidden"
          >
            <Menu className="h-[18px] w-[18px]" />
          </button>
          <Link href="/dashboard" className="flex min-w-0 items-center gap-2.5">
            <span className="mw-brand-mark" aria-hidden="true" />
            <span className="flex min-w-0 flex-col leading-none">
              <span className="truncate text-[15.5px] font-semibold tracking-tight text-mw-ink">时光序保租房</span>
              <span className="mt-0.5 hidden text-[11.5px] font-normal tracking-wide text-mw-ink3 sm:block">
                委托运营管理平台
              </span>
            </span>
          </Link>
          {prototypeMode ? (
            <span className="mw-env-tag hidden sm:inline-flex">原型 · 测试-勿用</span>
          ) : (
            mounted && (
              <span className="mw-env-tag hidden sm:inline-flex" data-testid="app-shell-real-role">
                {realRoleLabels.join(' / ')}
              </span>
            )
          )}
        </div>

        <div className="flex items-center gap-2">
          {chrome.showPrototypeToday && (
            <>
              <label className="hidden items-center gap-1.5 text-[12.5px] text-mw-ink2 lg:flex">
                <Calendar className="h-3.5 w-3.5 text-mw-ink3" />
                <span className="whitespace-nowrap">基准今天</span>
                <input
                  type="date"
                  aria-label="基准今天"
                  data-testid="prototype-today"
                  value={today}
                  onChange={(event) => {
                    const next = event.target.value;
                    if (isDateStr(next)) setToday(next);
                  }}
                  className="mw-input h-8 w-[138px] px-2 text-[12.5px]"
                />
              </label>
              <span className="mx-1 hidden h-4 w-px bg-mw-border lg:block" aria-hidden="true" />
            </>
          )}
          {chrome.showRoleLink && (
            <Link href="/login" className="mw-btn mw-btn-outline h-8" data-testid="app-shell-role">
              <UserCog className="h-3.5 w-3.5 text-mw-ink3" />
              <span className="hidden sm:inline">{roleName(role)}</span>
            </Link>
          )}
          {chrome.showResetDemo && (
            <button
              type="button"
              onClick={resetDemo}
              className="mw-btn mw-btn-outline h-8"
              data-testid="app-shell-reset"
              title="重置演示数据"
            >
              <RotateCcw className="h-3.5 w-3.5 text-mw-ink3" />
              <span className="hidden md:inline">重置演示</span>
            </button>
          )}
          {chrome.showChangePassword && (
            <Link
              href="/change-password"
              className="mw-btn mw-btn-outline h-8"
              data-testid="app-shell-change-password"
            >
              <KeyRound className="h-3.5 w-3.5 text-mw-ink3" />
              <span className="hidden sm:inline">修改密码</span>
            </Link>
          )}
          <span className="mx-1 hidden h-4 w-px bg-mw-border xl:block" aria-hidden="true" />
          {profile && <NotificationCenterDrawer />}
          {profile ? (
            <span className="hidden items-center gap-2 xl:flex" data-testid="app-shell-member">
              <span className="mw-avatar" aria-hidden="true">
                {memberInitial}
              </span>
              <span className="max-w-[120px] truncate text-[12.5px] text-mw-ink2">{profile.displayName}</span>
            </span>
          ) : (
            <span className="hidden items-center gap-2 xl:flex" data-testid="app-shell-anonymous">
              <span className="mw-avatar" aria-hidden="true">
                {memberInitial}
              </span>
              <span className="text-[12.5px] text-mw-ink3">未登录</span>
            </span>
          )}
          {profile && (
            <button
              type="button"
              onClick={signOut}
              aria-label="退出登录"
              className="mw-btn mw-btn-ghost h-8 w-8 px-0"
            >
              <LogOut className="h-4 w-4 text-mw-ink3" />
            </button>
          )}
        </div>
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <nav aria-label="主导航" className="mw-sidebar hidden shrink-0 flex-col md:flex">
          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            <NavList current={current} staffAccess={staffAccess} onOpen={openTab} />
          </div>
          {prototypeMode && (
            <div className="border-t border-mw-line p-3">
              <div className="flex items-center justify-between rounded-mw-md bg-mw-surfaceSubtle px-2.5 py-2">
                <span className="text-[12px] text-mw-ink3">原型版本</span>
                <span className="rounded-mw-sm bg-mw-surface px-1.5 py-0.5 text-[12px] font-medium tabular-nums text-mw-ink2">
                  M0 · v0.1
                </span>
              </div>
            </div>
          )}
        </nav>

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div
            ref={tabBarRef}
            className="mw-tabs-bar mw-no-scrollbar flex shrink-0 items-center gap-1 overflow-x-auto px-3"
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
                    className="ml-0.5 rounded p-0.5 text-mw-ink3 transition-colors hover:bg-mw-surfaceMuted hover:text-mw-ink"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            ))}
          </div>

          <main ref={mainRef} className="mw-page-enter min-h-0 flex-1 overflow-y-auto p-4 md:p-5 xl:p-6">
            <div className="mx-auto flex w-full max-w-[1680px] flex-col">
              {shellStatus === 'authenticated' ? (
                children
              ) : shellStatus === 'loading' ? (
                <p className="text-[12.5px] text-mw-ink3">正在读取登录身份…</p>
              ) : (
                <div className="mw-card mx-auto mt-16 max-w-md p-8 text-center">
                  <p className="text-[14.5px] font-semibold text-mw-ink">尚未登录</p>
                  <p className="mt-2 text-[12.5px] leading-relaxed text-mw-ink2">
                    原型阶段默认使用「测试-勿用」身份；接入真实登录后请把{' '}
                    <code className="rounded bg-mw-surfaceMuted px-1 py-0.5 text-[12px] text-mw-ink">
                      NEXT_PUBLIC_PROTOTYPE_MODE
                    </code>{' '}
                    置为 <code className="rounded bg-mw-surfaceMuted px-1 py-0.5 text-[12px] text-mw-ink">false</code>。
                  </p>
                </div>
              )}
            </div>
          </main>
        </div>
      </div>

      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <button
            type="button"
            aria-label="关闭导航菜单"
            onClick={() => setMobileNavOpen(false)}
            className="mw-modal-backdrop absolute inset-0"
          />
          <div className="mw-mobile-nav-panel relative flex h-full w-[268px] max-w-[82vw] flex-col">
            <div className="flex h-14 shrink-0 items-center justify-between border-b border-mw-border px-4">
              <span className="flex items-center gap-2.5">
                <span className="mw-brand-mark" aria-hidden="true" />
                <span className="text-[14.5px] font-semibold text-mw-ink">时光序保租房</span>
              </span>
              <button
                type="button"
                aria-label="关闭导航菜单"
                onClick={() => setMobileNavOpen(false)}
                className="mw-btn mw-btn-ghost h-8 w-8 px-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              <NavList current={current} staffAccess={staffAccess} onOpen={openTab} onNavigate={() => setMobileNavOpen(false)} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
