import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import nextConfig from '../next.config';

interface CloudBaseConfig {
  $schema?: string;
  envId?: string;
  region?: string;
  version?: unknown;
}

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(currentDir, '../../..');

describe('腾讯云 CloudBase 云托管部署配置', () => {
  it('next.config.ts 开启 standalone 输出、monorepo 追踪根路径、防收录响应头与 /api 代理', async () => {
    expect(nextConfig.output).toBe('standalone');
    expect(nextConfig.outputFileTracingRoot).toBe(repoRoot);

    expect(nextConfig.headers).toBeDefined();
    const headerRules = await nextConfig.headers?.();
    const catchAllRule = headerRules?.find((rule) => rule.source === '/:path*');
    expect(catchAllRule).toBeDefined();
    expect(catchAllRule?.headers).toContainEqual({
      key: 'X-Robots-Tag',
      value: 'noindex, nofollow',
    });

    expect(nextConfig.rewrites).toBeDefined();
    const rewritesResult = await nextConfig.rewrites?.();
    expect(Array.isArray(rewritesResult)).toBe(true);
    if (Array.isArray(rewritesResult)) {
      const apiRule = rewritesResult.find((rule) => rule.source === '/api/:path*');
      expect(apiRule).toBeDefined();
      expect(apiRule?.destination).toContain('/api/:path*');
    }
  });

  it('仓库根 Dockerfile 符合 CloudBase 云托管 Monorepo Next.js standalone 规范', () => {
    const dockerfile = readFileSync(path.join(repoRoot, 'Dockerfile'), 'utf-8');
    expect(dockerfile).toContain('FROM node:22-alpine');
    expect(dockerfile).toContain('RUN corepack enable');
    expect(dockerfile).toContain('pnpm install --frozen-lockfile');
    expect(dockerfile).toContain('pnpm --filter @sgx/domain-rules build && pnpm --filter @sgx/web build');
    expect(dockerfile).toContain('ENV HOSTNAME=0.0.0.0');
    expect(dockerfile).toContain('ENV PORT=3000');
    expect(dockerfile).toContain('EXPOSE 3000');
    expect(dockerfile).toContain('USER nextjs');
    expect(dockerfile).toContain('apps/web/public');
    expect(dockerfile).toContain('apps/web/.next/static');
    expect(dockerfile).toContain('CMD ["node", "apps/web/server.js"]');
  });

  it('仓库根 .dockerignore 排除构建缓存、依赖与本地环境文件', () => {
    const dockerignore = readFileSync(path.join(repoRoot, '.dockerignore'), 'utf-8');
    const lines = dockerignore
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#'));

    for (const requiredEntry of ['node_modules', '.git', '.env', '.env.*', '.next', 'dist', 'evidence']) {
      expect(lines).toContain(requiredEntry);
    }
  });

  it('仓库根 cloudbaserc.json 合法、使用动态环境变量且不含已废弃的 version 字段', () => {
    const raw = readFileSync(path.join(repoRoot, 'cloudbaserc.json'), 'utf-8');
    const config = JSON.parse(raw) as CloudBaseConfig;

    expect(config.$schema).toBe('https://static.cloudbase.net/cli/cloudbaserc.schema.json');
    expect(config.envId).toBe('{{env.TCB_ENV_ID}}');
    expect(config.region).toBe('ap-shanghai');
    expect('version' in config).toBe(false);
  });
});
