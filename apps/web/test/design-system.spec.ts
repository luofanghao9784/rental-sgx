import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 设计规范契约：令牌集中在 globals.css，Tailwind 只做变量桥接。
 *
 * 本用例只守护「设计系统不能被悄悄改回散装样式」这一件事：
 * - 主色/画布/边框/布局尺寸必须是指定值，页面不得各自写死；
 * - 玻璃外壳与降低动效必须保留；
 * - 组件库保持统一的字号与导出。
 */

const appRoot = path.resolve(__dirname, '..');
const read = (relative: string) => fs.readFileSync(path.join(appRoot, relative), 'utf8');

describe('设计系统令牌契约', () => {
  const css = read('src/app/globals.css');

  it('品牌色与画布令牌是指定值', () => {
    expect(css.includes('--mw-primary: #245ce5;')).toBe(true);
    expect(css.includes('--mw-primary-hover: #1949c7;')).toBe(true);
    expect(css.includes('--mw-selected-ink: #185bb1;')).toBe(true);
    expect(css.includes('--mw-canvas: #f4f6fb;')).toBe(true);
    expect(css.includes('--mw-border: #dce4ec;')).toBe(true);
    expect(css.includes('--mw-ink: #191b2e;')).toBe(true);
  });

  it('布局尺寸与圆角收敛在变量里', () => {
    expect(css.includes('--mw-header-h: 60px;')).toBe(true);
    expect(css.includes('--mw-tabs-h: 44px;')).toBe(true);
    expect(css.includes('--mw-sidebar-w: 232px;')).toBe(true);
    expect(css.includes('--mw-radius-lg: 12px;')).toBe(true);
  });

  it('保留玻璃顶栏、侧栏与降低动效兜底', () => {
    expect(css.includes('.mw-app-header')).toBe(true);
    expect(css.includes('backdrop-filter: blur(18px) saturate(1.5);')).toBe(true);
    expect(css.includes('backdrop-filter: blur(24px) saturate(1.6);')).toBe(true);
    expect(css.includes('@media (prefers-reduced-motion: reduce)')).toBe(true);
    expect(css.includes('animation: none !important;')).toBe(true);
  });

  it('Tailwind 只桥接 CSS 变量，页面用语义色类', () => {
    const tailwind = read('tailwind.config.ts');
    expect(tailwind.includes("cobalt: 'var(--mw-primary)'")).toBe(true);
    expect(tailwind.includes("canvas: 'var(--mw-canvas)'")).toBe(true);
    expect(tailwind.includes("border: 'var(--mw-border)'")).toBe(true);
  });

  it('组件库字号与导出一致', () => {
    const ui = read('src/components/prototype/ui.tsx');
    expect(ui.includes('text-[22px]')).toBe(true);
    expect(ui.includes('text-[24px]')).toBe(true);
    expect(ui.includes('text-[14.5px]')).toBe(true);
    for (const name of ['PageHeader', 'SectionCard', 'StatCard', 'StatusPill', 'TabsNav', 'Money']) {
      expect(ui.includes(`export function ${name}`)).toBe(true);
    }
  });
});