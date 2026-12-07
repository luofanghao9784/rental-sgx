import { FlatCompat } from '@eslint/eslintrc';
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const compat = new FlatCompat({
  baseDirectory: import.meta.dirname,
});

/**
 * Next.js 仍然提供 eslintrc 预设。FlatCompat 把 `next/core-web-vitals` 与
 * `next/typescript` 转成扁平配置，并限定在 web 应用内，避免 React 规则跑到 Nest 上。
 */
const nextConfigs = compat
  .extends('next/core-web-vitals', 'next/typescript')
  .map((config) => ({
    ...config,
    files: ['apps/web/**/*.{js,jsx,mjs,cjs,ts,tsx}'],
  }));

/**
 * NestJS / 共享包用 typescript-eslint recommended。
 * `no-explicit-any` 保持开启，新增 `any` 必须是刻意为之。
 */
const nodeConfigs = tseslint.config({
  files: ['apps/api/**/*.ts', 'packages/**/*.ts', 'scripts/**/*.mjs'],
  extends: [js.configs.recommended, ...tseslint.configs.recommended],
  languageOptions: {
    globals: {
      ...globals.node,
    },
  },
  rules: {
    '@typescript-eslint/explicit-function-return-type': 'off',
    '@typescript-eslint/explicit-module-boundary-types': 'off',
    '@typescript-eslint/no-unused-vars': [
      'error',
      {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
      },
    ],
  },
});

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.next/**',
      '**/out/**',
      '**/coverage/**',
      '**/*.tsbuildinfo',
      'pnpm-lock.yaml',
      'apps/web/next-env.d.ts',
      'apps/api/src/generated/**',
    ],
  },
  ...nodeConfigs,
  ...nextConfigs,
  {
    files: ['apps/web/**/*.{js,jsx,mjs,cjs,ts,tsx}'],
    settings: {
      next: {
        // 用绝对路径，根目录 `pnpm lint` 与 `apps/web` 内的 `next build` 都能解析到应用。
        rootDir: `${import.meta.dirname}/apps/web/`,
      },
    },
  },
  {
    files: ['scripts/ci/**/*.mjs', 'scripts/test-integrity/**/*.mjs'],
    rules: {
      // 守卫脚本用 `node --test` 直接跑，不经过 TS 编译器。
      '@typescript-eslint/no-unused-vars': 'off',
    },
  },
);
