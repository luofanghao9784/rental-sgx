import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OVERDUE_DAILY_RATE,
  OVERDUE_FEE_VALIDATION_MESSAGE,
  OVERDUE_TERMINABLE_AFTER_DAYS,
  createDefaultOverdueFeeConfig,
  normalizeOverdueFeeConfig,
  validateOverdueFeeConfig,
} from '../src/overdue-fee';

describe('逾期违约金配置', () => {
  it('时光序默认口径：开启、按月租 2% 每天、与当期房租一起出账、押金可扣', () => {
    const config = createDefaultOverdueFeeConfig();

    expect(config.enabled).toBe(true);
    expect(config.mode).toBe('UNIFIED');
    expect(config.feeTypes).toEqual(['RENT']);
    expect(config.unified.basis).toBe('MONTHLY_RENT');
    expect(config.unified.rates.monthlyRent).toBe(DEFAULT_OVERDUE_DAILY_RATE);
    expect(DEFAULT_OVERDUE_DAILY_RATE).toBe('0.0200');
    expect(config.unified.startFrom).toBe('DUE_DATE');
    expect(config.unified.days).toBe('0');
    expect(config.accountPeriod).toBe('CORRESPONDING');
    expect(config.depositScope).toBe('INCLUDE_DEPOSIT');
  });

  it('逾期满 10 天可解约', () => {
    expect(OVERDUE_TERMINABLE_AFTER_DAYS).toBe(10);
  });

  it('非对象输入回落到默认配置', () => {
    expect(normalizeOverdueFeeConfig(null)).toEqual(createDefaultOverdueFeeConfig());
    expect(normalizeOverdueFeeConfig(undefined)).toEqual(createDefaultOverdueFeeConfig());
    expect(normalizeOverdueFeeConfig([])).toEqual(createDefaultOverdueFeeConfig());
    expect(normalizeOverdueFeeConfig('x')).toEqual(createDefaultOverdueFeeConfig());
  });

  it('局部 payload 保留未提供字段的默认值', () => {
    const config = normalizeOverdueFeeConfig({ enabled: false });

    expect(config.enabled).toBe(false);
    expect(config.mode).toBe('UNIFIED');
    expect(config.feeTypes).toEqual(['RENT']);
    expect(config.depositScope).toBe('INCLUDE_DEPOSIT');
  });

  it('非法枚举值回落到默认', () => {
    const config = normalizeOverdueFeeConfig({
      mode: 'WEIRD',
      accountPeriod: 'WEIRD',
      depositScope: 'WEIRD',
      recalcExisting: 'WEIRD',
      unified: { basis: 'WEIRD', startFrom: 'WEIRD' },
    });

    expect(config.mode).toBe('UNIFIED');
    expect(config.accountPeriod).toBe('CORRESPONDING');
    expect(config.depositScope).toBe('INCLUDE_DEPOSIT');
    expect(config.recalcExisting).toBe('NO');
    expect(config.unified.basis).toBe('');
    expect(config.unified.startFrom).toBe('');
  });

  it('feeTypes 去重且过滤未知类型', () => {
    const config = normalizeOverdueFeeConfig({
      feeTypes: ['RENT', 'RENT', 'ON_ACCOUNT', 'OTHER_FEE', 42],
    });

    expect(config.feeTypes).toEqual(['RENT', 'OTHER_FEE']);
  });

  it('其他费分块不允许按月租计费', () => {
    const config = normalizeOverdueFeeConfig({
      separate: { otherFee: { basis: 'MONTHLY_RENT', rates: { monthlyRent: '0.0200' } } },
    });

    expect(config.separate.otherFee.basis).toBe('');
    expect(config.separate.otherFee.rates.monthlyRent).toBe('');
  });

  it('房租分块允许按月租计费', () => {
    const config = normalizeOverdueFeeConfig({
      separate: { rent: { basis: 'MONTHLY_RENT', rates: { monthlyRent: '0.0300' } } },
    });

    expect(config.separate.rent.basis).toBe('MONTHLY_RENT');
    expect(config.separate.rent.rates.monthlyRent).toBe('0.0300');
  });

  it('开启但统一设置下没勾费用类型时保存校验报错', () => {
    expect(validateOverdueFeeConfig({ enabled: true, mode: 'UNIFIED', feeTypes: [] })).toBe(
      OVERDUE_FEE_VALIDATION_MESSAGE,
    );
  });

  it('关闭或单独设置时不拦', () => {
    expect(validateOverdueFeeConfig({ enabled: false, mode: 'UNIFIED', feeTypes: [] })).toBeNull();
    expect(validateOverdueFeeConfig({ enabled: true, mode: 'SEPARATE', feeTypes: [] })).toBeNull();
    expect(validateOverdueFeeConfig(createDefaultOverdueFeeConfig())).toBeNull();
  });
});
