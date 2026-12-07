import { describe, expect, it } from 'vitest';
import { isMaskedPlaceholder } from '../src/masked-placeholder';
import { MASK_CHAR, maskIdCard, maskName, maskPerson, maskPhone } from '../src/masking';

describe('统一脱敏生成工具', () => {
  it('姓名：保留首字，其余换成星号', () => {
    expect(maskName('测试勿用甲')).toBe(`测${MASK_CHAR.repeat(4)}`);
    expect(maskName('测试')).toBe(`测${MASK_CHAR}`);
    expect(maskName('欧阳 修')).toBe(`欧${MASK_CHAR.repeat(3)}`);
  });

  it('姓名：单字与空值退化成纯星或空串', () => {
    expect(maskName('甲')).toBe(MASK_CHAR);
    expect(maskName('')).toBe('');
    expect(maskName(null)).toBe('');
  });

  it('证件号：前 4 后 4，中间固定 4 颗星', () => {
    expect(maskIdCard('520102199001011234')).toBe('5201****1234');
    expect(maskIdCard('520102199001011')).toBe('5201****1011');
  });

  it('证件号：长度不足时整体纯星，不泄露任何一位', () => {
    expect(maskIdCard('52010219')).toBe(MASK_CHAR.repeat(8));
    expect(maskIdCard('5201')).toBe(MASK_CHAR.repeat(4));
    expect(maskIdCard('')).toBe('');
  });

  it('手机号：11 位前 3 后 4，8 位前 2 后 2', () => {
    expect(maskPhone('13800001234')).toBe('138****1234');
    expect(maskPhone('13800001')).toBe('13****01');
  });

  it('手机号：中间长度按短号规则处理，长号阈值按 11 位', () => {
    expect(maskPhone('1380000123')).toBe('13****23');
    expect(maskPhone('138000012345')).toBe('138****2345');
  });

  it('手机号：长度不足时整体纯星', () => {
    expect(maskPhone('1380')).toBe(MASK_CHAR.repeat(4));
    expect(maskPhone('1')).toBe(MASK_CHAR);
    expect(maskPhone(undefined)).toBe('');
  });

  it('产出的三种掩码都能被 masked-placeholder 识别', () => {
    expect(isMaskedPlaceholder(maskName('测试勿用甲'))).toBe(true);
    expect(isMaskedPlaceholder(maskName('甲'))).toBe(true);
    expect(isMaskedPlaceholder(maskIdCard('520102199001011234'))).toBe(true);
    expect(isMaskedPlaceholder(maskPhone('13800001234'))).toBe(true);
    expect(isMaskedPlaceholder(maskPhone('13800001'))).toBe(true);
  });

  it('原文不会被识别成掩码', () => {
    expect(isMaskedPlaceholder('测试勿用甲')).toBe(false);
    expect(isMaskedPlaceholder('520102199001011234')).toBe(false);
    expect(isMaskedPlaceholder('13800001234')).toBe(false);
  });

  it('maskPerson 一次性脱敏三件套', () => {
    expect(
      maskPerson({ name: '测试勿用甲', idCard: '520102199001011234', phone: '13800001234' }),
    ).toEqual({ name: `测${MASK_CHAR.repeat(4)}`, idCard: '5201****1234', phone: '138****1234' });
  });

  it('maskPerson 对缺字段返回空串', () => {
    expect(maskPerson({})).toEqual({ name: '', idCard: '', phone: '' });
  });
});
