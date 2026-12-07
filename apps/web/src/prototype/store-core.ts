/**
 * 极简外部状态容器。
 *
 * 原型阶段不接后端，所有写操作都落在这个内存 store 上。
 * 用 `useSyncExternalStore` 订阅，服务端与客户端的首个快照来自同一个模块级单例，
 * 因此不会产生 hydration 不一致。
 */
import { useSyncExternalStore } from 'react';

export interface Store<T> {
  getState: () => T;
  setState: (updater: T | ((previous: T) => T)) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createStore<T>(initial: T): Store<T> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    getState: () => state,
    setState: (updater) => {
      const next = typeof updater === 'function' ? (updater as (previous: T) => T)(state) : updater;
      if (Object.is(next, state)) return;
      state = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function useStoreState<T>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
