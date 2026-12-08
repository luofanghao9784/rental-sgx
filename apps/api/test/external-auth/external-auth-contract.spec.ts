import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { signAuthJwt } from '../../src/auth/auth-crypto';
import {
  DEFAULT_CAPABILITY_SWITCHES,
  EXTERNAL_ACCESS_TOKEN_AUDIENCE,
  EXTERNAL_REFRESH_TOKEN_AUDIENCE,
} from '../../src/external-auth/external-auth.constants';
import { verifyExternalJwt } from '../../src/external-auth/external-auth.guards';

export const ExternalLoginResponseDataSchema = z.object({
  sessionId: z.string().uuid(),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  expiresInSeconds: z.number().int().positive(),
  profile: z.object({
    subjectId: z.string().uuid(),
    sessionId: z.string().uuid(),
    subjectType: z.enum(['CLIENT_READONLY', 'TENANT']),
    displayName: z.string().min(1),
    phoneMasked: z.string().min(1),
    accountStatus: z.literal('ACTIVE'),
    projectIds: z.array(z.string().uuid()),
    tenantProfileId: z.string().uuid().nullable(),
    entrustParty: z
      .object({
        id: z.string().uuid(),
        oralName: z.string().min(1),
        agreementPartyName: z.string().min(1),
        verificationStatus: z.enum(['PENDING_VERIFICATION', 'VERIFIED']),
      })
      .nullable(),
    switches: z.object({
      entrustCanViewOriginalDocs: z.boolean(),
      tenantOnlinePaymentExemptApproval: z.boolean(),
    }),
  }),
});

describe('外部主体认证契约、开关默认值与 JWT 边界（P-05 §3/§4/§6）', () => {
  it('JWT 校验应遵守 [iat, exp) 边界、外部受众与 actorType 隔离', () => {
    const token = signAuthJwt(
      { sub: 'e1', sid: 's1', actorType: 'EXTERNAL_SUBJECT', subjectType: 'TENANT', tv: 0, aud: EXTERNAL_ACCESS_TOKEN_AUDIENCE } as never,
      1000,
      60,
      'test-secret',
    );
    expect(verifyExternalJwt(token, 1000, EXTERNAL_ACCESS_TOKEN_AUDIENCE, 'test-secret').sub).toBe('e1');
    expect(verifyExternalJwt(token, 1059, EXTERNAL_ACCESS_TOKEN_AUDIENCE, 'test-secret').subjectType).toBe('TENANT');
    expect(() => verifyExternalJwt(token, 1060, EXTERNAL_ACCESS_TOKEN_AUDIENCE, 'test-secret')).toThrowError();
    expect(() => verifyExternalJwt(token, 1000, EXTERNAL_REFRESH_TOKEN_AUDIENCE, 'test-secret')).toThrowError();

    const internalToken = signAuthJwt(
      { sub: 'u1', sid: 's1', actorType: 'INTERNAL_STAFF', tv: 0, aud: EXTERNAL_ACCESS_TOKEN_AUDIENCE },
      1000,
      60,
      'test-secret',
    );
    expect(() => verifyExternalJwt(internalToken, 1000, EXTERNAL_ACCESS_TOKEN_AUDIENCE, 'test-secret')).toThrowError();
  });

  it('能力开关默认值与响应契约应符合 #25/#26 与 P-05 §6.2', () => {
    expect(DEFAULT_CAPABILITY_SWITCHES).toEqual({
      entrustCanViewOriginalDocs: false,
      tenantOnlinePaymentExemptApproval: true,
    });
    const id = '11111111-1111-4111-8111-111111111111';
    const parsed = ExternalLoginResponseDataSchema.parse({
      sessionId: id,
      accessToken: 'at',
      refreshToken: 'rt',
      expiresInSeconds: 900,
      profile: {
        subjectId: id,
        sessionId: id,
        subjectType: 'CLIENT_READONLY',
        displayName: '测*******',
        phoneMasked: '138****0001',
        accountStatus: 'ACTIVE',
        projectIds: [id],
        tenantProfileId: null,
        entrustParty: {
          id,
          oralName: '测试-勿用-贵州科学城产业集团',
          agreementPartyName: '测试-勿用-贵阳高新智慧运营管理有限公司',
          verificationStatus: 'PENDING_VERIFICATION',
        },
        switches: DEFAULT_CAPABILITY_SWITCHES,
      },
    });
    expect(parsed.profile.entrustParty?.verificationStatus).toBe('PENDING_VERIFICATION');
  });
});
