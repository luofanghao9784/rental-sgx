import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { signAuthJwt, verifyAuthJwt } from '../../src/auth/auth-crypto';

export const LoginResponseDataSchema = z.object({
  sessionId: z.string().uuid(), accessToken: z.string().min(1), refreshToken: z.string().min(1), expiresInSeconds: z.number().int().positive(),
  profile: z.object({
    memberId: z.string().uuid(), sessionId: z.string().uuid(), displayName: z.string().min(1), accountStatus: z.literal('ACTIVE'),
    roles: z.array(z.enum(['LEASING', 'FINANCE', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER'])),
    projectId: z.string().uuid().nullable(), projectName: z.string().nullable(),
    projectScope: z.object({ mode: z.enum(['ALL_PROJECTS', 'ASSIGNED_PROJECTS']), projectIds: z.array(z.string().uuid()) }),
    permissions: z.array(z.string()),
  }),
});
export const RefreshResponseDataSchema = z.object({ accessToken: z.string().min(1), refreshToken: z.string().min(1), expiresInSeconds: z.number().int().positive() });
export const LogoutResponseDataSchema = z.object({ revoked: z.literal(true), sessionId: z.string().uuid() });
export const StaffStatusResponseDataSchema = z.object({ staffId: z.string().uuid(), status: z.enum(['ACTIVE', 'DISABLED', 'RESIGNED']), revokedSessionCount: z.number().int().nonnegative(), version: z.number().int().nonnegative() });

describe('内部认证契约与时钟边界', () => {
  it('JWT 校验应遵守左闭右开 [iat, exp) 边界且匹配受众', () => {
    const token = signAuthJwt({ sub: 'u1', sid: 's1', actorType: 'INTERNAL_STAFF', tv: 0, aud: 'sgx-internal-api' }, 1000, 60, 'test-secret');
    expect(verifyAuthJwt(token, 1000, 'sgx-internal-api', 'test-secret').sub).toBe('u1');
    expect(verifyAuthJwt(token, 1059, 'sgx-internal-api', 'test-secret').sid).toBe('s1');
    expect(() => verifyAuthJwt(token, 1060, 'sgx-internal-api', 'test-secret')).toThrowError();
    expect(() => verifyAuthJwt(token, 1000, 'wrong-aud', 'test-secret')).toThrowError();
  });
  it('响应契约 Schema 应与 P-01 §6.2 与既有前端兼容', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(LoginResponseDataSchema.parse({ sessionId: id, accessToken: 'at', refreshToken: 'rt', expiresInSeconds: 900, profile: { memberId: id, sessionId: id, displayName: '测*******', accountStatus: 'ACTIVE', roles: ['LEASING'], projectId: null, projectName: null, projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [] }, permissions: [] } }).profile.memberId).toBe(id);
    expect(LogoutResponseDataSchema.parse({ revoked: true, sessionId: id }).revoked).toBe(true);
    expect(RefreshResponseDataSchema.parse({ accessToken: 'a', refreshToken: 'r', expiresInSeconds: 900 }).accessToken).toBe('a');
    expect(StaffStatusResponseDataSchema.parse({ staffId: id, status: 'DISABLED', revokedSessionCount: 1, version: 1 }).version).toBe(1);
  });
});

/**
 * P-01 §4/§6.2：`mustChangePassword` 为登录响应与 `/auth/change-password` 响应的必填字段。
 * 既有 `LoginResponseDataSchema` 及其上方断言行受测试文件「只增不减」冻结保持原样，
 * 新字段以严格 Schema 单独覆盖；登录/改密集成测试使用以下 Schema 校验真实响应。
 */
export const LoginResponseWithMustChangePasswordDataSchema = LoginResponseDataSchema.extend({
  mustChangePassword: z.boolean(),
  profile: LoginResponseDataSchema.shape.profile.extend({ mustChangePassword: z.boolean() }),
});
export const ChangePasswordResponseDataSchema = LoginResponseWithMustChangePasswordDataSchema.extend({
  mustChangePassword: z.literal(false),
});

describe('首次登录强制改密契约（P-01 §4/§6.2/AC-8）', () => {
  const id = '22222222-2222-4222-8222-222222222222';
  const basePayload = (mustChangePassword: boolean) => ({
    sessionId: id, accessToken: 'at', refreshToken: 'rt', expiresInSeconds: 900, mustChangePassword,
    profile: {
      memberId: id, sessionId: id, displayName: '测*******', accountStatus: 'ACTIVE' as const,
      roles: ['LEASING' as const], projectId: null, projectName: null,
      projectScope: { mode: 'ASSIGNED_PROJECTS' as const, projectIds: [] }, permissions: [], mustChangePassword,
    },
  });
  it('登录响应必须携带布尔 mustChangePassword 且 profile 同步暴露', () => {
    expect(LoginResponseWithMustChangePasswordDataSchema.parse(basePayload(true)).mustChangePassword).toBe(true);
    expect(LoginResponseWithMustChangePasswordDataSchema.parse(basePayload(false)).profile.mustChangePassword).toBe(false);
    const missingTopLevel = { ...basePayload(true) } as Record<string, unknown>;
    delete missingTopLevel.mustChangePassword;
    expect(() => LoginResponseWithMustChangePasswordDataSchema.parse(missingTopLevel)).toThrowError();
  });
  it('改密成功响应必须为新会话且 mustChangePassword 恒为 false', () => {
    const payload = basePayload(false);
    expect(ChangePasswordResponseDataSchema.parse(payload).mustChangePassword).toBe(false);
    expect(() => ChangePasswordResponseDataSchema.parse(basePayload(true))).toThrowError();
  });
});
