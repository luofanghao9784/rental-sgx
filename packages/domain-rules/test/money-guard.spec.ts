import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { maskIdCard, maskName, maskPhone } from '../src/masking';
import {
  MONEY_GUARD_ERROR_CODES,
  MoneyGuardError,
  assertNoFloatMoneyArithmetic,
  assertSafeMoneyInput,
  assertSafeRateInput,
  formatMoneyCell,
  guardMoneyStr,
  guardRateStr,
  safeAddMoney,
  safeMulMoney,
  safeMulRate,
  safeSubMoney,
  scanFloatMoneyViolations,
  validateMoneyCell,
} from '../src/money-guard';

describe('money-guard 金额与舍入红线', () => {
  it('禁止浮点且舍入 HALF_UP', () => {
    expect(MONEY_GUARD_ERROR_CODES).toStrictEqual({
      MONEY_REQUIRED: 'MONEY_REQUIRED',
      FLOAT_MONEY_FORBIDDEN: 'FLOAT_MONEY_FORBIDDEN',
      MASKED_VALUE_FORBIDDEN: 'MASKED_VALUE_FORBIDDEN',
      MONEY_INVALID_FORMAT: 'MONEY_INVALID_FORMAT',
      MONEY_PRECISION_EXCEEDED: 'MONEY_PRECISION_EXCEEDED',
    });

    expect(formatMoneyCell('24.6912')).toBe('24.69');
    expect(formatMoneyCell('24.695')).toBe('24.70');
    expect(formatMoneyCell(24.6912)).toBe('24.69');
    expect(formatMoneyCell(24.695)).toBe('24.70');
    expect(formatMoneyCell('-24.695')).toBe('-24.70');
    expect(formatMoneyCell(-24.695)).toBe('-24.70');
    expect(formatMoneyCell('-0.005')).toBe('-0.01');
    expect(formatMoneyCell('-0.001')).toBe('0.00');
    expect(formatMoneyCell('1200')).toBe('1200.00');
    expect(formatMoneyCell(new Decimal('1200.005'))).toBe('1200.01');
    expect(formatMoneyCell('1200.00', { grouping: true, currencySymbol: '¥' })).toBe('¥1,200.00');
    expect(formatMoneyCell('-1200.5', { grouping: true, currencySymbol: '¥' })).toBe('-¥1,200.50');

    expect(guardMoneyStr('24.695')).toBe('24.70');
    expect(guardRateStr('0.02')).toBe('0.0200');
    expect(guardRateStr('0.02005')).toBe('0.0201');
    expect(guardRateStr('-0.02005')).toBe('-0.0201');

    expect(safeMulRate('1200.00', '0.0200')).toBe('24.00');
    expect(safeAddMoney('0.1', '0.2')).toBe('0.30');
    expect(safeSubMoney('0.3', '0.1')).toBe('0.20');
    expect(safeMulMoney('1200.00', '3')).toBe('3600.00');

    expect(() => formatMoneyCell(0.1 + 0.2)).toThrow('FLOAT_MONEY_FORBIDDEN');
    expect(() => formatMoneyCell(1.005 * 100)).toThrow('FLOAT_MONEY_FORBIDDEN');
    expect(() => formatMoneyCell(Number.NaN)).toThrow('FLOAT_MONEY_FORBIDDEN');
    expect(() => formatMoneyCell(Number.POSITIVE_INFINITY)).toThrow('FLOAT_MONEY_FORBIDDEN');
    expect(() => formatMoneyCell(new Decimal(Number.NaN))).toThrow('FLOAT_MONEY_FORBIDDEN');
    expect(() => assertSafeMoneyInput(1200, { allowNumber: false })).toThrow('FLOAT_MONEY_FORBIDDEN');
    expect(() => guardRateStr(0.1 + 0.2)).toThrow('FLOAT_MONEY_FORBIDDEN');
    expect(() => formatMoneyCell('0.30000000000000004')).toThrow(MoneyGuardError);
  });

  it('遮蔽值不参与计算', () => {
    const maskedInputs = [
      maskPhone('13800001234'),
      maskIdCard('520102199001011234'),
      maskName('测试-勿用甲'),
      '138••••1234',
      '—',
      '--',
      '暂无',
      '无权查看明文',
    ];

    for (const masked of maskedInputs) {
      expect(() => formatMoneyCell(masked)).toThrow('MASKED_VALUE_FORBIDDEN');
      expect(validateMoneyCell(masked)).toMatchObject({
        ok: false,
        code: 'MASKED_VALUE_FORBIDDEN',
      });
      expect(() => safeAddMoney('1200.00', masked)).toThrow('MASKED_VALUE_FORBIDDEN');
      expect(() => safeSubMoney(masked, '100.00')).toThrow('MASKED_VALUE_FORBIDDEN');
      expect(() => safeMulMoney(masked, '2')).toThrow('MASKED_VALUE_FORBIDDEN');
      expect(() => safeMulRate('1200.00', masked)).toThrow('MASKED_VALUE_FORBIDDEN');
      expect(() => assertSafeRateInput(masked)).toThrow('MASKED_VALUE_FORBIDDEN');
    }
  });

  it('空值与空白报错 MONEY_REQUIRED，超精度与非法格式明确拦截', () => {
    for (const empty of [null, undefined, '', '   ', '\t\n', '\u200b']) {
      expect(() => formatMoneyCell(empty)).toThrow('MONEY_REQUIRED');
      expect(validateMoneyCell(empty)).toMatchObject({
        ok: false,
        code: 'MONEY_REQUIRED',
      });
      expect(() => assertSafeRateInput(empty)).toThrow('MONEY_REQUIRED');
    }

    expect(validateMoneyCell('24.695')).toStrictEqual({ ok: true, formatted: '24.70' });
    expect(() => formatMoneyCell('9999999999999.00')).toThrow('MONEY_PRECISION_EXCEEDED');
    expect(() => guardRateStr('12345678901.0000')).toThrow('MONEY_PRECISION_EXCEEDED');
    expect(() => formatMoneyCell('12.34.56')).toThrow('MONEY_INVALID_FORMAT');
    expect(() => formatMoneyCell({})).toThrow('MONEY_INVALID_FORMAT');
    expect(() => formatMoneyCell([])).toThrow('MONEY_INVALID_FORMAT');
  });

  it('静态检测拦截浮点金额运算为 FLOAT_MONEY_FORBIDDEN', () => {
    const badSnippet = [
      'const a = parseFloat(rentInput) * 1.05;',
      'const b = Number(monthlyRent) * 0.02;',
      'const c = amount + fee;',
      'const d = (24.695).toFixed(2);',
      'const e = 0.1 + 0.2;',
      'const f = Math.round(amount * 100) / 100;',
    ].join('\n');

    const violations = scanFloatMoneyViolations(badSnippet, 'virtual-bad.ts');
    expect(violations).toMatchObject([
      { code: 'FLOAT_MONEY_FORBIDDEN', line: 1, rule: 'parse-float' },
      { code: 'FLOAT_MONEY_FORBIDDEN', line: 2, rule: 'number-arithmetic' },
      { code: 'FLOAT_MONEY_FORBIDDEN', line: 3, rule: 'money-identifier-arithmetic' },
      { code: 'FLOAT_MONEY_FORBIDDEN', line: 4, rule: 'native-float-rounding' },
      { code: 'FLOAT_MONEY_FORBIDDEN', line: 5, rule: 'float-literal-arithmetic' },
      { code: 'FLOAT_MONEY_FORBIDDEN', line: 6, rule: 'math-round-money' },
    ]);
    expect(() => assertNoFloatMoneyArithmetic(badSnippet, 'virtual-bad.ts')).toThrow(
      'FLOAT_MONEY_FORBIDDEN',
    );

    const safeSnippet = [
      '// parseFloat(rent) * 0.02',
      'const hint = "Number(amount) * 0.02";',
      "const fee = safeMulRate('1200.00', '0.0200');",
      "const total = safeAddMoney('1200.00', fee);",
      "const nextIdx = current + separate + totalDays + 1;",
      "const text = formatMoneyCell('1200.00') + '元';",
    ].join('\n');
    expect(scanFloatMoneyViolations(safeSnippet, 'virtual-safe.ts')).toStrictEqual([]);

    const srcDir = path.resolve(__dirname, '../src');
    const sourceFiles = readdirSync(srcDir).filter((name) => name.endsWith('.ts'));
    for (const file of sourceFiles) {
      const text = readFileSync(path.join(srcDir, file), 'utf8');
      expect(scanFloatMoneyViolations(text, file)).toStrictEqual([]);
    }
  });
});
