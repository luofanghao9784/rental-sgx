import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseCliArgs, runStagingSmoke } from '../smoke-staging.mjs';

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
