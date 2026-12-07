import { describe, expect, it } from 'vitest';
import {
  UNSUPPORTED_PHONE_UPDATE_MESSAGE,
  contactNameUpdateError,
  hasContactMaskMarker,
  hasUnsupportedContactUpdateCharacters,
  isContactDisplayPlaceholder,
  isMaskedPlaceholder,
  normalizeContactStorageValue,
  phoneWriteError,
} from '../src/masked-placeholder';

describe('掩码形状识别', () => {
  it('纯星号是掩码', () => {
    expect(isMaskedPlaceholder('*')).toBe(true);
    expect(isMaskedPlaceholder('***')).toBe(true);
    expect(isMaskedPlaceholder('****')).toBe(true);
  });

  it('手机号掩码：长号前 3 后 4、短号前 2 后 2', () => {
    expect(isMaskedPlaceholder('138****1234')).toBe(true);
    expect(isMaskedPlaceholder('12****34')).toBe(true);
    expect(isMaskedPlaceholder('13812345678')).toBe(false);
  });

  it('证件掩码：前 4 + 四星 + 末 4', () => {
    expect(isMaskedPlaceholder('5201****1234')).toBe(true);
    expect(isMaskedPlaceholder('520102199001011234')).toBe(false);
  });

  it('姓名掩码：首字加若干星', () => {
    expect(isMaskedPlaceholder('罗*')).toBe(true);
    expect(isMaskedPlaceholder('罗**')).toBe(true);
    expect(isMaskedPlaceholder('罗方豪')).toBe(false);
  });

  it('银行卡掩码', () => {
    expect(isMaskedPlaceholder('**** **** **** 1234')).toBe(true);
  });

  it('空串与非字符串不是掩码', () => {
    expect(isMaskedPlaceholder('')).toBe(false);
    expect(isMaskedPlaceholder(null)).toBe(false);
    expect(isMaskedPlaceholder(123)).toBe(false);
  });

  it('首尾空白不改变判定', () => {
    expect(isMaskedPlaceholder(' 138****1234 ')).toBe(true);
  });

  it('normalizedPhone 开启后放宽到证件与银行卡形状', () => {
    expect(isMaskedPlaceholder('5201****1234', { normalizedPhone: true })).toBe(true);
    expect(isMaskedPlaceholder('**** **** **** 1234', { normalizedPhone: true })).toBe(true);
  });

  it('星号与圆点掩码字符都被识别', () => {
    expect(hasContactMaskMarker('138****1234')).toBe(true);
    expect(hasContactMaskMarker('138••••1234')).toBe(true);
    expect(hasContactMaskMarker('13812345678')).toBe(false);
  });
});

describe('展示占位识别', () => {
  it('时光序占位文案被识别', () => {
    expect(isContactDisplayPlaceholder('—')).toBe(true);
    expect(isContactDisplayPlaceholder('暂无')).toBe(true);
    expect(isContactDisplayPlaceholder('无权查看明文')).toBe(true);
    expect(isContactDisplayPlaceholder('脱敏姓名')).toBe(true);
    expect(isContactDisplayPlaceholder('请输入手机号')).toBe(true);
  });

  it('真实值不是占位', () => {
    expect(isContactDisplayPlaceholder('13812345678')).toBe(false);
    expect(isContactDisplayPlaceholder('罗方豪')).toBe(false);
  });

  it('空串不算占位（编辑框留空由调用方保留原值）', () => {
    expect(isContactDisplayPlaceholder('')).toBe(false);
  });
});

describe('存储规范化', () => {
  it('保留号码内部普通空格，去掉其余空白与不可见字符', () => {
    expect(normalizeContactStorageValue('+86 21-12345678')).toBe('+86 21-12345678');
    expect(normalizeContactStorageValue('  13812345678  ')).toBe('13812345678');
    expect(normalizeContactStorageValue('138\u00a012345678')).toBe('13812345678');
    expect(normalizeContactStorageValue('138\u200b12345678')).toBe('13812345678');
  });
});

describe('写入守卫', () => {
  it('掩码不能写回', () => {
    expect(phoneWriteError('138****1234')).toBe('联系电话为脱敏占位，不能写回；请填写完整号码');
    expect(contactNameUpdateError('罗*', '姓名')).toBe('姓名为脱敏占位，不能写回');
  });

  it('纯空白被拦住', () => {
    expect(phoneWriteError('   ')).toBe('联系电话不能只包含空白字符');
    expect(contactNameUpdateError('  ', '姓名')).toBe('姓名不能只包含空白字符');
  });

  it('不可见字符被拦住', () => {
    expect(hasUnsupportedContactUpdateCharacters('138\u200b12345678')).toBe(true);
    expect(phoneWriteError('138\u200b12345678', '13812345678')).toBe(UNSUPPORTED_PHONE_UPDATE_MESSAGE);
    expect(contactNameUpdateError('罗\u200b方', '姓名')).toBe('姓名含不支持的空白或不可见字符，请重新输入');
  });

  it('首尾空格被拦住', () => {
    expect(contactNameUpdateError(' 罗方豪', '姓名')).toBe('姓名含不支持的空白或不可见字符，请重新输入');
    expect(contactNameUpdateError('罗方豪 ', '姓名')).toBe('姓名含不支持的空白或不可见字符，请重新输入');
  });

  it('合法值通过', () => {
    expect(phoneWriteError('13812345678', '13812345678')).toBeUndefined();
    expect(contactNameUpdateError('罗方豪', '姓名')).toBeUndefined();
  });
});
