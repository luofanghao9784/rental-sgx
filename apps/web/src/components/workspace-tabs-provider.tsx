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

/** 时光序四个业务模块 + 规则设置的页签标题。 */
const MODULE_TITLES: Record<string, string> = {
  '/rooms': '房源管理',
  '/contracts': '合同管理',
  '/bills': '账单管理',
  '/tenants': '租客管理',
  '/settings': '规则设置',
};

/** 各模块内 `?tab=` 到页签标题的映射；未声明的 tab 归到模块首项。 */
const MODULE_SUB_TABS: Record<string, Record<string, string>> = {
  '/bills': {
    receivable: '应收账单',
    received: '已收账单',
    overdue: '逾期账单',
    deposit: '押金',
  },
  '/settings': {
    project: '项目规则',
    building: '楼栋规则',
    room: '房间规则',
    overdue: '逾期规则',
  },
};

function resolveModuleTab(
  moduleKey: string,
  sp: URLSearchParams,
): WorkspaceTab {
  const subTabs = MODULE_SUB_TABS[moduleKey];
  if (!subTabs) {
    return { key: moduleKey, title: MODULE_TITLES[moduleKey] ?? '工作区', href: moduleKey };
  }
  const requested = sp.get('tab');
  const resolved = requested && subTabs[requested] ? requested : Object.keys(subTabs)[0];
  return {
    key: `${moduleKey}?tab=${resolved}`,
    title: subTabs[resolved],
    href: `${moduleKey}?tab=${resolved}`,
  };
}

export function resolveTabForRoute(pathname: string, sp: URLSearchParams): WorkspaceTab | null {
  if (!pathname || pathname === '/' || pathname.startsWith('/login')) {
    return null;
  }
  if (pathname === '/dashboard') return HOME_TAB;
  for (const moduleKey of Object.keys(MODULE_TITLES)) {
    if (pathname === moduleKey || pathname.startsWith(`${moduleKey}/`)) {
      return resolveModuleTab(moduleKey, sp);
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

  useEffect(() => {
    const resolved = resolveTabForRoute(pathname, searchParams);
    if (resolved) onRouteVisit(resolved);
  }, [pathname, searchParams, onRouteVisit]);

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
