import type { Config } from 'tailwindcss';

/**
 * 设计令牌与 Tailwind 的桥接层。
 *
 * 颜色全部指向 globals.css 里的 CSS 变量，保证组件类、内联类与
 * 全局样式使用同一套大厂级设计规范；调整品牌色只需改一处。
 */
const config: Config = {
  content: ['./src/**/*.{js,ts,jsx,tsx,mdx}'],
  theme: {
    extend: {
      colors: {
        mw: {
          canvas: 'var(--mw-canvas)',
          canvasAdmin: 'var(--mw-canvas-admin)',
          surface: 'var(--mw-surface)',
          surfaceRaised: 'var(--mw-surface-raised)',
          surfaceMuted: 'var(--mw-surface-muted)',
          surfaceSubtle: 'var(--mw-surface-subtle)',
          ink: 'var(--mw-ink)',
          ink2: 'var(--mw-ink-2)',
          ink3: 'var(--mw-ink-3)',
          ink4: 'var(--mw-ink-4)',
          cobalt: 'var(--mw-primary)',
          cobaltHover: 'var(--mw-primary-hover)',
          cobaltActive: 'var(--mw-primary-active)',
          accent: 'var(--mw-primary)',
          accentHover: 'var(--mw-primary-hover)',
          selectedBg: 'var(--mw-selected-bg)',
          selectedText: 'var(--mw-selected-ink)',
          border: 'var(--mw-border)',
          borderStrong: 'var(--mw-border-strong)',
          line: 'var(--mw-line)',
          mutedBg: 'var(--mw-surface-muted)',
          success: 'var(--mw-success)',
          successInk: 'var(--mw-success-ink)',
          successBg: 'var(--mw-success-bg)',
          successBorder: 'var(--mw-success-border)',
          warning: 'var(--mw-warning)',
          warningInk: 'var(--mw-warning-ink)',
          warningBg: 'var(--mw-warning-bg)',
          warningBorder: 'var(--mw-warning-border)',
          danger: 'var(--mw-danger)',
          dangerHover: 'var(--mw-danger-hover)',
          dangerInk: 'var(--mw-danger-ink)',
          dangerBg: 'var(--mw-danger-bg)',
          dangerBorder: 'var(--mw-danger-border)',
          infoBg: 'var(--mw-info-bg)',
          infoBorder: 'var(--mw-info-border)',
          teal: 'var(--mw-teal)',
        },
      },
      fontFamily: {
        sans: [
          'SF Pro Text',
          '-apple-system',
          'BlinkMacSystemFont',
          'PingFang SC',
          'HarmonyOS Sans SC',
          'Source Han Sans SC',
          'Noto Sans CJK SC',
          'Microsoft YaHei',
          'sans-serif',
        ],
        display: [
          'SF Pro Display',
          '-apple-system',
          'BlinkMacSystemFont',
          'PingFang SC',
          'HarmonyOS Sans SC',
          'Source Han Sans SC',
          'Noto Sans CJK SC',
          'Microsoft YaHei',
          'sans-serif',
        ],
        num: ['SF Mono', 'SFMono-Regular', 'Roboto Mono', 'Menlo', 'Consolas', 'monospace'],
      },
      borderRadius: {
        'mw-xs': 'var(--mw-radius-xs)',
        'mw-sm': 'var(--mw-radius-sm)',
        'mw-md': 'var(--mw-radius-md)',
        'mw-lg': 'var(--mw-radius-lg)',
        'mw-xl': 'var(--mw-radius-xl)',
        'mw-2xl': 'var(--mw-radius-2xl)',
      },
      boxShadow: {
        'mw-card': 'var(--mw-shadow-card)',
        'mw-card-hover': 'var(--mw-shadow-card-hover)',
        'mw-popover': 'var(--mw-shadow-popover)',
        'mw-control': 'var(--mw-shadow-control)',
        'mw-entry': 'var(--mw-shadow-entry)',
        'mw-glass': 'var(--mw-shadow-card)',
      },
    },
  },
  plugins: [],
};

export default config;
