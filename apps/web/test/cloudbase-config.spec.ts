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

// Issue #294：CloudBase 测试环境需要真实登录，单镜像内同时跑 PostgreSQL 16 + API + Web。
describe('测试环境真实登录镜像（Issue #294）', () => {
  const readRepoFile = (relativePath: string) => readFileSync(path.join(repoRoot, relativePath), 'utf-8');

  it('Dockerfile 在 Web 之外构建 API、预生成 Prisma Client，并以 PostgreSQL 16 为运行基座', () => {
    const dockerfile = readRepoFile('Dockerfile');
    expect(dockerfile).toContain('FROM postgres:16-alpine');
    expect(dockerfile).toContain('pnpm --filter @sgx/api build');
    expect(dockerfile).toContain('pnpm --filter @sgx/api deploy --prod=false');
    expect(dockerfile).toContain('prisma generate --schema prisma/schema.prisma');
    expect(dockerfile).toContain('ENTRYPOINT ["/app/deploy/staging-entrypoint.sh"]');
    // 真实登录：原型模式必须在镜像内默认关闭（CloudBase CLI 不透传 build args）。
    expect(dockerfile).toContain('ARG NEXT_PUBLIC_PROTOTYPE_MODE=false');
    // API 依赖 domain-rules 的 build 产物，构建顺序必须是先 domain-rules 再 api。
    expect(dockerfile.indexOf('pnpm --filter @sgx/domain-rules build && pnpm --filter @sgx/web build')).toBeLessThan(
      dockerfile.indexOf('pnpm --filter @sgx/api build'),
    );
  });

  it('staging-entrypoint.sh 以最小权限角色启动 API，先迁移后种子，再拉起双进程', () => {
    const entrypoint = readRepoFile('deploy/staging-entrypoint.sh');
    expect(entrypoint).toContain('initdb');
    expect(entrypoint).toContain('NOBYPASSRLS');
    expect(entrypoint).toContain('prisma migrate deploy');
    expect(entrypoint).toContain('node prisma/seed-staging.mjs');
    expect(entrypoint).toContain('AUTH_JWT_SECRET');
    expect(entrypoint).toContain('NOBYPASSRLS');
    expect(entrypoint).toContain('node "$API_DIR/dist/main.js"');
    expect(entrypoint).toContain('node apps/web/server.js');
    // API 运行账号与迁移账号分离，保留 RLS 口径。
    expect(entrypoint).toContain('sgx_app');
    expect(entrypoint).toContain('sgx_migrator');
  });

  it('seed-staging.mjs 只从环境变量取口令且不打印口令', () => {
    const seed = readRepoFile('apps/api/prisma/seed-staging.mjs');
    expect(seed).toContain('STAGING_SEED_PASSWORD');
    expect(seed).toContain('staffAccount');
    expect(seed).toContain('staffRoleBinding');
    expect(seed).not.toContain('console.log(seed.passwordHash');
  });

  it('deploy-staging.yml 注入登录环境变量、限制单实例，并在冒烟中验证真实登录', () => {
    const workflow = readRepoFile('.github/workflows/deploy-staging.yml');
    expect(workflow).toContain('--env-params');
    expect(workflow).toContain('AUTH_JWT_SECRET');
    expect(workflow).toContain('AUTH_PII_KEY');
    expect(workflow).toContain('STAGING_SEED_PASSWORD');
    expect(workflow).toContain('--min-num 1');
    expect(workflow).toContain('--max-num 1');
    expect(workflow).toContain('STAGING_STAFF_USERNAME');
    expect(workflow).toContain('STAGING_STAFF_PASSWORD');
  });

  it('PR 级镜像检查 workflow 存在，会构建镜像并验证真实登录接口', () => {
    const workflow = readRepoFile('.github/workflows/deploy-image-check.yml');
    expect(workflow).toContain('docker build');
    expect(workflow).toContain('docker run');
    expect(workflow).toContain('/api/v1/auth/login');
  });
});
