import { describe, expect, it } from 'vitest';
import { DomainHttpException } from '../../src/common/http-envelope';
import {
  STAFF_PASSWORD_POLICY,
  assertStaffPassword,
  evaluateStaffPassword,
} from '../../src/auth/staff-password-policy';

const MIN_LENGTH_MESSAGE = `密码长度不得少于 ${STAFF_PASSWORD_POLICY.minLength} 字符`;
const MAX_LENGTH_MESSAGE = `密码长度不得超过 ${STAFF_PASSWORD_POLICY.maxLength} 字符`;
const CLASS_MESSAGE = `密码至少包含大写字母、小写字母、数字、符号中的 ${STAFF_PASSWORD_POLICY.minCharacterClasses} 类`;

describe('STAFF_PASSWORD_POLICY 员工密码策略（P-01 §4 / TBD-AUTH-05 兜底配置）', () => {
  it('配置常量只读，测试读取常量而非写死字面量', () => {
    expect(Object.isFrozen(STAFF_PASSWORD_POLICY)).toBe(true);
    expect(STAFF_PASSWORD_POLICY.minLength).toBe(12);
    expect(STAFF_PASSWORD_POLICY.maxLength).toBe(64);
    expect(STAFF_PASSWORD_POLICY.minCharacterClasses).toBe(3);
  });

  it('长度边界：下限前一位、下限、上限、上限后一位', () => {
    expect(evaluateStaffPassword('Aa1!Aa1!Aa1')).toEqual([MIN_LENGTH_MESSAGE]);
    expect(evaluateStaffPassword('Aa1!Aa1!Aa1!')).toEqual([]);
    expect(evaluateStaffPassword('Aa1!'.repeat(STAFF_PASSWORD_POLICY.maxLength / 4))).toEqual([]);
    expect(evaluateStaffPassword('Aa1!'.repeat(16) + 'a')).toEqual([MAX_LENGTH_MESSAGE]);
    expect(evaluateStaffPassword('')).toEqual([MIN_LENGTH_MESSAGE, CLASS_MESSAGE]);
  });

  it('字符类：四类取三类即通过，两类及以下拒绝', () => {
    expect(evaluateStaffPassword('abcdefghijkl')).toEqual([CLASS_MESSAGE]);
    expect(evaluateStaffPassword('Abcdefghijkl')).toEqual([CLASS_MESSAGE]);
    expect(evaluateStaffPassword('Abcdefghijk1')).toEqual([]);
    expect(evaluateStaffPassword('ABCdefghijk1')).toEqual([]);
    expect(evaluateStaffPassword('ABCdefghij1!')).toEqual([]);
  });

  it('禁用用户名与姓名字面量（大小写不敏感匹配用户名）', () => {
    expect(evaluateStaffPassword('Sgx-Staff_01-2026', { username: 'staff_01' })).toEqual(['密码不得包含用户名']);
    expect(evaluateStaffPassword('Sgx-测试-勿用-张三-Pass1', { name: '测试-勿用-张三' })).toEqual(['密码不得包含姓名']);
    expect(evaluateStaffPassword('Sgx-Other-Pass-2026', { username: 'staff_01', name: '测试-勿用-张三' })).toEqual([]);
  });

  it('assertStaffPassword 不合规抛 400 VALIDATION_ERROR 且不回显密码原文', () => {
    let caught: unknown;
    try {
      assertStaffPassword('short');
    } catch (error) {
      caught = error;
      expect(error).toBeInstanceOf(DomainHttpException);
    }
    expect(caught).toBeInstanceOf(DomainHttpException);
    expect((caught as DomainHttpException).getStatus()).toBe(400);
    expect((caught as DomainHttpException).errorCode).toBe('VALIDATION_ERROR');
    expect((caught as DomainHttpException).message.includes('short')).toBe(false);
    expect(assertStaffPassword('Sgx-Staff-Pass-2026')).toBe('Sgx-Staff-Pass-2026');
  });
});