import { describe, expect, it } from 'vitest';
import { DomainHttpException } from '../../src/common/http-envelope';
import {
  buildQuarterlyBillingSchedule,
  generateQuarterlyBillingPeriods,
  toShanghaiIsoDate,
  type QuarterlyBillingInput,
} from '../../src/billing/billing.periods';

const BASE_INPUT: QuarterlyBillingInput = {
  contractNo: '测试-勿用-HT-001',
  startDate: '2026-03-10',
  endDate: '2027-03-09',
  monthlyRent: '1200.00',
  depositAmount: '1000.00',
  payAheadDays: 15,
  paymentMethod: 'QUARTERLY',
  roundPartialMonthUp: true,
};

function expectDomainError(fn: () => unknown, status: number, code: string): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    expect((error as DomainHttpException).getStatus()).toBe(status);
    expect((error as DomainHttpException).errorCode).toBe(code);
    return;
  }
  throw new Error('预期的领域拒绝未抛出');
}

describe('RQ-008 §4.1 季付账期引擎（纯函数）', () => {
  it('按 §4.1 算例生成 4 期账期：起止日、提前 15 天应收日、各期 3600.00 与押金单 1000.00', () => {
    const schedule = buildQuarterlyBillingSchedule(BASE_INPUT);
    expect(schedule.periods.map((period) => [period.periodStart, period.periodEnd, period.dueDate, period.receivableAmount])).toEqual([
      ['2026-03-10', '2026-06-09', '2026-03-10', '3600.00'],
      ['2026-06-10', '2026-09-09', '2026-05-26', '3600.00'],
      ['2026-09-10', '2026-12-09', '2026-08-26', '3600.00'],
      ['2026-12-10', '2027-03-09', '2026-11-25', '3600.00'],
    ]);
    expect(schedule.periods.map((period) => period.billNo)).toEqual([
      '测试-勿用-HT-001-R01', '测试-勿用-HT-001-R02', '测试-勿用-HT-001-R03', '测试-勿用-HT-001-R04',
    ]);
    expect(schedule.depositBill).toMatchObject({ periodNo: 0, billKind: 'DEPOSIT', billNo: '测试-勿用-HT-001-D0', dueDate: '2026-03-10', receivableAmount: '1000.00' });
    expect(schedule.totalReceivable).toBe('15400.00');
  });

  it('末期止日精确等于合同 endDate；不足一月按一月计费（roundPartialMonthUp=true）', () => {
    const schedule = buildQuarterlyBillingSchedule({ ...BASE_INPUT, endDate: '2027-02-28' });
    expect(schedule.periods).toHaveLength(4);
    const lastPeriod = schedule.periods[3];
    expect(lastPeriod.periodStart).toBe('2026-12-10');
    expect(lastPeriod.periodEnd).toBe('2027-02-28');
    expect(lastPeriod.monthsCharged).toBe(3);
    expect(lastPeriod.receivableAmount).toBe('3600.00');
    const shortSchedule = generateQuarterlyBillingPeriods({ ...BASE_INPUT, endDate: '2026-08-05' });
    expect(shortSchedule).toHaveLength(2);
    expect(shortSchedule[1]).toMatchObject({ periodStart: '2026-06-10', periodEnd: '2026-08-05', monthsCharged: 2, receivableAmount: '2400.00' });
  });

  it('月末 31 日与跨月夹取正确，且不产生超出合同止日的账期', () => {
    const periods = generateQuarterlyBillingPeriods({ ...BASE_INPUT, startDate: '2026-01-31', endDate: '2026-04-29' });
    expect(periods).toHaveLength(1);
    expect(periods[0]).toMatchObject({ periodStart: '2026-01-31', periodEnd: '2026-04-29', monthsCharged: 3, receivableAmount: '3600.00' });
    const clamped = generateQuarterlyBillingPeriods({ ...BASE_INPUT, startDate: '2026-01-31', endDate: '2026-02-28' });
    // 1 个自然月（01-31→02-28，月末夹取）+ 1 天余量：roundPartialMonthUp=true 下不足一月按一月，计 2 个月。
    expect(clamped[0]).toMatchObject({ periodStart: '2026-01-31', periodEnd: '2026-02-28', monthsCharged: 2, receivableAmount: '2400.00' });
  });

  it('合同 Date 按 Asia/Shanghai 自然日换算，跨 UTC 零点不漂移', () => {
    expect(toShanghaiIsoDate(new Date('2026-03-09T16:00:00.000Z'))).toBe('2026-03-10');
    expect(toShanghaiIsoDate(new Date('2026-03-10T15:59:59.000Z'))).toBe('2026-03-10');
    expect(toShanghaiIsoDate(new Date('2026-03-10T16:00:00.000Z'))).toBe('2026-03-11');
  });

  it('非季付、非法日期/金额/提前天数一律确定错误码', () => {
    expectDomainError(() => generateQuarterlyBillingPeriods({ ...BASE_INPUT, paymentMethod: 'MONTHLY' }), 400, 'PAYMENT_METHOD_UNSUPPORTED');
    expectDomainError(() => generateQuarterlyBillingPeriods({ ...BASE_INPUT, startDate: '2026-03-10', endDate: '2026-03-09' }), 400, 'VALIDATION_ERROR');
    expectDomainError(() => generateQuarterlyBillingPeriods({ ...BASE_INPUT, startDate: '2026-02-30' }), 400, 'VALIDATION_ERROR');
    expectDomainError(() => generateQuarterlyBillingPeriods({ ...BASE_INPUT, monthlyRent: 'abc' }), 400, 'INVALID_AMOUNT');
    expectDomainError(() => generateQuarterlyBillingPeriods({ ...BASE_INPUT, monthlyRent: '-1.00' }), 400, 'INVALID_AMOUNT');
    expectDomainError(() => generateQuarterlyBillingPeriods({ ...BASE_INPUT, payAheadDays: -1 }), 400, 'VALIDATION_ERROR');
    expectDomainError(() => generateQuarterlyBillingPeriods({ ...BASE_INPUT, payAheadDays: 1.5 }), 400, 'VALIDATION_ERROR');
    expectDomainError(() => buildQuarterlyBillingSchedule({ ...BASE_INPUT, depositAmount: '-0.01' }), 400, 'INVALID_AMOUNT');
  });
});
