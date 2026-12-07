import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    include: ['test/**/*.spec.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // PrismaClient 构造时会读取 DATABASE_URL，但不会连库。给一个占位值让测试不依赖 Postgres。
    env: {
      DATABASE_URL: 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx',
    },
  },
  plugins: [
    swc.vite({
      module: { type: 'es6' },
    }),
  ],
});
