import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { DomainHttpException } from '../common/http-envelope';

const DEV_JWT_SECRET = 'sgx-dev-internal-auth-jwt-secret-change-me';
const DEV_PII_KEY = 'sgx-dev-internal-pii-aes-256-key!';
export interface AuthJwtClaims { sub: string; sid: string; actorType: string; tv: number; aud: string; jti?: string; iat: number; exp: number; }

const getJwtSecret = () => process.env.AUTH_JWT_SECRET || DEV_JWT_SECRET;
const getPiiKey = () => createHash('sha256')['update'](process.env.AUTH_PII_KEY || DEV_PII_KEY).digest();
export const sha256Hex = (value: string) => createHash('sha256')['update'](value).digest('hex');
/** PII 盲索引：HMAC-SHA256(sha256(AUTH_PII_KEY), 归一化值)，与加密共用同一主密钥来源。 */
export const blindIndexPii = (normalizedValue: string) => createHmac('sha256', getPiiKey())['update'](normalizedValue).digest('hex');

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  return `scrypt$${salt}$${scryptSync(password, salt, 64).toString('hex')}`;
}
export function verifyPassword(password: string, storedHash: string): boolean {
  const [alg, salt, expectedHex] = storedHash.split('$');
  if (alg !== 'scrypt' || !salt || !expectedHex) return false;
  const derived = scryptSync(password, salt, 64), expected = Buffer.from(expectedHex, 'hex');
  return derived.length === expected.length && timingSafeEqual(derived, expected);
}
export function encryptPii(plaintext: string): string {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', getPiiKey(), iv);
  const enc = Buffer.concat([cipher['update'](plaintext, 'utf8'), cipher.final()]);
  return `gcm:${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${enc.toString('hex')}`;
}
export function decryptPii(ciphertext: string): string {
  if (!ciphertext.startsWith('gcm:')) return ciphertext;
  const [, ivHex, tagHex, dataHex] = ciphertext.split(':');
  if (!ivHex || !tagHex || !dataHex) return '';
  const decipher = createDecipheriv('aes-256-gcm', getPiiKey(), Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([decipher['update'](Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
}
export function signAuthJwt(claims: Omit<AuthJwtClaims, 'iat' | 'exp'>, nowSec: number, ttlSeconds: number, secret = getJwtSecret()): string {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ ...claims, iat: nowSec, exp: nowSec + ttlSeconds })).toString('base64url');
  return `${h}.${p}.${createHmac('sha256', secret)['update'](`${h}.${p}`).digest('base64url')}`;
}
export function verifyAuthJwt(token: string, nowSec: number, expectedAud: string, secret = getJwtSecret()): AuthJwtClaims {
  const parts = token.split('.');
  if (parts.length !== 3) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '无效的认证凭据');
  const [h, p, sig] = parts;
  const expected = createHmac('sha256', secret)['update'](`${h}.${p}`).digest(), actual = Buffer.from(sig, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '认证凭据签名无效');
  let parsed: AuthJwtClaims;
  try { parsed = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as AuthJwtClaims; }
  catch { throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '认证凭据格式无效'); }
  if (!parsed || typeof parsed.sub !== 'string' || typeof parsed.sid !== 'string' || parsed.actorType !== 'INTERNAL_STAFF' || parsed.aud !== expectedAud || typeof parsed.tv !== 'number' || typeof parsed.exp !== 'number') {
    throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '认证凭据载荷无效');
  }
  if (nowSec >= parsed.exp) throw new DomainHttpException(401, 'AUTH_TOKEN_EXPIRED', '登录凭据已过期');
  return parsed;
}
