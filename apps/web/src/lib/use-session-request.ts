'use client';

import { useCallback, useState } from 'react';
import { apiRequest } from './api';
import { getAuthSessionEpoch } from './auth-session';

/** 页面随登录会话重建。旧页面的文件、草稿和异步回调始终携带原会话。 */
export function useSessionRequest(): typeof apiRequest {
  const [sessionEpoch] = useState(getAuthSessionEpoch);
  return useCallback(<T>(path: string, options?: Parameters<typeof apiRequest>[1]) =>
    apiRequest<T>(path, { ...options, sessionEpoch }), [sessionEpoch]);
}
