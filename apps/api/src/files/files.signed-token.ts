import { createHmac, timingSafeEqual } from 'node:crypto';
import { DomainHttpException } from '../common/http-envelope';

/** 受控流短时令牌载荷（P-02 §4.3/§6.2）：不包含 objectKey、文件名或任何 PII。 */
export interface StreamTokenPayload {
  readonly fileId: string;
  readonly actionCode: string;
  readonly actorType: 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT';
  readonly actorId: string;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
}

const TOKEN_VERSION = 1;

function encodePayload(input: StreamTokenPayload): string {
  return Buffer.from(JSON.stringify({ v: TOKEN_VERSION, ...input }), 'utf8').toString('base64url');
}

function signPayload(encoded: string, secret: string): string {
  return createHmac('sha256', secret)['update'](encoded, 'utf8').digest('base64url');
}

export function signStreamToken(input: StreamTokenPayload, secret: string): string {
  const encoded = encodePayload(input);
  return `${encoded}.${signPayload(encoded, secret)}`;
}

/** 验签 + 有效期校验（[issuedAt, expiresAt) 左闭右开）：篡改/格式非法 403 AUTH_FORBIDDEN，过期 403 FILE_URL_EXPIRED；禁 404。 */
export function verifyStreamToken(token: string, secret: string, nowMs: number): StreamTokenPayload {
  const parts = token.split('.');
  if (parts.length !== 2) throw invalidToken();
  const [encoded, signature] = parts as [string, string];
  if (!encoded || !signature) throw invalidToken();
  const expected = Buffer.from(signPayload(encoded, secret), 'utf8');
  const given = Buffer.from(signature, 'utf8');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw invalidToken();
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    throw invalidToken();
  }
  if (!isStreamTokenPayload(parsed)) throw invalidToken();
  if (nowMs < parsed.issuedAtMs) throw invalidToken();
  if (nowMs >= parsed.expiresAtMs) throw new DomainHttpException(403, 'FILE_URL_EXPIRED', '短时签名下载链接已过期');
  return parsed;
}

function invalidToken(): DomainHttpException {
  return new DomainHttpException(403, 'AUTH_FORBIDDEN', '短时签名下载令牌无效');
}

function isStreamTokenPayload(value: unknown): value is StreamTokenPayload {
  if (typeof value !== 'object' || value === null) return false;
  const payload = value as Record<string, unknown>;
  return (
    payload.v === TOKEN_VERSION &&
    typeof payload.fileId === 'string' && payload.fileId.length > 0 &&
    typeof payload.actionCode === 'string' && payload.actionCode.length > 0 &&
    (payload.actorType === 'INTERNAL_STAFF' || payload.actorType === 'EXTERNAL_SUBJECT') &&
    typeof payload.actorId === 'string' && payload.actorId.length > 0 &&
    typeof payload.issuedAtMs === 'number' && Number.isFinite(payload.issuedAtMs) &&
    typeof payload.expiresAtMs === 'number' && Number.isFinite(payload.expiresAtMs) &&
    payload.issuedAtMs < payload.expiresAtMs
  );
}
