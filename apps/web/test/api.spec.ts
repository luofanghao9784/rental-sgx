import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiClientError,
  IDEMPOTENCY_KEY_MIN_LENGTH,
  apiDownloadFile,
  apiRequest,
  generateIdempotencyKey,
} from '@/lib/api';
import { getAuthSessionEpoch, resetAuthSessionMirrorForTest, startAuthSession } from '@/lib/auth-session';

interface CapturedRequest {
  url: string;
  init: RequestInit;
}

let captured: CapturedRequest[] = [];
let responses: Response[] = [];

function installFetch(): void {
  captured = [];
  responses = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    captured.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error(`没有为 ${url} 准备响应`);
    return Promise.resolve(next);
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function successEnvelope<T>(data: T) {
  return {
    success: true,
    data,
    meta: { requestId: 'req-1', timestamp: '2026-12-07T00:00:00.000Z', pagination: null },
  };
}

function errorEnvelope(code: string, message: string) {
  return {
    success: false,
    error: { code, message },
    meta: { requestId: 'req-1', timestamp: '2026-12-07T00:00:00.000Z', pagination: null },
  };
}

function headerOf(index: number, name: string): string | null {
  const headers = captured[index].init.headers as Record<string, string> | undefined;
  return headers?.[name] ?? null;
}

beforeEach(() => {
  window.localStorage.clear();
  // 上一条用例可能留下内存里的会话镜像，必须回到「未登录」再开始。
  resetAuthSessionMirrorForTest();
  installFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('幂等键', () => {
  it('长度不低于工程红线要求', () => {
    expect(generateIdempotencyKey().length).toBeGreaterThanOrEqual(IDEMPOTENCY_KEY_MIN_LENGTH);
  });

  it('每次生成都不同', () => {
    const keys = new Set([generateIdempotencyKey(), generateIdempotencyKey(), generateIdempotencyKey()]);

    expect(keys.size).toBe(3);
  });

  it('没有 crypto.randomUUID 时仍然满足长度要求', () => {
    const cryptoRef = globalThis.crypto as { randomUUID?: () => string };
    const original = cryptoRef.randomUUID;
    delete cryptoRef.randomUUID;
    try {
      expect(generateIdempotencyKey().length).toBeGreaterThanOrEqual(IDEMPOTENCY_KEY_MIN_LENGTH);
    } finally {
      cryptoRef.randomUUID = original;
    }
  });
});

describe('请求头', () => {
  it('未登录的 GET 不带鉴权头，也不带幂等键', async () => {
    responses.push(jsonResponse(successEnvelope({ ok: 1 })));

    await apiRequest('/api/v1/rooms');

    expect(headerOf(0, 'Authorization')).toBeNull();
    expect(headerOf(0, 'Idempotency-Key')).toBeNull();
  });

  it('登录后带 Bearer 令牌', async () => {
    startAuthSession('s1', 'access-1', 'refresh-1');
    responses.push(jsonResponse(successEnvelope({ ok: 1 })));

    await apiRequest('/api/v1/rooms');

    expect(headerOf(0, 'Authorization')).toBe('Bearer access-1');
  });

  it('写接口打开 withIdempotency 后带幂等键，长度达标', async () => {
    responses.push(jsonResponse(successEnvelope({ ok: 1 })));

    await apiRequest('/api/v1/bills', { method: 'POST', body: { amount: '1200.00' }, withIdempotency: true });

    const key = headerOf(0, 'Idempotency-Key');
    expect(key).not.toBeNull();
    expect((key as string).length).toBeGreaterThanOrEqual(IDEMPOTENCY_KEY_MIN_LENGTH);
    expect(headerOf(0, 'Content-Type')).toBe('application/json');
  });

  it('写接口未打开 withIdempotency 时不带幂等键', async () => {
    responses.push(jsonResponse(successEnvelope({ ok: 1 })));

    await apiRequest('/api/v1/bills', { method: 'POST', body: { amount: '1200.00' } });

    expect(headerOf(0, 'Idempotency-Key')).toBeNull();
  });

  it('GET 即使打开 withIdempotency 也不带幂等键', async () => {
    responses.push(jsonResponse(successEnvelope({ ok: 1 })));

    await apiRequest('/api/v1/rooms', { withIdempotency: true });

    expect(headerOf(0, 'Idempotency-Key')).toBeNull();
  });
});

describe('响应处理', () => {
  it('成功时原样返回统一信封', async () => {
    responses.push(jsonResponse(successEnvelope({ id: 'b1' })));

    const result = await apiRequest<{ id: string }>('/api/v1/bills/b1');

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ id: 'b1' });
    expect(result.meta.pagination).toBeNull();
  });

  it('失败信封抛出带状态码与错误码的 ApiClientError', async () => {
    responses.push(jsonResponse(errorEnvelope('VALIDATION_ERROR', '金额必须为两位小数'), 400));

    await expect(apiRequest('/api/v1/bills', { method: 'POST', body: {} })).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: '金额必须为两位小数',
    });
  });

  it('204 返回成功信封且 data 为 undefined', async () => {
    responses.push(new Response(null, { status: 204 }));

    const result = await apiRequest('/api/v1/bills/b1', { method: 'DELETE' });

    expect(result.success).toBe(true);
    expect(result.data).toBeUndefined();
  });
});

describe('会话变更', () => {
  it('请求期间会话被换掉时抛 SESSION_CHANGED，不返回旧身份的结果', async () => {
    startAuthSession('s1', 'access-1', 'refresh-1');
    const epoch = getAuthSessionEpoch();
    responses.push(jsonResponse(successEnvelope({ id: 'b1' })));

    startAuthSession('s2', 'access-2', 'refresh-2');

    await expect(apiRequest('/api/v1/bills/b1', { sessionEpoch: epoch })).rejects.toMatchObject({
      status: 401,
      code: 'SESSION_CHANGED',
    });
    expect(captured).toEqual([]);
  });
});

describe('401 与令牌刷新', () => {
  it('没有刷新令牌时不发刷新请求，直接抛服务端错误码', async () => {
    startAuthSession('s1', 'access-1', null);
    responses.push(jsonResponse(errorEnvelope('UNAUTHORIZED', '登录已失效'), 401));

    await expect(apiRequest('/api/v1/rooms')).rejects.toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
    });
    expect(captured.map((item) => item.url)).toEqual(['/api/v1/rooms']);
  });

  it('刷新成功后用新令牌重发一次', async () => {
    startAuthSession('s1', 'access-1', 'refresh-1');
    responses.push(jsonResponse(errorEnvelope('UNAUTHORIZED', '过期'), 401));
    responses.push(jsonResponse(successEnvelope({ accessToken: 'access-2', refreshToken: 'refresh-2' })));
    responses.push(jsonResponse(successEnvelope({ id: 'b1' })));

    const result = await apiRequest<{ id: string }>('/api/v1/bills/b1');

    expect(result.data).toEqual({ id: 'b1' });
    expect(captured.map((item) => item.url)).toEqual([
      '/api/v1/bills/b1',
      '/api/v1/auth/refresh',
      '/api/v1/bills/b1',
    ]);
    expect(headerOf(2, 'Authorization')).toBe('Bearer access-2');
  });

  it('刷新被拒时清理本会话并抛 REFRESH_FAILED', async () => {
    startAuthSession('s1', 'access-1', 'refresh-1');
    responses.push(jsonResponse(errorEnvelope('UNAUTHORIZED', '过期'), 401));
    responses.push(jsonResponse(errorEnvelope('UNAUTHORIZED', '刷新令牌失效'), 401));

    await expect(apiRequest('/api/v1/rooms')).rejects.toMatchObject({ code: 'REFRESH_FAILED' });
    expect(window.localStorage.getItem('sgx_auth_session_v1')).toBeNull();
  });

  it('退出接口刷新被拒时不清会话，保留现场等服务端确认', async () => {
    startAuthSession('s1', 'access-1', 'refresh-1');
    responses.push(jsonResponse(errorEnvelope('UNAUTHORIZED', '过期'), 401));
    responses.push(jsonResponse(errorEnvelope('UNAUTHORIZED', '刷新令牌失效'), 401));

    await expect(apiRequest('/api/v1/auth/logout', { method: 'POST', body: {} })).rejects.toMatchObject({
      code: 'REFRESH_FAILED',
    });
    expect(window.localStorage.getItem('sgx_auth_session_v1')).not.toBeNull();
  });
});

describe('鉴权下载', () => {
  it('优先采用 Content-Disposition 的 UTF-8 文件名', async () => {
    startAuthSession('s1', 'access-1', 'refresh-1');
    const createObjectURL = vi.fn(() => 'blob:mock');
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    responses.push(
      new Response('a,b', {
        status: 200,
        headers: {
          'Content-Disposition': "attachment; filename*=UTF-8''%E6%B5%8B%E8%AF%95-%E5%8C%BA%E9%97%B4.csv",
        },
      }),
    );

    const filename = await apiDownloadFile('/api/v1/bills/export', '账单.csv');

    expect(filename).toBe('测试-区间.csv');
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    click.mockRestore();
  });

  it('下载失败时抛带服务端错误码的 ApiClientError', async () => {
    responses.push(jsonResponse(errorEnvelope('FORBIDDEN', '无权导出'), 403));

    await expect(apiDownloadFile('/api/v1/bills/export', '账单.csv')).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
      message: '无权导出',
    });
  });
});

describe('错误类型', () => {
  it('ApiClientError 同时带状态码、错误码与消息', () => {
    const error = new ApiClientError(409, 'CONFLICT', '版本冲突');

    expect(error).toBeInstanceOf(Error);
    expect(error.status).toBe(409);
    expect(error.code).toBe('CONFLICT');
    expect(error.message).toBe('版本冲突');
  });
});
