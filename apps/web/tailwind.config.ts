import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./src/**/*.{js,ts,jsx,tsx,mdx}'],
  theme: {
    extend: {
      colors: {
        mw: {
          canvas: '#f6f7fa',
          entryCanvas: '#ebf0f8',
          ink: '#191b2e',
          ink2: '#4f5368',
          ink3: '#8b8fa3',
          cobalt: '#245ce5',
          cobaltHover: '#1949c7',
          accent: '#3a7af0',
          accentHover: '#2d68dc',
          selectedBg: '#e4eeff',
          selectedText: '#185bb1',
          border: '#dce4ec',
          mutedBg: '#f3f6fa',
        },
      },
      boxShadow: {
        'mw-entry': '0 1px 0 rgba(255,255,255,0.9) inset, 0 16px 44px rgba(30,50,90,0.10)',
        'mw-glass': '0 1px 0 rgba(255,255,255,0.9) inset, 0 8px 30px rgba(30,50,90,0.06)',
        'mw-control': '0 4px 12px rgba(36,92,229,0.18)',
      },
    },
  },
  plugins: [],
};

export default config;
