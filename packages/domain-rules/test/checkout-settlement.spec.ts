import { describe, expect, it } from 'vitest';
import {
  CheckoutSettlementError, DEFAULT_CLEANING_UNIT_PRICE, DEFAULT_EXCHANGE_SERVICE_FEE,
  DEFAULT_REFUND_DEADLINE_DAYS, DEFAULT_REPLENISH_DEADLINE_DAYS,
  calculateBillingFullMonthRule, calculateCheckoutSettlement, calculateCleaningFee,
  calculateExchangeTransfer, calculateHouseIssueDailyRefund,
} from '../src/checkout-settlement';
import { createFixedClock } from '../src/clock';
import { addMoney, compareMoney, toMoneyStr } from '../src/money';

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

describe('RQ-011 #203 退租四类扣款、510.50 算例与超押金应补', () => {
  it('应退 510.50（测试-勿用·退租单-01 标准算例，验房 2026-12-09 + 7 天 = 2026-12-16）', () => {
    const result = calculateCheckoutSettlement({
      checkoutType: 'NORMAL', depositAmount: '1000.00', roomAreaSqm: '75.00',
      cleaningUnitPrice: DEFAULT_CLEANING_UNIT_PRICE, unpaidRentFee: '0.00', overdueFee: '0.00',
      damageItems: [{ itemName: '测试-勿用·餐桌', damageAmount: '200.00' }],
      electricBalance: '85.50', inspectedDate: '2026-12-09',
    });
    expect(result.cleaningFee).toBe('375.00');
    expect(result.damageFee).toBe('200.00');
    expect(result.unpaidRentFee).toBe('0.00');
    expect(result.overdueFee).toBe('0.00');
    expect(result.exchangeServiceFee).toBe(DEFAULT_EXCHANGE_SERVICE_FEE);
    expect(result.deductionTotal).toBe('575.00');
    expect(result.electricRefundAmount).toBe('85.50');
    expect(result.electricReceivableAmount).toBe('0.00');
    expect(result.refundableAmount).toBe('510.50');
    expect(result.supplementAmount).toBe('0.00');
    expect(result.refundDeadline).toBe('2026-12-16');
    expect(result.replenishDeadline).toBeNull();
    expect(DEFAULT_REFUND_DEADLINE_DAYS).toBe(7);
  });

  it('扣款超押金生成应补（+5 天截止，使用 ClockPort 固定时钟）', () => {
    const clock = createFixedClock('2026-12-08');
    const result = calculateCheckoutSettlement({
      checkoutType: 'NORMAL', depositAmount: '1000.00', roomAreaSqm: '75.00',
      unpaidRentFee: '600.00', overdueFee: '120.00', damageFee: '200.00',
      electricBalance: '0.00', inspectedDate: '2026-12-08', clock,
    });
    expect(result.deductionTotal).toBe('1295.00');
    expect(result.supplementAmount).toBe('295.00');
    expect(result.refundableAmount).toBe('0.00');
    expect(result.replenishDeadline).toBe('2026-12-13');
    expect(result.refundDeadline).toBe('2026-12-15');
    expect(DEFAULT_REPLENISH_DEADLINE_DAYS).toBe(5);
  });

  it('电费余额为负时按 0.00 计入应退并单独挂应收；清洁费按 5.00 元/㎡ 舍入', () => {
    expect(calculateCleaningFee('33.335', '5.00')).toBe('166.68');
    const result = calculateCheckoutSettlement({
      checkoutType: 'NORMAL', depositAmount: '1000.00', roomAreaSqm: '20.00',
      electricBalance: '-42.30', inspectedDate: '2026-12-08',
    });
    expect(result.cleaningFee).toBe('100.00');
    expect(result.electricRefundAmount).toBe('0.00');
    expect(result.electricReceivableAmount).toBe('42.30');
    expect(result.refundableAmount).toBe('900.00');
    expect(result.amountPendingConfirm).toBe(true);
  });

  it('租客自身原因提前退租：已交未住房租与押金均不退', () => {
    const result = calculateCheckoutSettlement({
      checkoutType: 'EARLY_TENANT', depositAmount: '1000.00', roomAreaSqm: '50.00',
      unearnedRentRefund: '1200.00', electricBalance: '30.00', inspectedDate: '2026-12-08',
    });
    expect(result.depositForfeited).toBe(true);
    expect(result.unearnedRentRefund).toBe('0.00');
    expect(result.refundableAmount).toBe('30.00');
  });

  it('换房服务费恒 0.00 且未开开关传入 > 0.00 报错；换房余额转用 A/B 类分记', () => {
    const badInput = {
      checkoutType: 'EXCHANGE' as const, depositAmount: '1000.00', roomAreaSqm: '50.00',
      exchangeServiceFee: '100.00', inspectedDate: '2026-12-08',
    };
    expect(() => calculateCheckoutSettlement(badInput)).toThrowError(CheckoutSettlementError);
    expect(() => calculateCheckoutSettlement(badInput)).toThrowError(/EXCHANGE_FEE_MUST_BE_ZERO/);

    const transferEqual = calculateExchangeTransfer({
      transferDepositAmount: '1000.00', transferRentAmount: '3600.00', newContractReceivable: '4600.00',
    });
    expect(transferEqual.exchangeServiceFee).toBe('0.00');
    expect(transferEqual.categoryATransferTotal).toBe('4600.00');
    expect(transferEqual.categoryBActualCollect).toBe('0.00');
    expect(transferEqual.excessRefundAmount).toBe('0.00');
    expect(transferEqual.shortfallCollectAmount).toBe('0.00');

    const transferExcess = calculateExchangeTransfer({
      transferDepositAmount: '1000.00', transferRentAmount: '3600.00', newContractReceivable: '4000.00',
    });
    expect(transferExcess.categoryATransferTotal).toBe('4600.00');
    expect(transferExcess.excessRefundAmount).toBe('600.00');

    const transferShortfall = calculateExchangeTransfer({
      transferDepositAmount: '1000.00', transferRentAmount: '3600.00', newContractReceivable: '5000.00',
    });
    expect(transferShortfall.categoryATransferTotal).toBe('4600.00');
    expect(transferShortfall.categoryBActualCollect).toBe('400.00');
    expect(transferShortfall.shortfallCollectAmount).toBe('400.00');
  });
});

describe('RQ-011 #203 两条独立规则：计费「不满一月按一月算」与退款「按天退」互不套用', () => {
  it('不满一月按一月算只用于计费', () => {
    const q = calculateBillingFullMonthRule({
      usage: 'BILLING_ONLY', monthlyRent: '1200.00', periodStartDate: '2026-03-10', periodEndDate: '2026-06-09',
    });
    expect(q.usage).toBe('BILLING_ONLY');
    expect(q.chargedMonths).toBe(3);
    expect(q.billedAmount).toBe('3600.00');

    const p1 = calculateBillingFullMonthRule({
      usage: 'BILLING_ONLY', monthlyRent: '1200.00', periodStartDate: '2026-12-01', periodEndDate: '2026-12-10',
    });
    expect(p1.chargedMonths).toBe(1);
    expect(p1.billedAmount).toBe('1200.00');

    const p2 = calculateBillingFullMonthRule({
      usage: 'BILLING_ONLY', monthlyRent: '1200.00', periodStartDate: '2026-12-01', periodEndDate: '2027-02-05',
    });
    expect(p2.chargedMonths).toBe(3);
    expect(p2.billedAmount).toBe('3600.00');
  });

  it('房屋问题按天退不按整月（Q-08 仅断言按天标识与边界，不写死未拍板公式）', () => {
    const full = calculateHouseIssueDailyRefund({ usage: 'REFUND_ONLY', paidRentAmount: '3600.00', totalPeriodDays: 92, stayedDays: 0 });
    expect(full.refundBasis).toBe('DAILY');
    expect(full.usage).toBe('REFUND_ONLY');
    expect(full.amountPendingConfirm).toBe(true);
    expect(full.refundableRentAmount).toBe('3600.00');

    const zero = calculateHouseIssueDailyRefund({ usage: 'REFUND_ONLY', paidRentAmount: '3600.00', totalPeriodDays: 92, stayedDays: 92 });
    expect(zero.refundBasis).toBe('DAILY');
    expect(zero.refundableRentAmount).toBe('0.00');

    const mid = calculateHouseIssueDailyRefund({ usage: 'REFUND_ONLY', paidRentAmount: '3600.00', totalPeriodDays: 90, stayedDays: 30 });
    expect(mid.refundBasis).toBe('DAILY');
    expect(compareMoney(mid.refundableRentAmount, '0.00')).toBe(1);
    expect(compareMoney(mid.refundableRentAmount, '3600.00')).toBe(-1);
  });
});

describe('RQ-011 #203 固定 seed 属性测试（守恒与单调性）', () => {
  it('seed=20261208 退租结算守恒：押金 + 正电费余额 + 应补 = 扣款合计 + 应退金额', () => {
    const rand = createMulberry32(20261208);
    for (let i = 0; i < 100; i += 1) {
      const deposit = toMoneyStr(randomInt(rand, 0, 3000));
      const area = `${randomInt(rand, 10, 150)}.${String(randomInt(rand, 0, 99)).padStart(2, '0')}`;
      const res = calculateCheckoutSettlement({
        checkoutType: 'NORMAL', depositAmount: deposit, roomAreaSqm: area,
        unpaidRentFee: toMoneyStr(randomInt(rand, 0, 2000)), overdueFee: toMoneyStr(randomInt(rand, 0, 500)),
        damageFee: toMoneyStr(randomInt(rand, 0, 1000)), electricBalance: toMoneyStr(randomInt(rand, -200, 500)),
        inspectedDate: '2026-12-08',
      });
      expect(addMoney(addMoney(deposit, res.electricRefundAmount), res.supplementAmount))
        .toBe(addMoney(res.deductionTotal, res.refundableAmount));
      expect(compareMoney(res.supplementAmount, '0.00')).toBeGreaterThanOrEqual(0);
      expect(compareMoney(res.refundableAmount, '0.00')).toBeGreaterThanOrEqual(0);
    }
  });

  it('seed=20261209 按天退款单调性：已住天数越多，应退越少', () => {
    const rand = createMulberry32(20261209);
    for (let i = 0; i < 60; i += 1) {
      const paid = toMoneyStr(randomInt(rand, 500, 10000));
      const totalDays = randomInt(rand, 28, 120);
      const d1 = randomInt(rand, 0, totalDays - 1);
      const d2 = randomInt(rand, d1 + 1, totalDays);
      const r1 = calculateHouseIssueDailyRefund({ usage: 'REFUND_ONLY', paidRentAmount: paid, totalPeriodDays: totalDays, stayedDays: d1 });
      const r2 = calculateHouseIssueDailyRefund({ usage: 'REFUND_ONLY', paidRentAmount: paid, totalPeriodDays: totalDays, stayedDays: d2 });
      expect(r1.refundBasis).toBe('DAILY');
      expect(r2.refundBasis).toBe('DAILY');
      expect(compareMoney(r1.refundableRentAmount, r2.refundableRentAmount)).toBeGreaterThanOrEqual(0);
    }
  });
});
