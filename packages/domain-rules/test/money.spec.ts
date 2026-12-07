import { describe, expect, it } from 'vitest';
import Decimal from 'decimal.js';
import {
  MONEY_SCALE,
  RATE_SCALE,
  addMoney,
  assertNonNegativeMoney,
  compareMoney,
  isNegativeMoney,
  isZeroMoney,
  mulMoney,
  mulRate,
  subMoney,
  toDecimal,
  toMoneyStr,
  toRateStr,
} from '../src/money';

describe('money 精度口径', () => {
  it('金额固定 2 位小数，比率固定 4 位小数', () => {
    expect(MONEY_SCALE).toBe(2);
    expect(RATE_SCALE).toBe(4);
    expect(toMoneyStr('1200')).toBe('1200.00');
    expect(toMoneyStr(1200)).toBe('1200.00');
    expect(toRateStr('0.02')).toBe('0.0200');
  });

  it('舍入方向统一为 ROUND_HALF_UP', () => {
    expect(toMoneyStr('0.005')).toBe('0.01');
    expect(toMoneyStr('0.015')).toBe('0.02');
    expect(toMoneyStr('0.025')).toBe('0.03');
    expect(toMoneyStr('-0.005')).toBe('-0.01');
    expect(toRateStr('0.00005')).toBe('0.0001');
  });

  it('接受 Decimal 实例与带 toString 的对象', () => {
    expect(toMoneyStr(new Decimal('12.345'))).toBe('12.35');
    expect(toMoneyStr({ toString: () => '7.1' })).toBe('7.10');
  });

  it('不产生浮点误差', () => {
    // 0.1 + 0.2 在浮点下是 0.30000000000000004。
    expect(addMoney('0.1', '0.2')).toBe('0.30');
    expect(subMoney('0.3', '0.1')).toBe('0.20');
    expect(mulMoney('0.1', '3')).toBe('0.30');
  });

  it('加减乘按金额口径收敛', () => {
    expect(addMoney('1200', '3600')).toBe('4800.00');
    expect(subMoney('3600', '500')).toBe('3100.00');
    expect(mulMoney('1200', '3')).toBe('3600.00');
    expect(mulMoney('1200', '1.005')).toBe('1206.00');
  });

  it('比率乘法先按 4 位收敛比率再乘', () => {
    expect(mulRate('1200', '0.02')).toBe('24.00');
    // 1200 × 2% × 5 天 = 120 元（RQ-008 样例）。
    expect(mulMoney(mulRate('1200', '0.02'), '5')).toBe('120.00');
    expect(mulRate('1200', '0.02000001')).toBe('24.00');
  });

  it('比较与符号判断', () => {
    expect(compareMoney('1.00', '1')).toBe(0);
    expect(compareMoney('1.01', '1.00')).toBe(1);
    expect(compareMoney('1.00', '1.01')).toBe(-1);
    expect(isNegativeMoney('-0.01')).toBe(true);
    expect(isNegativeMoney('0')).toBe(false);
    expect(isZeroMoney('0.001')).toBe(true);
    expect(isZeroMoney('0.01')).toBe(false);
  });

  it('非负断言会拦住负数', () => {
    expect(assertNonNegativeMoney('0', 'deposit').toString()).toBe('0');
    expect(() => assertNonNegativeMoney('-1', 'deposit')).toThrow('deposit must be non-negative, got -1');
  });

  it('toDecimal 不改变原值精度', () => {
    expect(toDecimal('1200.123456').toString()).toBe('1200.123456');
  });
});
