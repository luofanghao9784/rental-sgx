/**
 * 原型全局状态。
 *
 * 底座阶段只有三个可写维度：基准「今天」、当前角色、操作提示。
 * 业务写操作在后续模块按需追加，一律通过这里的 action 修改，不允许页面直接改数据集。
 */
import { createPrototypeDataset } from './dataset';
import { DEFAULT_ROLE, type RoleKey } from './role';
import { createStore, useStoreState } from './store-core';
import type { PrototypeDataset } from './types';

/** 需求基线 §2.0：原型基准今天固定为 2026-12-08，可用 `?today=` 覆盖。 */
export const DEFAULT_TODAY = '2026-12-08';

export interface Notice {
  tone: 'info' | 'success' | 'error';
  text: string;
}

export interface PrototypeState {
  today: string;
  role: RoleKey;
  notice: Notice | null;
  dataset: PrototypeDataset;
}

const store = createStore<PrototypeState>({
  today: DEFAULT_TODAY,
  role: DEFAULT_ROLE,
  notice: null,
  dataset: createPrototypeDataset(),
});

export const prototypeStore = store;

export function usePrototypeState(): PrototypeState {
  return useStoreState(store);
}

export function setToday(today: string): void {
  store.setState((previous) => (previous.today === today ? previous : { ...previous, today }));
}

export function setRole(role: RoleKey): void {
  store.setState((previous) => (previous.role === role ? previous : { ...previous, role }));
}

export function setNotice(notice: Notice | null): void {
  store.setState((previous) => ({ ...previous, notice }));
}

export function resetDemo(): void {
  store.setState((previous) => ({
    ...previous,
    today: DEFAULT_TODAY,
    role: DEFAULT_ROLE,
    notice: { tone: 'info', text: '演示数据已重置到初始状态' },
    dataset: createPrototypeDataset(),
  }));
}
