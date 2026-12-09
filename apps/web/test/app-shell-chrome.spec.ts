/**
 * Issue #403：真实模式外壳 chrome 显隐与首屏状态占位（React #418）纯函数测试。
 *
 * 依据：P-01 §9.2 ⑫「真实模式隐藏原型控件 + 修 hydration」与 #403 验收要求。
 * 覆盖两种模式 × mounted/未 mounted 组合，以及真实角色中文标签映射。
 */
import { describe, expect, it } from 'vitest';
import {
  resolveInitialAuthStatus,
  resolveRoleLabels,
  resolveShellChrome,
  SHELL_DEFAULT_ROLE_LABEL,
  type ShellAuthStatus,
} from '@/lib/app-shell-chrome';

describe('真实模式外壳 chrome 显隐（#403）', () => {
  it('原型模式保留基准今天、重置演示与原型角色链接，不展示改密入口', () => {
    for (const mounted of [false, true]) {
      expect(resolveShellChrome({ prototypeMode: true, mounted })).toEqual({
        showPrototypeToday: true,
        showResetDemo: true,
        showChangePassword: false,
        showRoleLink: true,
      });
    }
  });

  it('真实模式未挂载时隐藏全部原型控件与改密入口', () => {
    expect(resolveShellChrome({ prototypeMode: false, mounted: false })).toEqual({
      showPrototypeToday: false,
      showResetDemo: false,
      showChangePassword: false,
      showRoleLink: false,
    });
  });

  it('真实模式挂载后只出现「修改密码」入口，原型控件仍隐藏', () => {
    expect(resolveShellChrome({ prototypeMode: false, mounted: true })).toEqual({
      showPrototypeToday: false,
      showResetDemo: false,
      showChangePassword: true,
      showRoleLink: false,
    });
  });

  it('两种模式 × mounted 四种组合逐项决议', () => {
    const combos = [
      [true, false],
      [true, true],
      [false, false],
      [false, true],
    ] as const;
    const actual = combos.map(([prototypeMode, mounted]) => resolveShellChrome({ prototypeMode, mounted }));
    expect(actual.map((chrome) => chrome.showPrototypeToday)).toEqual([true, true, false, false]);
    expect(actual.map((chrome) => chrome.showResetDemo)).toEqual([true, true, false, false]);
    expect(actual.map((chrome) => chrome.showChangePassword)).toEqual([false, false, false, true]);
    expect(actual.map((chrome) => chrome.showRoleLink)).toEqual([true, true, false, false]);
  });
});

describe('首屏登录状态稳定占位（React #418）', () => {
  it('未挂载时无论真实状态如何都输出 loading', () => {
    for (const status of ['loading', 'authenticated', 'anonymous'] as ShellAuthStatus[]) {
      expect(resolveInitialAuthStatus(status, false)).toBe('loading');
    }
  });

  it('挂载后透传真实登录状态', () => {
    for (const status of ['loading', 'authenticated', 'anonymous'] as ShellAuthStatus[]) {
      expect(resolveInitialAuthStatus(status, true)).toBe(status);
    }
  });

  it('服务端匿名态与客户端 loading 态首屏输出一致，不再触发 #418', () => {
    const serverStatus = resolveInitialAuthStatus('anonymous', false);
    const clientFirstStatus = resolveInitialAuthStatus('loading', false);
    expect(serverStatus).toBe('loading');
    expect(serverStatus).toBe(clientFirstStatus);
  });
});

describe('真实角色中文标签（#403）', () => {
  it('string[] 角色映射为中文标签并保持顺序', () => {
    expect(resolveRoleLabels(['REGIONAL_MANAGER', 'FINANCE'])).toEqual(['分管 / 区域经理', '财务']);
  });

  it('兼容 /auth/me 的 [{roleCode}] 形态并去重', () => {
    expect(
      resolveRoleLabels([{ roleCode: 'LEASING' }, { roleCode: 'LEASING' }, { roleCode: 'BUSINESS_MANAGER' }]),
    ).toEqual(['租赁专员', '商务经理']);
  });

  it('映射缺失的角色展示原始 code', () => {
    expect(resolveRoleLabels(['FINANCE', 'UNKNOWN_ROLE'])).toEqual(['财务', 'UNKNOWN_ROLE']);
  });

  it('无角色或非法输入时兜底「内部员工」', () => {
    expect(resolveRoleLabels([])).toEqual([SHELL_DEFAULT_ROLE_LABEL]);
    expect(resolveRoleLabels(null)).toEqual([SHELL_DEFAULT_ROLE_LABEL]);
    expect(resolveRoleLabels('REGIONAL_MANAGER')).toEqual([SHELL_DEFAULT_ROLE_LABEL]);
    expect(SHELL_DEFAULT_ROLE_LABEL).toBe('内部员工');
  });
});