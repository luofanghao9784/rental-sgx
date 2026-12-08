import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseCliArgs, parseStaffArgs, runApiSmoke, runStagingSmoke } from '../smoke-staging.mjs';

const FAKE_BASE_URL = 'https://staging.example.invalid';

function createMockResponse({
  status = 200,
  headers = {},
  body = '<!doctype html><html><body>ok</body></html>',
} = {}) {
  const normalizedHeaders = new Headers({
    'x-robots-tag': 'noindex, nofollow',
    ...headers,
  });
  return {
    status,
    headers: normalizedHeaders,
    async text() {
      return body;
    },
  };
}

function createHealthyFetchMock(overrides = {}, recordedInits = []) {
  return async (url, init = {}) => {
    recordedInits.push({ url, init });
    const pathname = new URL(url).pathname;
    if (overrides[pathname]) {
      return overrides[pathname];
    }
    if (pathname === '/') {
      return createMockResponse({
        status: 307,
        headers: { location: '/dashboard' },
      });
    }
    if (pathname === '/favicon.ico') {
      return createMockResponse({
        status: 200,
        headers: { 'content-type': 'image/x-icon' },
        body: '',
      });
    }
    return createMockResponse({
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: '<html><body><main>时光序保租房</main></body></html>',
    });
  };
}

describe('CloudBase 测试环境部署后冒烟校验', () => {
  it('全路由正常且带 X-Robots-Tag: noindex, nofollow 时 5 项全通过，并使用 redirect: manual', async () => {
    const recordedInits = [];
    const result = await runStagingSmoke({
      baseUrl: `${FAKE_BASE_URL}/`,
      fetchImpl: createHealthyFetchMock({}, recordedInits),
    });

    assert.equal(result.ok, true);
    assert.equal(result.baseUrl, FAKE_BASE_URL);
    assert.equal(result.checks.length, 5);
    assert.ok(result.checks.every((item) => item.ok));
    assert.equal(recordedInits.length, 5);
    assert.ok(recordedInits.every((entry) => entry.init.redirect === 'manual'));
  });

  it('根路径未重定向到 /dashboard 时判定失败并给出原因', async () => {
    const result = await runStagingSmoke({
      baseUrl: FAKE_BASE_URL,
      fetchImpl: createHealthyFetchMock({
        '/': createMockResponse({ status: 200 }),
      }),
    });

    assert.equal(result.ok, false);
    const rootCheck = result.checks.find((item) => item.path === '/');
    assert.equal(rootCheck?.ok, false);
    assert.match(rootCheck?.reason || '', /307|308|重定向/);

    const wrongTargetResult = await runStagingSmoke({
      baseUrl: FAKE_BASE_URL,
      fetchImpl: createHealthyFetchMock({
        '/': createMockResponse({ status: 307, headers: { location: '/other' } }),
      }),
    });
    assert.equal(wrongTargetResult.ok, false);
    assert.match(
      wrongTargetResult.checks.find((item) => item.path === '/')?.reason || '',
      /\/dashboard/,
    );
  });

  it('任意页面缺失 X-Robots-Tag: noindex, nofollow 时判定失败', async () => {
    const headersWithoutRobots = new Headers({
      'content-type': 'text/html; charset=utf-8',
    });
    const result = await runStagingSmoke({
      baseUrl: FAKE_BASE_URL,
      fetchImpl: createHealthyFetchMock({
        '/dashboard': {
          status: 200,
          headers: headersWithoutRobots,
          async text() {
            return '<html><body>ok</body></html>';
          },
        },
      }),
    });

    assert.equal(result.ok, false);
    const dashboardCheck = result.checks.find((item) => item.path === '/dashboard');
    assert.equal(dashboardCheck?.ok, false);
    assert.match(dashboardCheck?.reason || '', /X-Robots-Tag|noindex/i);
  });

  it('页面 HTML 包含 __next_error__ 或 NEXT_NOT_FOUND 时判定失败', async () => {
    const nextErrorResult = await runStagingSmoke({
      baseUrl: FAKE_BASE_URL,
      fetchImpl: createHealthyFetchMock({
        '/rooms': createMockResponse({
          status: 200,
          body: '<html><script>self.__next_error__</script></html>',
        }),
      }),
    });
    assert.equal(nextErrorResult.ok, false);
    assert.equal(nextErrorResult.checks.find((item) => item.path === '/rooms')?.ok, false);

    const notFoundResult = await runStagingSmoke({
      baseUrl: FAKE_BASE_URL,
      fetchImpl: createHealthyFetchMock({
        '/login': createMockResponse({
          status: 200,
          body: '<html><div>NEXT_NOT_FOUND</div></html>',
        }),
      }),
    });
    assert.equal(notFoundResult.ok, false);
    assert.equal(notFoundResult.checks.find((item) => item.path === '/login')?.ok, false);
  });

  it('/favicon.ico 返回 404 或非图标 content-type 时判定失败', async () => {
    const notFoundResult = await runStagingSmoke({
      baseUrl: FAKE_BASE_URL,
      fetchImpl: createHealthyFetchMock({
        '/favicon.ico': createMockResponse({ status: 404 }),
      }),
    });
    assert.equal(notFoundResult.ok, false);
    assert.equal(notFoundResult.checks.find((item) => item.path === '/favicon.ico')?.ok, false);

    const wrongTypeResult = await runStagingSmoke({
      baseUrl: FAKE_BASE_URL,
      fetchImpl: createHealthyFetchMock({
        '/favicon.ico': createMockResponse({
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
      }),
    });
    assert.equal(wrongTypeResult.ok, false);
    assert.equal(wrongTypeResult.checks.find((item) => item.path === '/favicon.ico')?.ok, false);
  });

  it('非法 baseUrl（空字符串或非 http/https）时抛出清晰错误', async () => {
    await assert.rejects(
      () => runStagingSmoke({ baseUrl: '', fetchImpl: createHealthyFetchMock() }),
      /URL|http/,
    );
    await assert.rejects(
      () => runStagingSmoke({ baseUrl: 'ftp://staging.example.invalid', fetchImpl: createHealthyFetchMock() }),
      /http/,
    );
  });

  it('parseCliArgs 支持 --url、--url= 与 env.STAGING_URL 回退', () => {
    assert.deepEqual(parseCliArgs(['--url', FAKE_BASE_URL], {}), { url: FAKE_BASE_URL });
    assert.deepEqual(parseCliArgs([`--url=${FAKE_BASE_URL}`], {}), { url: FAKE_BASE_URL });
    assert.deepEqual(parseCliArgs([], { STAGING_URL: FAKE_BASE_URL }), { url: FAKE_BASE_URL });
    assert.deepEqual(parseCliArgs(['--', '--url', FAKE_BASE_URL], {}), { url: FAKE_BASE_URL });
  });
});

const VALID_STAFF = { username: 'test_admin', password: '测试-勿用·Staging1!' };

function createJsonResponse(status, payload) {
  return {
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    async json() {
      return payload;
    },
  };
}

function createApiFetchMock({ loginStatus = 200, loginProfile = { accountStatus: 'ACTIVE', roles: ['REGIONAL_MANAGER'] }, wrongPasswordStatus = 401 } = {}, recorded = []) {
  return async (url, init = {}) => {
    recorded.push({ url, init });
    const pathname = new URL(url).pathname;
    if (pathname === '/api/v1/health') {
      return createJsonResponse(200, { success: true, data: { status: 'ok' }, meta: null });
    }
    if (pathname === '/api/v1/auth/login') {
      const body = JSON.parse(String(init.body ?? '{}'));
      if (body.password === VALID_STAFF.password && loginStatus === 200) {
        return createJsonResponse(200, {
          success: true,
          data: { accessToken: 'access-token-01', profile: loginProfile },
          meta: null,
        });
      }
      return createJsonResponse(wrongPasswordStatus, {
        success: false,
        error: { code: 'AUTH_INVALID_CREDENTIALS', message: '账号或密码错误' },
        meta: null,
      });
    }
    if (pathname === '/api/v1/auth/me') {
      return createJsonResponse(200, { success: true, data: { accountStatus: 'ACTIVE' }, meta: null });
    }
    return createJsonResponse(404, { success: false, error: { code: 'NOT_FOUND' }, meta: null });
  };
}

describe('测试环境真实登录冒烟（Issue #294）', () => {
  it('健康检查、管理员登录、会话与错误口令拒绝全部通过时 ok=true', async () => {
    const recorded = [];
    const result = await runApiSmoke({
      baseUrl: FAKE_BASE_URL,
      username: VALID_STAFF.username,
      password: VALID_STAFF.password,
      fetchImpl: createApiFetchMock({}, recorded),
      healthWaitMs: 0,
    });

    assert.equal(result.ok, true);
    assert.deepEqual(
      result.checks.map((item) => item.path),
      ['/api/v1/health', '/api/v1/auth/login', '/api/v1/auth/me', '/api/v1/auth/login（错误口令）'],
    );
    assert.ok(result.checks.every((item) => item.ok));

    const loginInit = recorded.find(
      (entry) => new URL(entry.url).pathname === '/api/v1/auth/login' && String(entry.init.body).includes(VALID_STAFF.password),
    )?.init;
    assert.equal(loginInit?.method, 'POST');
    const meInit = recorded.find((entry) => new URL(entry.url).pathname === '/api/v1/auth/me')?.init;
    assert.equal(meInit?.headers?.authorization, 'Bearer access-token-01');
  });

  it('API 启动慢时会在 healthWaitMs 内重试健康检查', async () => {
    let attempts = 0;
    const flakyFetch = async (url, init) => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error('connect ECONNREFUSED');
      }
      return createApiFetchMock()(url, init);
    };
    const result = await runApiSmoke({
      baseUrl: FAKE_BASE_URL,
      username: VALID_STAFF.username,
      password: VALID_STAFF.password,
      fetchImpl: flakyFetch,
      healthWaitMs: 5000,
      retryDelayMs: 1,
    });

    assert.equal(result.ok, true);
    assert.ok(attempts >= 2);
  });

  it('API 不可达时健康检查失败并给出请求异常原因', async () => {
    const result = await runApiSmoke({
      baseUrl: FAKE_BASE_URL,
      username: VALID_STAFF.username,
      password: VALID_STAFF.password,
      fetchImpl: async () => {
        throw new Error('connect ECONNREFUSED');
      },
      healthWaitMs: 0,
    });

    assert.equal(result.ok, false);
    const healthCheck = result.checks.find((item) => item.path === '/api/v1/health');
    assert.equal(healthCheck?.ok, false);
    assert.match(healthCheck?.reason || '', /请求异常|ECONNREFUSED/);
    assert.equal(result.checks.find((item) => item.path === '/api/v1/auth/me')?.ok, false);
  });

  it('登录账号非 ACTIVE 时判定失败并说明状态', async () => {
    const result = await runApiSmoke({
      baseUrl: FAKE_BASE_URL,
      username: VALID_STAFF.username,
      password: VALID_STAFF.password,
      fetchImpl: createApiFetchMock({ loginProfile: { accountStatus: 'DISABLED', roles: ['REGIONAL_MANAGER'] } }),
      healthWaitMs: 0,
    });

    assert.equal(result.ok, false);
    const loginCheck = result.checks.find((item) => item.path === '/api/v1/auth/login');
    assert.equal(loginCheck?.ok, false);
    assert.match(loginCheck?.reason || '', /ACTIVE|DISABLED/);
  });

  it('错误口令未被拒绝（返回 200）时判定失败，防止原型放行被当成真实登录', async () => {
    const result = await runApiSmoke({
      baseUrl: FAKE_BASE_URL,
      username: VALID_STAFF.username,
      password: VALID_STAFF.password,
      fetchImpl: createApiFetchMock({ wrongPasswordStatus: 200 }),
      healthWaitMs: 0,
    });

    assert.equal(result.ok, false);
    const wrongCheck = result.checks.find((item) => item.path === '/api/v1/auth/login（错误口令）');
    assert.equal(wrongCheck?.ok, false);
    assert.match(wrongCheck?.reason || '', /401/);
  });

  it('parseStaffArgs 支持命令行参数与 env 回退', () => {
    assert.deepEqual(parseStaffArgs(['--staff-username', 'test_admin', '--staff-password=pass-01'], {}), {
      staffUsername: 'test_admin',
      staffPassword: 'pass-01',
    });
    assert.deepEqual(
      parseStaffArgs([], { STAGING_STAFF_USERNAME: 'test_admin', STAGING_STAFF_PASSWORD: 'pass-01' }),
      { staffUsername: 'test_admin', staffPassword: 'pass-01' },
    );
    assert.deepEqual(parseStaffArgs([], {}), { staffUsername: '', staffPassword: '' });
  });
});
