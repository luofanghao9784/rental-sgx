import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanConcurrencyGuardViolations } from '../../src/common/concurrency';
import { decryptPii, verifyPassword } from '../../src/auth/auth-crypto';
import {
  DEFAULT_STAGING_SEED_USERNAME,
  STAGING_SEED_NAME,
  STAGING_SEED_PHONE,
  assertSeedPassword,
  assertSeedUsername,
  buildStaffSeedData,
  normalizeSeedPhone,
  seedNameBlindIndex,
  seedPhoneBlindIndex,
} from '../../src/staging/staff-seed';

const VALID_PASSWORD = '测试-勿用·Staging1!';

describe('CloudBase 测试环境种子员工账号（Issue #294）', () => {
  it('默认生成「测试-勿用」管理员账号：REGIONAL_MANAGER、ALL_PROJECTS、ACTIVE', () => {
    const seed = buildStaffSeedData({ password: VALID_PASSWORD });

    expect(seed.username).toBe(DEFAULT_STAGING_SEED_USERNAME);
    expect(seed.status).toBe('ACTIVE');
    expect(seed.dataScopeMode).toBe('ALL_PROJECTS');
    expect(seed.roles).toEqual(['REGIONAL_MANAGER']);
    expect(decryptPii(seed.nameCipher)).toBe(STAGING_SEED_NAME);
    expect(STAGING_SEED_NAME.startsWith('测试-勿用')).toBe(true);
    expect(decryptPii(seed.phoneCipher)).toBe(STAGING_SEED_PHONE);
    expect(seed.nameBlindIndex).toHaveLength(64);
    expect(seed.phoneBlindIndex).toHaveLength(64);
  });

  it('密码按 scrypt 哈希存储且可校验，明文不落库', () => {
    const seed = buildStaffSeedData({ password: VALID_PASSWORD });

    expect(seed.passwordHash.startsWith('scrypt$')).toBe(true);
    expect(seed.passwordHash).not.toContain(VALID_PASSWORD);
    expect(verifyPassword(VALID_PASSWORD, seed.passwordHash)).toBe(true);
    expect(verifyPassword(`${VALID_PASSWORD}-wrong`, seed.passwordHash)).toBe(false);
  });

  it('密码复杂度要求 12–64 位且至少三类字符', () => {
    expect(() => assertSeedPassword('short1!A')).toThrow(/12-64/);
    expect(() => assertSeedPassword('a'.repeat(80))).toThrow(/12-64/);
    expect(() => assertSeedPassword('abcdefghijkl')).toThrow(/三类/);
    expect(() => assertSeedPassword(VALID_PASSWORD)).not.toThrow();
  });

  it('用户名必须 3–32 位、字母开头且只允许字母数字下划线', () => {
    expect(() => assertSeedUsername('test_admin')).not.toThrow();
    expect(() => assertSeedUsername('1admin')).toThrow(/用户名/);
    expect(() => assertSeedUsername('ab')).toThrow(/用户名/);
    expect(() => assertSeedUsername('admin-01')).toThrow(/用户名/);
  });

  it('展示名必须带「测试-勿用」前缀，避免把真实个人数据写进测试环境', () => {
    expect(() => buildStaffSeedData({ password: VALID_PASSWORD, displayName: '系统管理员' })).toThrow(/测试-勿用/);
    expect(() => buildStaffSeedData({ password: VALID_PASSWORD, displayName: '测试-勿用·管理员' })).not.toThrow();
  });

  it('支持自定义用户名与角色并按去重后写入', () => {
    const seed = buildStaffSeedData({
      username: 'finance_admin_01',
      password: VALID_PASSWORD,
      roles: ['FINANCE', 'FINANCE', 'BUSINESS_MANAGER'],
    });

    expect(seed.username).toBe('finance_admin_01');
    expect(seed.roles).toEqual(['FINANCE', 'BUSINESS_MANAGER']);
  });

  it('手机号归一化与盲索引稳定：不同格式同一号码得到相同盲索引', () => {
    expect(normalizeSeedPhone('132-0000-0000')).toBe('13200000000');
    expect(normalizeSeedPhone(' 132 0000 0000 ')).toBe('13200000000');
    expect(seedPhoneBlindIndex('132-0000-0000')).toBe(seedPhoneBlindIndex('13200000000'));
    expect(seedPhoneBlindIndex('13200000001')).not.toBe(seedPhoneBlindIndex('13200000000'));
    expect(seedNameBlindIndex(STAGING_SEED_NAME)).toBe(seedNameBlindIndex(` ${STAGING_SEED_NAME} `));
  });

  it('源码改写后通过并发静态守卫扫描（createHmac 链式 update 误报回归防护）', () => {
    const file = path.resolve(__dirname, '../../src/staging/staff-seed.ts');
    const source = fs.readFileSync(file, 'utf8');
    expect(scanConcurrencyGuardViolations(source, { filePath: 'apps/api/src/staging/staff-seed.ts' })).toStrictEqual([]);
  });
});