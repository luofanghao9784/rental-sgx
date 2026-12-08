import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_HEALTH_WAIT_MS = 30000;
const DEFAULT_RETRY_DELAY_MS = 1000;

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
 * 解析真实登录冒烟所需的测试-勿用管理员账号（Issue #294）。
 * 支持 `--staff-username/--staff-password` 以及 `STAGING_STAFF_USERNAME/STAGING_STAFF_PASSWORD` 回退。
 */
export function parseStaffArgs(argv, env = process.env) {
  let staffUsername = '';
  let staffPassword = '';
  for (let index = 0; index < argv.length; index += 1) {
    const arg = String(argv[index] ?? '');
    if (arg === '--staff-username' && index + 1 < argv.length) {
      staffUsername = String(argv[index + 1] ?? '').trim();
      index += 1;
      continue;
    }
    if (arg.startsWith('--staff-username=')) {
      staffUsername = arg.slice('--staff-username='.length).trim();
      continue;
    }
    if (arg === '--staff-password' && index + 1 < argv.length) {
      staffPassword = String(argv[index + 1] ?? '');
      index += 1;
      continue;
    }
    if (arg.startsWith('--staff-password=')) {
      staffPassword = arg.slice('--staff-password='.length);
    }
  }
  if (!staffUsername && env && typeof env.STAGING_STAFF_USERNAME === 'string') {
    staffUsername = env.STAGING_STAFF_USERNAME.trim();
  }
  if (!staffPassword && env && typeof env.STAGING_STAFF_PASSWORD === 'string') {
    staffPassword = env.STAGING_STAFF_PASSWORD;
  }
  return { staffUsername, staffPassword };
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

async function requestJson(fetchImpl, url, init, timeoutMs) {
  const startedAt = Date.now();
  try {
    const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    let json = null;
    try {
      json = await response.json();
    } catch {
      json = null;
    }
    return { response, json, durationMs: Date.now() - startedAt, error: null };
  } catch (error) {
    return { response: null, json: null, durationMs: Date.now() - startedAt, error };
  }
}

function describeError(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 真实登录冒烟（Issue #294）：
 *   1) /api/v1/health 在容器启动后重试等待 API 就绪；
 *   2) 测试-勿用管理员账号 POST /api/v1/auth/login 成功；
 *   3) 携带 accessToken GET /api/v1/auth/me 成功；
 *   4) 错误口令返回 401（证明登录校验真实生效，而非原型放行）。
 */
export async function runApiSmoke({
  baseUrl,
  username,
  password,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  healthWaitMs = DEFAULT_HEALTH_WAIT_MS,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
}) {
  const normalizedBase = normalizeBaseUrl(baseUrl);
  const checks = [];
  const healthPath = '/api/v1/health';

  // 1) 等待 API 就绪（CloudBase 容器同时启动 PG/API/Web，Web 先监听）。
  const deadline = Date.now() + healthWaitMs;
  let health = null;
  for (;;) {
    health = await requestJson(fetchImpl, `${normalizedBase}${healthPath}`, { method: 'GET' }, timeoutMs);
    const ok =
      health.response?.status === 200 &&
      health.json?.success === true &&
      String(health.json?.data?.status ?? '') === 'ok';
    if (ok || Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
  }
  const healthOk =
    health?.response?.status === 200 &&
    health?.json?.success === true &&
    String(health?.json?.data?.status ?? '') === 'ok';
  checks.push({
    path: healthPath,
    ok: healthOk,
    status: health?.response?.status ?? null,
    durationMs: health?.durationMs ?? 0,
    reason: healthOk
      ? ''
      : health?.error
        ? `请求异常: ${describeError(health.error)}`
        : `缺少 API 健康检查（HTTP ${health?.response?.status ?? 'ERR'}），容器内 API 可能未启动`,
  });

  // 2) 测试-勿用管理员账号真实登录。
  const loginPath = '/api/v1/auth/login';
  const login = await requestJson(
    fetchImpl,
    `${normalizedBase}${loginPath}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    },
    timeoutMs,
  );
  const accessToken = typeof login.json?.data?.accessToken === 'string' ? login.json.data.accessToken : '';
  const profileStatus = String(login.json?.data?.profile?.accountStatus ?? '');
  const roles = Array.isArray(login.json?.data?.profile?.roles) ? login.json.data.profile.roles : [];
  let loginOk = false;
  let loginReason = '';
  if (login.error) {
    loginReason = `请求异常: ${describeError(login.error)}`;
  } else if (login.response?.status !== 200) {
    loginReason = `期望登录成功（HTTP 200），实际为 ${login.response?.status ?? 'ERR'}`;
  } else if (login.json?.success !== true) {
    loginReason = '登录响应不是统一成功信封（success !== true）';
  } else if (!accessToken) {
    loginReason = '登录响应缺少 accessToken';
  } else if (profileStatus !== 'ACTIVE') {
    loginReason = `登录账号状态不是 ACTIVE（实际 ${profileStatus || '空'}）`;
  } else if (roles.length === 0) {
    loginReason = '登录账号没有任何内部角色';
  } else {
    loginOk = true;
  }
  checks.push({
    path: loginPath,
    ok: loginOk,
    status: login.response?.status ?? null,
    durationMs: login.durationMs,
    reason: loginReason,
  });

  // 3) 携带 accessToken 读取 /auth/me，验证会话可用。
  const mePath = '/api/v1/auth/me';
  let meOk = false;
  let meReason = '';
  let meStatus = null;
  let meDurationMs = 0;
  if (!loginOk) {
    meReason = '登录未通过，跳过 /auth/me 校验';
  } else {
    const me = await requestJson(
      fetchImpl,
      `${normalizedBase}${mePath}`,
      { method: 'GET', headers: { authorization: `Bearer ${accessToken}` } },
      timeoutMs,
    );
    meStatus = me.response?.status ?? null;
    meDurationMs = me.durationMs;
    if (me.error) {
      meReason = `请求异常: ${describeError(me.error)}`;
    } else if (meStatus !== 200) {
      meReason = `期望 HTTP 200，实际为 ${meStatus ?? 'ERR'}`;
    } else if (me.json?.success !== true || String(me.json?.data?.accountStatus ?? '') !== 'ACTIVE') {
      meReason = '会话接口未返回 ACTIVE 员工档案';
    } else {
      meOk = true;
    }
  }
  checks.push({ path: mePath, ok: meOk, status: meStatus, durationMs: meDurationMs, reason: meReason });

  // 4) 错误口令必须被拒绝（登录校验真实生效）。
  const wrongPath = '/api/v1/auth/login';
  const wrong = await requestJson(
    fetchImpl,
    `${normalizedBase}${wrongPath}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password: `${password}-wrong` }),
    },
    timeoutMs,
  );
  const wrongOk =
    !wrong.error && wrong.response?.status === 401 && wrong.json?.success === false;
  checks.push({
    path: `${wrongPath}（错误口令）`,
    ok: wrongOk,
    status: wrong.response?.status ?? null,
    durationMs: wrong.durationMs,
    reason: wrongOk
      ? ''
      : wrong.error
        ? `请求异常: ${describeError(wrong.error)}`
        : `期望错误口令返回 401 且 success=false，实际 HTTP ${wrong.response?.status ?? 'ERR'}`,
  });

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

  const { staffUsername, staffPassword } = parseStaffArgs(process.argv.slice(2), process.env);
  const pageResult = await runStagingSmoke({ baseUrl: url });
  const checks = [...pageResult.checks];

  console.log(`测试环境冒烟目标: ${pageResult.baseUrl}`);
  console.log('—— 页面与防收录 ——');
  for (const item of checks) {
    const tag = item.ok ? 'PASS' : 'FAIL';
    const statusText = item.status == null ? 'ERR' : String(item.status);
    const detail = item.reason ? ` — ${item.reason}` : '';
    console.log(`[${tag}] ${item.path} (${statusText}, ${item.durationMs}ms)${detail}`);
  }

  let apiOk = false;
  if (staffUsername && staffPassword) {
    const apiResult = await runApiSmoke({ baseUrl: url, username: staffUsername, password: staffPassword });
    apiOk = apiResult.ok;
    console.log('—— 真实登录（测试-勿用管理员账号） ——');
    for (const item of apiResult.checks) {
      const tag = item.ok ? 'PASS' : 'FAIL';
      const statusText = item.status == null ? 'ERR' : String(item.status);
      const detail = item.reason ? ` — ${item.reason}` : '';
      console.log(`[${tag}] ${item.path} (${statusText}, ${item.durationMs}ms)${detail}`);
    }
  } else {
    console.error('缺少 STAGING_STAFF_USERNAME / STAGING_STAFF_PASSWORD，无法验证真实登录');
  }

  const passedCount = checks.filter((item) => item.ok).length;
  console.log(`冒烟汇总: 页面 ${passedCount}/${checks.length} 通过，真实登录${apiOk ? '通过' : '未通过'}`);
  if (!pageResult.ok || !apiOk) {
    process.exitCode = 1;
  }
}

if (isDirectRun()) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}