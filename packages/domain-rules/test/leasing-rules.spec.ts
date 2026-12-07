import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ADVANCE_DAYS,
  DEFAULT_CYCLE_MONTHS,
  addDaysIso,
  addMonthsClampedUtc,
  assertPeriodsReachEnd,
  computeMonthsEquivalent,
  computeStageDueDate,
  formatUtcDate,
  inclusiveDays,
  parseIsoDateStrict,
  previewTenantReceivable,
  splitBillingPeriods,
} from '../src/leasing-rules';

describe('日期工具', () => {
  it('严格解析 ISO 日期，拒绝不存在的日期', () => {
    expect(parseIsoDateStrict('2026-03-10')?.day).toBe(10);
    expect(parseIsoDateStrict('2026-02-30')).toBeNull();
    expect(parseIsoDateStrict('2026-13-01')).toBeNull();
    expect(parseIsoDateStrict('2026-3-10')).toBeNull();
    expect(parseIsoDateStrict('not-a-date')).toBeNull();
  });

  it('加月夹取到目标月最后一天', () => {
    const jan31 = parseIsoDateStrict('2026-01-31')!.date;
    expect(formatUtcDate(addMonthsClampedUtc(jan31, 1))).toBe('2026-02-28');
    const jan31Leap = parseIsoDateStrict('2028-01-31')!.date;
    expect(formatUtcDate(addMonthsClampedUtc(jan31Leap, 1))).toBe('2028-02-29');
    const mar10 = parseIsoDateStrict('2026-03-10')!.date;
    expect(formatUtcDate(addMonthsClampedUtc(mar10, 3))).toBe('2026-06-10');
  });

  it('加减天数跨月跨年正确', () => {
    expect(addDaysIso('2026-06-10', -15)).toBe('2026-05-26');
    expect(addDaysIso('2026-01-01', -1)).toBe('2025-12-31');
    expect(addDaysIso('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('含首尾的整天数', () => {
    const start = parseIsoDateStrict('2026-03-10')!.date;
    const end = parseIsoDateStrict('2026-06-09')!.date;
    expect(inclusiveDays(start, end)).toBe(92);
  });

  it('区间折算月数：整季度得 3，零头按 30 天折算', () => {
    const start = parseIsoDateStrict('2026-03-10')!.date;
    const end = parseIsoDateStrict('2026-06-09')!.date;
    expect(computeMonthsEquivalent(start, end).toFixed(4)).toBe('3.0000');

    const partialEnd = parseIsoDateStrict('2026-04-19')!.date;
    // 1 整月（3/10–4/9）+ 10 天 / 30
    expect(computeMonthsEquivalent(start, partialEnd).toFixed(4)).toBe('1.3333');
  });
});

describe('账期切分', () => {
  it('默认每 3 个月一期，从签约日链式推进', () => {
    const periods = splitBillingPeriods('2026-03-10', '2027-03-09', DEFAULT_CYCLE_MONTHS);
    expect(periods.map((p) => `${p.startDate}~${p.endDate}`)).toEqual([
      '2026-03-10~2026-06-09',
      '2026-06-10~2026-09-09',
      '2026-09-10~2026-12-09',
      '2026-12-10~2027-03-09',
    ]);
    expect(periods.map((p) => p.monthsEquivalent.toFixed(4))).toEqual([
      '3.0000',
      '3.0000',
      '3.0000',
      '3.0000',
    ]);
  });

  it('第 k+1 期起日 = 第 k 期止日 + 1 天，账期首尾相接不重叠不留空', () => {
    const periods = splitBillingPeriods('2026-01-31', '2027-01-30', 3);
    for (let index = 1; index < periods.length; index += 1) {
      expect(addDaysIso(periods[index - 1].endDate, 1)).toBe(periods[index].startDate);
    }
    expect(periods[0].startDate).toBe('2026-01-31');
    expect(periods.at(-1)?.endDate).toBe('2027-01-30');
  });

  it('月末起租被夹后仍按链式推导', () => {
    const periods = splitBillingPeriods('2026-01-31', '2026-07-30', 1);
    expect(periods.map((p) => `${p.startDate}~${p.endDate}`)).toEqual([
      '2026-01-31~2026-02-27',
      '2026-02-28~2026-03-27',
      '2026-03-28~2026-04-27',
      '2026-04-28~2026-05-27',
      '2026-05-28~2026-06-27',
      '2026-06-28~2026-07-27',
      '2026-07-28~2026-07-30',
    ]);
  });

  it('cycleMonths = 0 时整份合同一期', () => {
    const periods = splitBillingPeriods('2026-03-10', '2027-03-09', 0);
    expect(periods).toHaveLength(1);
    expect(periods[0].startDate).toBe('2026-03-10');
    expect(periods[0].endDate).toBe('2027-03-09');
    expect(periods[0].monthsEquivalent.toFixed(4)).toBe('12.0000');
  });

  it('合同止日不是整周期时，末期截到合同止日', () => {
    const periods = splitBillingPeriods('2026-03-10', '2026-08-15', 3);
    expect(periods.map((p) => `${p.startDate}~${p.endDate}`)).toEqual([
      '2026-03-10~2026-06-09',
      '2026-06-10~2026-08-15',
    ]);
    expect(periods[1].days).toBe(67);
  });

  it('止日早于起日时抛错', () => {
    expect(() => splitBillingPeriods('2026-06-10', '2026-03-10', 3)).toThrow('合同止日必须不早于起日');
  });

  it('requireFullTerm 会在账期没覆盖到止日时抛错', () => {
    // 链式切分本身一定覆盖到合同止日。
    expect(splitBillingPeriods('2026-03-10', '2026-08-15', 3, true).at(-1)?.endDate).toBe('2026-08-15');
    // 人工构造的账期列表没覆盖到止日时必须被拦住。
    expect(() => assertPeriodsReachEnd([{ endDate: '2026-06-09' }], '2026-08-15')).toThrow(
      '账期未覆盖 2026-06-10 至 2026-08-15',
    );
  });
});

describe('应收日', () => {
  it('第 1 期取账期起日（签约当天收）', () => {
    expect(computeStageDueDate(1, '2026-03-10')).toBe('2026-03-10');
  });

  it('第 2 期起提前 15 天', () => {
    expect(computeStageDueDate(2, '2026-06-10')).toBe('2026-05-26');
    expect(computeStageDueDate(3, '2026-09-10')).toBe('2026-08-26');
    expect(DEFAULT_ADVANCE_DAYS).toBe(15);
  });

  it('提前天数可调，负数按 0 处理', () => {
    expect(computeStageDueDate(2, '2026-06-10', 10)).toBe('2026-05-31');
    expect(computeStageDueDate(2, '2026-06-10', -5)).toBe('2026-06-10');
  });

  it('非法账期起日抛错', () => {
    expect(() => computeStageDueDate(2, '2026-06-31')).toThrow('Invalid stageStartIso');
  });
});

describe('租客应收预览', () => {
  it('复算客户样例：3/10 签约、月租 1200、季付、押金 1000、500 定金抵房租 → 当天实收 4100', () => {
    const result = previewTenantReceivable({
      leaseStartDate: '2026-03-10',
      leaseEndDate: '2027-03-09',
      monthlyRent: '1200',
      cycleMonths: 3,
      advanceDays: 15,
      depositAmount: '1000',
      earnestAmount: '500',
      earnestTarget: 'RENT',
    });

    expect(result.stages).toHaveLength(4);
    expect(result.stages[0]).toMatchObject({
      stageIndex: 1,
      startDate: '2026-03-10',
      endDate: '2026-06-09',
      dueDate: '2026-03-10',
      grossRent: '3600.00',
      earnestDeduction: '500.00',
      netReceivable: '3100.00',
    });
    expect(result.stages[1]).toMatchObject({
      stageIndex: 2,
      startDate: '2026-06-10',
      endDate: '2026-09-09',
      dueDate: '2026-05-26',
      grossRent: '3600.00',
      earnestDeduction: '0.00',
      netReceivable: '3600.00',
    });
    expect(result.depositBill).toMatchObject({
      name: '缴纳押金',
      startDate: '2026-03-10',
      endDate: '2027-03-09',
      dueDate: '2026-03-10',
      amount: '1000.00',
      earnestDeduction: '0.00',
      netReceivable: '1000.00',
    });
    expect(result.firstDueTotal).toBe('4100.00');
    expect(result.totalRent).toBe('14400.00');
    expect(result.totalDeposit).toBe('1000.00');
    expect(result.totalEarnestApplied).toBe('500.00');
    expect(result.totalReceivable).toBe('14900.00');
  });

  it('定金抵押金时不抵房租', () => {
    const result = previewTenantReceivable({
      leaseStartDate: '2026-03-10',
      leaseEndDate: '2026-06-09',
      monthlyRent: '1200',
      depositAmount: '1000',
      earnestAmount: '500',
      earnestTarget: 'DEPOSIT',
    });

    expect(result.stages[0].earnestDeduction).toBe('0.00');
    expect(result.stages[0].netReceivable).toBe('3600.00');
    expect(result.depositBill?.earnestDeduction).toBe('500.00');
    expect(result.depositBill?.netReceivable).toBe('500.00');
    expect(result.firstDueTotal).toBe('4100.00');
  });

  it('定金不超过当期房租', () => {
    const result = previewTenantReceivable({
      leaseStartDate: '2026-03-10',
      leaseEndDate: '2026-06-09',
      monthlyRent: '100',
      depositAmount: '1000',
      earnestAmount: '500',
    });

    expect(result.stages[0].grossRent).toBe('300.00');
    expect(result.stages[0].earnestDeduction).toBe('300.00');
    expect(result.stages[0].netReceivable).toBe('0.00');
  });

  it('押金为 0 时不生成押金单', () => {
    const result = previewTenantReceivable({
      leaseStartDate: '2026-03-10',
      leaseEndDate: '2026-06-09',
      monthlyRent: '1200',
      depositAmount: '0',
    });

    expect(result.depositBill).toBeNull();
    expect(result.totalDeposit).toBe('0.00');
    expect(result.firstDueTotal).toBe('3600.00');
  });

  it('不满一月按一月算（默认开启）', () => {
    const result = previewTenantReceivable({
      leaseStartDate: '2026-03-10',
      leaseEndDate: '2026-03-29',
      monthlyRent: '1200',
      cycleMonths: 3,
      depositAmount: '0',
    });

    expect(result.stages).toHaveLength(1);
    expect(result.stages[0].days).toBe(20);
    expect(result.stages[0].monthsEquivalent).toBe('1.0000');
    expect(result.stages[0].grossRent).toBe('1200.00');
  });

  it('关闭「不满一月按一月算」后按实际天数折算', () => {
    const result = previewTenantReceivable({
      leaseStartDate: '2026-03-10',
      leaseEndDate: '2026-03-29',
      monthlyRent: '1200',
      cycleMonths: 3,
      depositAmount: '0',
      roundPartialMonthUp: false,
    });

    expect(result.stages[0].monthsEquivalent).toBe('0.6667');
    expect(result.stages[0].grossRent).toBe('800.00');
  });

  it('负数月租 / 押金 / 定金被拦住', () => {
    const base = { leaseStartDate: '2026-03-10', leaseEndDate: '2026-06-09' };
    expect(() => previewTenantReceivable({ ...base, monthlyRent: '-1' })).toThrow(
      'monthlyRent must be non-negative',
    );
    expect(() => previewTenantReceivable({ ...base, monthlyRent: '1', depositAmount: '-1' })).toThrow(
      'depositAmount must be non-negative',
    );
    expect(() => previewTenantReceivable({ ...base, monthlyRent: '1', earnestAmount: '-1' })).toThrow(
      'earnestAmount must be non-negative',
    );
  });

  it('合同止日早于起日时抛错', () => {
    expect(() =>
      previewTenantReceivable({ leaseStartDate: '2026-06-10', leaseEndDate: '2026-03-10', monthlyRent: '1200' }),
    ).toThrow('leaseEndDate must be >= leaseStartDate');
  });
});
