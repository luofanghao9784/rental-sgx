'use client';

import React, {
  Suspense,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from './auth-provider';

export interface WorkspaceTab {
  key: string;
  title: string;
  href: string;
  pinned?: boolean;
  system?: boolean;
}

const HOME_TAB: WorkspaceTab = {
  key: '/dashboard',
  title: '工作台',
  href: '/dashboard',
  system: true,
  pinned: true,
};

/**
 * 路由到页签标题的映射，按前缀从长到短匹配。
 *
 * 同一模块下的详情页共用一个页签，切换详情时只更新 href，不新开页签。
 */
const ROUTE_TITLES: Array<{ prefix: string; title: string }> = [
  { prefix: '/rooms/list', title: '房源档案' },
  { prefix: '/rooms/', title: '房间详情' },
  { prefix: '/rooms', title: '房源管理' },
  { prefix: '/projects', title: '项目与楼栋' },
  { prefix: '/tenants/new', title: '租客登记' },
  { prefix: '/tenants/', title: '租客详情' },
  { prefix: '/tenants', title: '租客管理' },
  { prefix: '/contracts/new', title: '新签合同' },
  { prefix: '/contracts/', title: '合同详情' },
  { prefix: '/contracts', title: '合同管理' },
  { prefix: '/finance/arrears', title: '逾期催收' },
  { prefix: '/bills/', title: '账单详情' },
  { prefix: '/bills', title: '账单管理' },
  { prefix: '/checkouts/new', title: '发起退租' },
  { prefix: '/checkouts/', title: '退租详情' },
  { prefix: '/checkouts', title: '退租管理' },
  { prefix: '/approvals', title: '审批中心' },
  { prefix: '/settings/staff', title: '员工与权限' },
  { prefix: '/settings', title: '规则设置' },
];

/** 详情页下的动作子页，单独占一个页签。 */
const SUFFIX_TITLES: Array<{ suffix: string; title: string }> = [
  { suffix: '/cohabitants', title: '同住人' },
  { suffix: '/collect', title: '账单收款' },
  { suffix: '/approval', title: '退租审批' },
];

function matchesPrefix(pathname: string, prefix: string): boolean {
  if (pathname === prefix) return true;
  return pathname.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`);
}

export function resolveTabForRoute(pathname: string): WorkspaceTab | null {
  if (!pathname || pathname === '/' || pathname.startsWith('/login')) {
    return null;
  }
  if (pathname === '/dashboard') return HOME_TAB;
  for (const item of SUFFIX_TITLES) {
    if (pathname.endsWith(item.suffix)) {
      return { key: pathname, title: item.title, href: pathname };
    }
  }
  for (const item of ROUTE_TITLES) {
    if (matchesPrefix(pathname, item.prefix)) {
      return { key: item.prefix, title: item.title, href: pathname };
    }
  }
  return { key: pathname, title: '工作区', href: pathname };
}

function normalizeTabOrder(list: WorkspaceTab[]): WorkspaceTab[] {
  const dedup = new Map<string, WorkspaceTab>();
  dedup.set(HOME_TAB.key, HOME_TAB);
  for (const tab of list) {
    if (!tab.key || tab.key === HOME_TAB.key) continue;
    dedup.set(tab.key, { ...tab, system: false });
  }
  const all = Array.from(dedup.values());
  const home = all.filter((tab) => tab.system);
  const pinned = all.filter((tab) => !tab.system && tab.pinned);
  const normal = all.filter((tab) => !tab.system && !tab.pinned);
  return [...home, ...pinned, ...normal];
}

interface WorkspaceTabsContextValue {
  tabs: WorkspaceTab[];
  activeKey: string;
  openTab: (href: string, title?: string) => void;
  closeTab: (key: string) => void;
  togglePinTab: (key: string) => void;
  closeOtherTabs: (key: string) => void;
  closeRightTabs: (key: string) => void;
  closeAllTabs: () => void;
}

const WorkspaceTabsContext = createContext<WorkspaceTabsContextValue | null>(null);

function WorkspaceRouteTracker({ onRouteVisit }: { onRouteVisit: (tab: WorkspaceTab) => void }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const query = searchParams.toString();

  useEffect(() => {
    const resolved = resolveTabForRoute(pathname);
    if (resolved) onRouteVisit(resolved);
    // query 只用来感知 URL 查询串变化，页签标题本身不依赖它。
  }, [pathname, query, onRouteVisit]);

  return null;
}

export function WorkspaceTabsProvider({ children }: { children: React.ReactNode }) {
  const { profile } = useAuth();
  const router = useRouter();
  const [tabs, setTabs] = useState<WorkspaceTab[]>([HOME_TAB]);
  const [activeKey, setActiveKey] = useState<string>(HOME_TAB.key);

  // 页签按成员隔离：换人登录后不能看到上一个人的页签。
  const storageKey = `sgx_workspace_tabs_${profile?.memberId || 'anonymous'}`;

  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as WorkspaceTab[];
        if (Array.isArray(parsed)) {
          setTabs(normalizeTabOrder(parsed));
          return;
        }
      }
    } catch {
      // 缓存损坏时回到默认页签。
    }
    setTabs([HOME_TAB]);
  }, [storageKey]);

  const persistTabs = useCallback(
    (next: WorkspaceTab[]) => {
      try {
        window.sessionStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // 存储配额不足时只影响下次进入的恢复，不影响本次使用。
      }
    },
    [storageKey],
  );

  const registerVisit = useCallback(
    (resolved: WorkspaceTab) => {
      setActiveKey(resolved.key);
      setTabs((prev) => {
        const existing = prev.find((tab) => tab.key === resolved.key);
        if (existing) {
          if (existing.href === resolved.href && existing.title === resolved.title) return prev;
          const updated = normalizeTabOrder(
            prev.map((tab) =>
              tab.key === resolved.key ? { ...tab, href: resolved.href, title: resolved.title } : tab,
            ),
          );
          persistTabs(updated);
          return updated;
        }
        const added = normalizeTabOrder([...prev, resolved]);
        persistTabs(added);
        return added;
      });
    },
    [persistTabs],
  );

  const openTab = useCallback(
    (href: string, title?: string) => {
      if (title) {
        setTabs((prev) => {
          if (prev.find((tab) => tab.href === href)) return prev;
          const next = normalizeTabOrder([...prev, { key: href, title, href }]);
          persistTabs(next);
          return next;
        });
      }
      router.push(href);
    },
    [persistTabs, router],
  );

  const closeTab = useCallback(
    (key: string) => {
      if (key === HOME_TAB.key) return;
      const index = tabs.findIndex((tab) => tab.key === key);
      if (index === -1) return;
      const next = normalizeTabOrder(tabs.filter((tab) => tab.key !== key));
      persistTabs(next);
      setTabs(next);
      if (activeKey === key) {
        const neighbor = next[Math.min(index, next.length - 1)] || HOME_TAB;
        router.push(neighbor.href);
      }
    },
    [activeKey, persistTabs, router, tabs],
  );

  const togglePinTab = useCallback(
    (key: string) => {
      if (key === HOME_TAB.key) return;
      setTabs((prev) => {
        const next = normalizeTabOrder(
          prev.map((tab) => (tab.key === key ? { ...tab, pinned: !tab.pinned } : tab)),
        );
        persistTabs(next);
        return next;
      });
    },
    [persistTabs],
  );

  const closeOtherTabs = useCallback(
    (key: string) => {
      const next = normalizeTabOrder(tabs.filter((tab) => tab.system || tab.pinned || tab.key === key));
      persistTabs(next);
      setTabs(next);
      const target = next.find((tab) => tab.key === key);
      if (activeKey !== key && target) router.push(target.href);
    },
    [activeKey, persistTabs, router, tabs],
  );

  const closeRightTabs = useCallback(
    (key: string) => {
      const index = tabs.findIndex((tab) => tab.key === key);
      if (index === -1) return;
      const removedKeys = new Set<string>();
      const next = normalizeTabOrder(
        tabs.filter((tab, i) => {
          if (i <= index || tab.system || tab.pinned) return true;
          removedKeys.add(tab.key);
          return false;
        }),
      );
      persistTabs(next);
      setTabs(next);
      if (removedKeys.has(activeKey)) router.push(tabs[index]?.href || HOME_TAB.href);
    },
    [activeKey, persistTabs, router, tabs],
  );

  const closeAllTabs = useCallback(() => {
    const next = normalizeTabOrder(tabs.filter((tab) => tab.system));
    persistTabs(next);
    setTabs(next);
    if (activeKey !== HOME_TAB.key) router.push(HOME_TAB.href);
  }, [activeKey, persistTabs, router, tabs]);

  const value = useMemo<WorkspaceTabsContextValue>(
    () => ({
      tabs,
      activeKey,
      openTab,
      closeTab,
      togglePinTab,
      closeOtherTabs,
      closeRightTabs,
      closeAllTabs,
    }),
    [tabs, activeKey, openTab, closeTab, togglePinTab, closeOtherTabs, closeRightTabs, closeAllTabs],
  );

  return (
    <WorkspaceTabsContext.Provider value={value}>
      <Suspense fallback={null}>
        <WorkspaceRouteTracker onRouteVisit={registerVisit} />
      </Suspense>
      {children}
    </WorkspaceTabsContext.Provider>
  );
}

export function useWorkspaceTabs() {
  const ctx = useContext(WorkspaceTabsContext);
  if (!ctx) {
    throw new Error('useWorkspaceTabs must be used inside WorkspaceTabsProvider');
  }
  return ctx;
}
