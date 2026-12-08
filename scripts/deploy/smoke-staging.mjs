import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_TIMEOUT_MS = 15000;

/**
 * 解析命令行参数与环境变量中的测试环境地址。
 * 支持 `--url https://...`、`--url=https://...` 以及 `STAGING_URL` 回退。
 */
export function parseCliArgs(argv, env = process.env) {
  let url = '';
  for (let index = 0; index < argv.length; index += 1) {
    const arg = String(argv[index] ?? '');
    if (arg === '--') continue;
    if (arg === '--url' && index + 1 < argv.length) {
      url = String(argv[index + 1] ?? '').trim();
      index += 1;
      continue;
    }
    if (arg.startsWith('--url=')) {
      url = arg.slice('--url='.length).trim();
    }
  }
  if (!url && env && typeof env.STAGING_URL === 'string') {
    url = env.STAGING_URL.trim();
  }
  return { url };
}

/**
 * 校验并规范化测试环境基础 URL（仅允许 http / https，去掉末尾斜杠）。
 */
export function normalizeBaseUrl(rawUrl) {
  const value = String(rawUrl ?? '').trim();
  if (!value) {
    throw new Error('缺少测试环境 URL，请通过 --url 或 STAGING_URL 传入 http(s) 地址');
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`无效的测试环境 URL: ${value}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`测试环境 URL 仅支持 http/https 协议: ${value}`);
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

function hasNoIndexHeader(headers) {
  const value = String(headers?.get?.('x-robots-tag') ?? '').toLowerCase();
  return value.includes('noindex') && value.includes('nofollow');
}

function isExpectedDashboardRedirect(locationHeader, normalizedBase) {
  const location = String(locationHeader ?? '').trim();
  return location === '/dashboard' || location === `${normalizedBase}/dashboard`;
}

async function checkTarget(target, normalizedBase, fetchImpl, timeoutMs) {
  const url = `${normalizedBase}${target.path}`;
  const startedAt = Date.now();
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const durationMs = Date.now() - startedAt;
    const status = response.status;

    if (!hasNoIndexHeader(response.headers)) {
      return {
        path: target.path,
        ok: false,
        status,
        durationMs,
        reason: '缺少 X-Robots-Tag: noindex, nofollow 防收录响应头',
      };
    }

    if (target.kind === 'redirect') {
      if (status !== 307 && status !== 308) {
        return {
          path: target.path,
          ok: false,
          status,
          durationMs,
          reason: `期望 307/308 重定向到 /dashboard，实际状态码为 ${status}`,
        };
      }
      const location = response.headers.get('location');
      if (!isExpectedDashboardRedirect(location, normalizedBase)) {
        return {
          path: target.path,
          ok: false,
          status,
          durationMs,
          reason: `期望重定向 Location 指向 /dashboard，实际为 ${String(location || '(空)')}`,
        };
      }
      return { path: target.path, ok: true, status, durationMs, reason: '' };
    }

    if (status !== 200) {
      return {
        path: target.path,
        ok: false,
        status,
        durationMs,
        reason: `期望状态码 200，实际为 ${status}`,
      };
    }

    if (target.kind === 'asset') {
      const contentType = String(response.headers.get('content-type') ?? '').toLowerCase();
      if (!contentType.includes('image/') && !contentType.includes('icon')) {
        return {
          path: target.path,
          ok: false,
          status,
          durationMs,
          reason: `期望图标 content-type（image/* 或 *icon*），实际为 ${contentType || '(空)'}`,
        };
      }
      return { path: target.path, ok: true, status, durationMs, reason: '' };
    }

    const html = await response.text();
    if (html.includes('__next_error__') || html.includes('NEXT_NOT_FOUND')) {
      return {
        path: target.path,
        ok: false,
        status,
        durationMs,
        reason: '页面包含 Next.js 错误标记（__next_error__ 或 NEXT_NOT_FOUND）',
      };
    }

    return { path: target.path, ok: true, status, durationMs, reason: '' };
  } catch (error) {
    const durationMs = Date.now() - startedAt;
    const message = error instanceof Error ? error.message : String(error);
    return {
      path: target.path,
      ok: false,
      status: null,
      durationMs,
      reason: `请求异常: ${message}`,
    };
  }
}

/**
 * 对 CloudBase 测试环境执行部署后冒烟校验（不跟踪重定向，逐路由验证状态码、防收录头与页面健康度）。
 */
export async function runStagingSmoke({
  baseUrl,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  const normalizedBase = normalizeBaseUrl(baseUrl);
  const targets = [
    { path: '/', kind: 'redirect' },
    { path: '/dashboard', kind: 'page' },
    { path: '/rooms', kind: 'page' },
    { path: '/login', kind: 'page' },
    { path: '/favicon.ico', kind: 'asset' },
  ];

  const checks = [];
  for (const target of targets) {
    checks.push(await checkTarget(target, normalizedBase, fetchImpl, timeoutMs));
  }

  return {
    ok: checks.every((item) => item.ok),
    baseUrl: normalizedBase,
    checks,
  };
}

function isDirectRun() {
  const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
  const self = fileURLToPath(import.meta.url);
  if (entry === self) return true;
  try {
    return entry !== '' && realpathSync(entry) === realpathSync(self);
  } catch {
    return false;
  }
}

async function main() {
  const { url } = parseCliArgs(process.argv.slice(2), process.env);
  if (!url) {
    console.error('用法: pnpm smoke:staging -- --url https://<测试环境域名>（或设置 STAGING_URL 环境变量）');
    process.exitCode = 1;
    return;
  }

  const result = await runStagingSmoke({ baseUrl: url });
  console.log(`测试环境冒烟目标: ${result.baseUrl}`);
  for (const item of result.checks) {
    const tag = item.ok ? 'PASS' : 'FAIL';
    const statusText = item.status == null ? 'ERR' : String(item.status);
    const detail = item.reason ? ` — ${item.reason}` : '';
    console.log(`[${tag}] ${item.path} (${statusText}, ${item.durationMs}ms)${detail}`);
  }

  const passedCount = result.checks.filter((item) => item.ok).length;
  console.log(`冒烟汇总: ${passedCount}/${result.checks.length} 通过`);
  if (!result.ok) {
    process.exitCode = 1;
  }
}

if (isDirectRun()) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
