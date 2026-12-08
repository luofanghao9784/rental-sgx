import { createHmac } from 'node:crypto';
import { encryptPii, hashPassword } from '../auth/auth-crypto';

/**
 * 测试环境种子员工账号（Issue #294）。
 *
 * 仅用于 CloudBase 测试环境容器首次启动时幂等创建「测试-勿用」管理员账号，
 * 让真实登录（NEXT_PUBLIC_PROTOTYPE_MODE=false）有可用的初始账号。
 * 不参与业务逻辑，不写任何真实个人数据。
 */

/** 种子账号展示名：必须带「测试-勿用」前缀（工程红线）。 */
export const STAGING_SEED_NAME = '测试-勿用·系统管理员';

/** 种子账号手机号：测试-勿用假号码，仅用于满足 phone_cipher/phone_blind_index 非空约束。 */
export const STAGING_SEED_PHONE = '13200000000';

/** 默认用户名：ASCII 小写字母 + 下划线，满足 P-01 §6.1 的用户名格式。 */
export const DEFAULT_STAGING_SEED_USERNAME = 'test_admin';

export type SeedRoleCode = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER';

const PASSWORD_MIN_LENGTH = 12;
const PASSWORD_MAX_LENGTH = 64;
const PASSWORD_CATEGORY_PATTERNS: readonly RegExp[] = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/];

const DEV_PII_KEY_FALLBACK = 'sgx-dev-internal-pii-aes-256-key!';

/** 与 external-auth 的 blindIndex 保持同一算法：HMAC-SHA256(AUTH_PII_KEY, 归一化值)。 */
function getPiiKey(): string {
  return process.env.AUTH_PII_KEY || DEV_PII_KEY_FALLBACK;
}

/** 归一化手机号：去掉空白与连接符，只保留数字，保证盲索引稳定。 */
export function normalizeSeedPhone(phone: string): string {
  return phone.replace(/\D/g, '');
}

/** 手机号盲索引（与登录无关，仅为满足唯一约束与后续查重口径）。 */
export function seedPhoneBlindIndex(phone: string): string {
  return createHmac('sha256', getPiiKey())['update'](normalizeSeedPhone(phone)).digest('hex');
}

/** 姓名盲索引。 */
export function seedNameBlindIndex(name: string): string {
  return createHmac('sha256', getPiiKey())['update'](name.trim()).digest('hex');
}

/**
 * 校验种子账号密码复杂度（P-01 §8 TBD-AUTH-05 的已确认下限）：
 * 12–64 位，且至少包含小写字母 / 大写字母 / 数字 / 符号中的三类。
 */
export function assertSeedPassword(password: string): void {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
    throw new Error(`种子账号密码长度必须为 ${PASSWORD_MIN_LENGTH}-${PASSWORD_MAX_LENGTH} 位`);
  }
  const categories = PASSWORD_CATEGORY_PATTERNS.filter((pattern) => pattern.test(password)).length;
  if (categories < 3) {
    throw new Error('种子账号密码必须至少包含小写字母、大写字母、数字、符号中的三类');
  }
}

/** 用户名格式：3–32 位，字母开头，只允许字母、数字、下划线。 */
export function assertSeedUsername(username: string): void {
  if (!/^[A-Za-z][A-Za-z0-9_]{2,31}$/.test(username)) {
    throw new Error('种子账号用户名必须为 3-32 位、字母开头，仅允许字母、数字与下划线');
  }
}

export interface StaffSeedInput {
  username?: string;
  password: string;
  displayName?: string;
  phone?: string;
  roles?: SeedRoleCode[];
}

export interface StaffSeedData {
  username: string;
  passwordHash: string;
  nameCipher: string;
  nameBlindIndex: string;
  phoneCipher: string;
  phoneBlindIndex: string;
  status: 'ACTIVE';
  dataScopeMode: 'ALL_PROJECTS';
  roles: SeedRoleCode[];
}

/**
 * 生成种子员工账号的落库数据（纯函数，便于单测；不连数据库）。
 * 默认角色为 REGIONAL_MANAGER（管理员口径），数据范围为 ALL_PROJECTS。
 */
export function buildStaffSeedData(input: StaffSeedInput): StaffSeedData {
  const username = input.username ?? DEFAULT_STAGING_SEED_USERNAME;
  assertSeedUsername(username);
  assertSeedPassword(input.password);
  const displayName = input.displayName ?? STAGING_SEED_NAME;
  if (!displayName.startsWith('测试-勿用')) throw new Error('种子账号展示名必须带「测试-勿用」前缀');
  const phone = input.phone ?? STAGING_SEED_PHONE;
  const roles = input.roles && input.roles.length > 0 ? [...new Set(input.roles)] : (['REGIONAL_MANAGER'] as SeedRoleCode[]);
  return {
    username,
    passwordHash: hashPassword(input.password),
    nameCipher: encryptPii(displayName),
    nameBlindIndex: seedNameBlindIndex(displayName),
    phoneCipher: encryptPii(normalizeSeedPhone(phone)),
    phoneBlindIndex: seedPhoneBlindIndex(phone),
    status: 'ACTIVE',
    dataScopeMode: 'ALL_PROJECTS',
    roles,
  };
}