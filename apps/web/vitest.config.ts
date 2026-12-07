import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root,
  resolve: { alias: { '@': path.join(root, 'src') } },
  test: {
    // 会话与导出工具依赖 localStorage / document，用 jsdom 跑。
    environment: 'jsdom',
    include: ['test/**/*.spec.ts'],
  },
});
