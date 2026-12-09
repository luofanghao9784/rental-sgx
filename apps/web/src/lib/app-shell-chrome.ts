/**
 * Issue #403：真实模式（NEXT_PUBLIC_PROTOTYPE_MODE=false）外壳 chrome 决议。
 *
 * 背景：
 * - 真实模式曾残留「基准今天」日期输入（`data-testid=prototype-today`）与
 *   「重置演示」按钮（`data-testid=app-shell-reset`），属于原型演示控件；
 * - 服务端渲染匿名态与客户端 loading 态不一致会触发 React #418 hydration 报错，
 *   统一由 `resolveInitialAuthStatus` 在首屏输出稳定 loading 占位。
 *
 * 本模块是纯函数库，不依赖 React，便于逐分支单测。
 */
import { normalizeRoleCodes, roleLabel } from '@/lib/staff-admin';

export type ShellAuthStatus = 'loading' | 'authenticated' | 'anonymous';

/** 真实角色映射缺失时的兜底展示文案（#403）。 */
export const SHELL_DEFAULT_ROLE_LABEL = '内部员工';

export interface ShellChromeInput {
  /** 是否原型模式（NEXT_PUBLIC_PROTOTYPE_MODE !== 'false'）。 */
  prototypeMode: boolean;
  /** 客户端是否已完成挂载（服务端渲染与 hydration 首屏为 false）。 */
  mounted: boolean;
}

export interface ShellChrome {
  /** 「基准今天」日期输入：仅原型模式展示。 */
  showPrototypeToday: boolean;
  /** 「重置演示」按钮：仅原型模式展示。 */
  showResetDemo: boolean;
  /** 「修改密码」入口：仅真实模式展示，且等挂载后展示以避免首屏不一致。 */
  showChangePassword: boolean;
  /** 原型角色切换链接：仅原型模式展示。 */
  showRoleLink: boolean;
}

/**
 * 外壳 chrome 显隐决议。
 *
 * - 原型模式：保留全部原型控件（基准今天、重置演示、原型角色链接），不展示改密入口；
 * - 真实模式：隐藏所有原型控件，挂载后展示「修改密码」入口。
 */
export function resolveShellChrome({ prototypeMode, mounted }: ShellChromeInput): ShellChrome {
  if (prototypeMode) {
    return {
      showPrototypeToday: true,
      showResetDemo: true,
      showChangePassword: false,
      showRoleLink: true,
    };
  }
  return {
    showPrototypeToday: false,
    showResetDemo: false,
    showChangePassword: mounted,
    showRoleLink: false,
  };
}

/**
 * 首屏登录状态：服务端渲染与 hydration 首屏一律输出 `loading`，
 * 挂载后再改用真实状态，避免服务端匿名态与客户端 loading 态不一致导致 #418。
 */
export function resolveInitialAuthStatus(status: ShellAuthStatus, mounted: boolean): ShellAuthStatus {
  return mounted ? status : 'loading';
}

/**
 * 真实角色中文标签：用 `normalizeRoleCodes` 归一 `string[]` 与 `[{roleCode}]` 两种形态，
 * 再经 `roleLabel` 映射；未知 code 展示原始 code，无任何角色时展示「内部员工」。
 */
export function resolveRoleLabels(roleCodes: unknown): string[] {
  const normalized = normalizeRoleCodes(roleCodes);
  if (normalized.length === 0) return [SHELL_DEFAULT_ROLE_LABEL];
  return normalized.map((code) => roleLabel(code));
}