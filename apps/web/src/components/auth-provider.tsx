'use client';

import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import {
  apiRequest,
  clearAuthSession,
  getStoredTokens,
  subscribeAuthSessionChange,
} from '@/lib/api';

export interface AuthProfile {
  memberId: string;
  displayName: string;
  projectId: string | null;
  projectName: string | null;
  permissions: string[];
  /** P-01 §6.2：为 true 时真实模式仅允许先完成自助改密（#402）。 */
  mustChangePassword?: boolean;
}

export interface AuthContextValue {
  profile: AuthProfile | null;
  status: 'loading' | 'authenticated' | 'anonymous';
  signOut: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * 原型阶段默认走 mock 身份，这样 `pnpm dev` 直接能点。
 * 假数据统一带「测试-勿用」前缀；M1 接入真实登录时把
 * `NEXT_PUBLIC_PROTOTYPE_MODE` 置为 `false`。
 */
const PROTOTYPE_PROFILE: AuthProfile = {
  memberId: '测试-勿用-成员-001',
  displayName: '测试-勿用-原型账号',
  projectId: '测试-勿用-项目-001',
  projectName: '测试-勿用-时光序项目',
  permissions: ['*'],
};

export function isPrototypeMode(): boolean {
  return process.env.NEXT_PUBLIC_PROTOTYPE_MODE !== 'false';
}

async function fetchProfile(): Promise<AuthProfile> {
  const response = await apiRequest<AuthProfile>('/api/v1/auth/me');
  return response.data;
}

function AuthStateProvider({ children }: { children: React.ReactNode }) {
  const [sessionVersion, setSessionVersion] = useState(0);
  const prototype = isPrototypeMode();
  const hasToken = getStoredTokens().accessToken.length > 0;

  React.useEffect(
    () => subscribeAuthSessionChange(() => setSessionVersion((prev) => prev + 1)),
    [],
  );

  const query = useQuery({
    // sessionVersion 变化即视为身份已切换，旧缓存不得继续展示。
    queryKey: ['auth', 'me', sessionVersion],
    queryFn: fetchProfile,
    enabled: !prototype && hasToken,
    retry: false,
    staleTime: 60_000,
  });

  const signOut = useCallback(() => {
    clearAuthSession();
  }, []);

  const value = useMemo<AuthContextValue>(() => {
    if (prototype) {
      return { profile: PROTOTYPE_PROFILE, status: 'authenticated', signOut };
    }
    if (!hasToken) return { profile: null, status: 'anonymous', signOut };
    if (query.isPending) return { profile: null, status: 'loading', signOut };
    if (query.isError) return { profile: null, status: 'anonymous', signOut };
    return { profile: query.data ?? null, status: 'authenticated', signOut };
  }, [prototype, hasToken, query.isPending, query.isError, query.data, signOut]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // 账务类数据宁可重取，不可展示过期值。
            refetchOnWindowFocus: false,
            retry: 1,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      <AuthStateProvider>{children}</AuthStateProvider>
    </QueryClientProvider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
