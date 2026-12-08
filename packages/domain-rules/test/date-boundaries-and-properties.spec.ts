import { describe, expect, it } from 'vitest';
import { createFixedClock, diffDaysIso } from '../src/clock';
import {
  addDaysIso, addMonthsClampedUtc, formatUtcDate, inclusiveDays,
  parseIsoDateStrict, previewTenantReceivable, splitBillingPeriods,
} from '../src/leasing-rules';
import { addMoney, compareMoney, mulMoney, mulRate, subMoney, toMoneyStr } from '../src/money';
import { DEFAULT_OVERDUE_DAILY_RATE, OVERDUE_TERMINABLE_AFTER_DAYS } from '../src/overdue-fee';

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const randomInt = (rand: () => number, min: number, max: number) => Math.floor(rand() * (max - min + 1)) + min;

describe('关键日期边界公共用例（DATE-01 ~ DATE-09）', () => {
  it('DATE-01 & DATE-02：签约当日应收、定金抵房租 4100.00 及第 2/3 期提前 15 天', () => {
    const res = previewTenantReceivable({
      leaseStartDate: '2026-03-10', leaseEndDate: '2027-03-09',
      monthlyRent: '1200.00', depositAmount: '1000.00', earnestAmount: '500.00', earnestTarget: 'RENT',
    });
    expect(res.stages[0].grossRent).toBe('3600.00');
    expect(res.stages[0].dueDate).toBe('2026-03-10');
    expect(res.firstDueTotal).toBe('4100.00');
    expect(res.stages[1].dueDate).toBe('2026-05-26');
    expect(res.stages[2].dueDate).toBe('2026-08-26');
  });

  it('DATE-03 & DATE-04：非整周期末期截断、不满一月规则及 1/31 跨月月末夹取零断档', () => {
    const shortRes = previewTenantReceivable({
      leaseStartDate: '2026-03-10', leaseEndDate: '2026-08-15', monthlyRent: '1200.00',
    });
    expect(shortRes.stages[0].endDate).toBe('2026-06-09');
    expect(shortRes.stages[1].startDate).toBe('2026-06-10');
    expect(shortRes.stages[1].endDate).toBe('2026-08-15');

    const partialOn = previewTenantReceivable({
      leaseStartDate: '2026-03-10', leaseEndDate: '2026-03-29', monthlyRent: '1200.00', roundPartialMonthUp: true,
    });
    expect(partialOn.stages[0].monthsEquivalent).toBe('1.0000');
    expect(partialOn.stages[0].grossRent).toBe('1200.00');

    const partialOff = previewTenantReceivable({
      leaseStartDate: '2026-03-10', leaseEndDate: '2026-03-29', monthlyRent: '1200.00', roundPartialMonthUp: false,
    });
    expect(partialOff.stages[0].monthsEquivalent).toBe('0.6667');
    expect(partialOff.stages[0].grossRent).toBe('800.00');

    const clamped = splitBillingPeriods('2026-01-31', '2026-07-30', 1);
    expect(clamped[0].startDate).toBe('2026-01-31');
    expect(clamped[0].endDate).toBe('2026-02-27');
    expect(clamped[1].startDate).toBe('2026-02-28');
    expect(clamped[1].endDate).toBe('2026-03-27');
  });

  it('DATE-05 & DATE-06：跨年、2 月平闰年夹取与非法日期拒绝', () => {
    expect(addDaysIso('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysIso('2026-01-01', -1)).toBe('2025-12-31');
    const crossYear = previewTenantReceivable({
      leaseStartDate: '2026-12-10', leaseEndDate: '2027-03-09', monthlyRent: '1200.00',
    });
    expect(crossYear.stages[0].monthsEquivalent).toBe('3.0000');

    const jan31Common = parseIsoDateStrict('2026-01-31')?.date;
    const jan31Leap = parseIsoDateStrict('2028-01-31')?.date;
    expect(jan31Common).toBeDefined();
    expect(jan31Leap).toBeDefined();
    if (jan31Common && jan31Leap) {
      expect(formatUtcDate(addMonthsClampedUtc(jan31Common, 1))).toBe('2026-02-28');
      expect(formatUtcDate(addMonthsClampedUtc(jan31Leap, 1))).toBe('2028-02-29');
    }
    expect(parseIsoDateStrict('2026-02-29')).toBeNull();
    expect(parseIsoDateStrict('2026-02-30')).toBeNull();
  });

  it('DATE-08 & DATE-09：基于 FixedClock 验证逾期第 10 天解约与验房后 7 天退款边界', () => {
    const clock = createFixedClock('2026-11-28');
    const dueDate = '2026-11-28';
    expect(diffDaysIso(dueDate, clock.todayIso())).toBe(0);

    clock.freeze('2026-12-03');
    const overdueDays5 = diffDaysIso(dueDate, clock.todayIso());
    expect(overdueDays5).toBe(5);
    expect(mulMoney(mulRate('1200.00', DEFAULT_OVERDUE_DAILY_RATE), overdueDays5)).toBe('120.00');

    clock.freeze('2026-12-07');
    expect(diffDaysIso(dueDate, clock.todayIso())).toBe(9);
    expect(diffDaysIso(dueDate, clock.todayIso()) >= OVERDUE_TERMINABLE_AFTER_DAYS).toBe(false);

    clock.freeze('2026-12-08');
    expect(diffDaysIso(dueDate, clock.todayIso())).toBe(10);
    expect(diffDaysIso(dueDate, clock.todayIso()) >= OVERDUE_TERMINABLE_AFTER_DAYS).toBe(true);

    const refundDeadline = addDaysIso('2026-12-08', 7);
    expect(refundDeadline).toBe('2026-12-15');
    clock.freeze('2026-12-15');
    expect(clock.todayIso() > refundDeadline).toBe(false);
    clock.advanceDays(1);
    expect(clock.todayIso()).toBe('2026-12-16');
    expect(clock.todayIso() > refundDeadline).toBe(true);
  });
});

describe('基于属性的不变量测试（可复现 seed）', () => {
  const SEED = Number(process.env.PROP_SEED || 20261208);

  it('账期切分连续无重叠且总天数严格守恒', () => {
    const rand = createMulberry32(SEED);
    const cycles = [0, 1, 2, 3, 6];
    for (let i = 0; i < 50; i += 1) {
      const startIso = addDaysIso('2026-01-01', randomInt(rand, 0, 730));
      const endIso = addDaysIso(startIso, randomInt(rand, 0, 1095));
      const periods = splitBillingPeriods(startIso, endIso, cycles[randomInt(rand, 0, cycles.length - 1)], true);
      const startDate = parseIsoDateStrict(startIso)?.date;
      const endDate = parseIsoDateStrict(endIso)?.date;
      expect(startDate && endDate, `seed=${SEED}, i=${i}`).toBeTruthy();
      expect(periods[0].startDate, `seed=${SEED}, i=${i}`).toBe(startIso);
      expect(periods[periods.length - 1].endDate, `seed=${SEED}, i=${i}`).toBe(endIso);
      let totalDays = 0;
      for (let k = 0; k < periods.length; k += 1) {
        totalDays += periods[k].days;
        if (k > 0) expect(periods[k].startDate, `seed=${SEED}, i=${i}, k=${k}`).toBe(addDaysIso(periods[k - 1].endDate, 1));
      }
      if (startDate && endDate) expect(totalDays, `seed=${SEED}, i=${i}`).toBe(inclusiveDays(startDate, endDate));
    }
  });

  it('租客应收金额守恒且定金抵扣与应收净额非负', () => {
    const rand = createMulberry32(SEED + 1);
    for (let i = 0; i < 50; i += 1) {
      const leaseStartDate = addDaysIso('2026-01-01', randomInt(rand, 0, 365));
      const earnestAmount = toMoneyStr(randomInt(rand, 0, 1000));
      const res = previewTenantReceivable({
        leaseStartDate,
        leaseEndDate: addDaysIso(leaseStartDate, randomInt(rand, 10, 540)),
        monthlyRent: toMoneyStr(randomInt(rand, 500, 5000)),
        depositAmount: toMoneyStr(randomInt(rand, 0, 2000)),
        earnestAmount,
        earnestTarget: randomInt(rand, 0, 1) === 0 ? 'RENT' : 'DEPOSIT',
      });
      let stageNetSum = '0.00';
      let stageEarnestSum = '0.00';
      for (const stage of res.stages) {
        expect(compareMoney(stage.netReceivable, '0.00'), `seed=${SEED}, i=${i}`).toBeGreaterThanOrEqual(0);
        stageNetSum = addMoney(stageNetSum, stage.netReceivable);
        stageEarnestSum = addMoney(stageEarnestSum, stage.earnestDeduction);
      }
      const depositNet = res.depositBill ? res.depositBill.netReceivable : '0.00';
      const depositEarnest = res.depositBill ? res.depositBill.earnestDeduction : '0.00';
      expect(addMoney(stageNetSum, depositNet), `seed=${SEED}, i=${i}`).toBe(res.totalReceivable);
      expect(addMoney(stageEarnestSum, depositEarnest), `seed=${SEED}, i=${i}`).toBe(res.totalEarnestApplied);
      expect(compareMoney(res.totalEarnestApplied, earnestAmount), `seed=${SEED}, i=${i}`).toBeLessThanOrEqual(0);
    }
  });

  it('逾期违约金随天数单调非减且第 0 天恒为 0.00', () => {
    const rand = createMulberry32(SEED + 2);
    for (let i = 0; i < 40; i += 1) {
      const d1 = randomInt(rand, 0, 30);
      const d2 = randomInt(rand, d1, 30);
      const daily = mulRate(toMoneyStr(randomInt(rand, 300, 6000)), DEFAULT_OVERDUE_DAILY_RATE);
      const fee1 = mulMoney(daily, d1);
      const fee2 = mulMoney(daily, d2);
      expect(mulMoney(daily, 0), `seed=${SEED}, i=${i}`).toBe('0.00');
      expect(compareMoney(fee1, fee2), `seed=${SEED}, i=${i}`).toBeLessThanOrEqual(0);
      expect(subMoney(fee2, fee1).startsWith('-'), `seed=${SEED}, i=${i}`).toBe(false);
    }
  });
});
