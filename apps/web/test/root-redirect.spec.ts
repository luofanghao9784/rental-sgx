import { describe, expect, it } from 'vitest';
import { GET } from '../src/app/route';

describe('根路径 307 重定向（Issue #294 测试环境冒烟契约）', () => {
  it('返回 307 且 Location 指向 /dashboard', () => {
    const response = GET();
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('/dashboard');
  });

  it('携带防收录响应头', () => {
    const response = GET();
    expect(String(response.headers.get('x-robots-tag')).includes('noindex')).toBe(true);
  });
});
