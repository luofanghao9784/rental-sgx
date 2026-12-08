import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

interface VercelHeaderItem {
  key: string;
  value: string;
}

interface VercelHeaderRule {
  source: string;
  headers: VercelHeaderItem[];
}

interface VercelConfig {
  framework?: string;
  installCommand?: string;
  buildCommand?: string;
  headers?: VercelHeaderRule[];
}

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const vercelConfigPath = path.resolve(currentDir, '../vercel.json');

function readVercelConfig(): VercelConfig {
  const raw = readFileSync(vercelConfigPath, 'utf-8');
  return JSON.parse(raw) as VercelConfig;
}

describe('apps/web Vercel 部署配置', () => {
  it('指定 Next.js 框架与 pnpm frozen-lockfile 安装命令', () => {
    const config = readVercelConfig();
    expect(config.framework).toBe('nextjs');
    expect(config.installCommand).toBe('pnpm install --frozen-lockfile');
  });

  it('先构建 @sgx/domain-rules 再构建 @sgx/web', () => {
    const config = readVercelConfig();
    expect(config.buildCommand).toBe('pnpm --filter @sgx/domain-rules build && pnpm build');
  });

  it('为所有响应附加 X-Robots-Tag: noindex, nofollow 防止测试站被收录', () => {
    const config = readVercelConfig();
    const catchAllRule = config.headers?.find((rule) => rule.source === '/(.*)');
    expect(catchAllRule).toBeDefined();
    expect(catchAllRule?.headers).toContainEqual({
      key: 'X-Robots-Tag',
      value: 'noindex, nofollow',
    });
  });
});
