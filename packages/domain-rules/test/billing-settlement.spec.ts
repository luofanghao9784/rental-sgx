import { describe, expect, it } from 'vitest';
import {
  BillingDomainError, accrueLateFeeLine, applyBillWaiver, applyEmployeeCollection,
  calculateLandlordPayable, calculateOverdueDays, calculateOverdueFee,
  consolidateEnterpriseBill, isOverdueTerminable, type BillLineItem,
} from '../src/billing-settlement';
import { createFixedClock } from '../src/clock';
import { addMoney, compareMoney, subMoney, toMoneyStr } from '../src/money';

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

describe('#73 逾期违约金计算、加行、减免与满10天可解约', () => {
  it('5 天=120.00、13 天=312.00，0 天=0.00，负天数拒绝', () => {
    expect(calculateOverdueFee({ monthlyRent: '1200.00', overdueDays: 5 })).toBe('120.00');
    expect(calculateOverdueFee({ monthlyRent: '1200.00', overdueDays: 13 })).toBe('312.00');
    expect(calculateOverdueFee({ monthlyRent: '1200.00', overdueDays: 0 })).toBe('0.00');
    expect(calculateOverdueFee({ monthlyRent: '100.55', overdueDays: 1, dailyRate: '0.0250' })).toBe('2.51');
    expect(() => calculateOverdueFee({ monthlyRent: '1200.00', overdueDays: -1 })).toThrowError(BillingDomainError);
    expect(() => calculateOverdueFee({ monthlyRent: '1200.00', overdueDays: -1 })).toThrowError(/INVALID_OVERDUE_DAYS/);
  });

  it('逾期天数与满 10 天可解约只读判定', () => {
    const clock = createFixedClock('2026-12-08');
    expect(calculateOverdueDays('2026-12-08', clock.todayIso())).toBe(0);
    expect(calculateOverdueDays('2026-12-03', clock.todayIso())).toBe(5);
    expect(isOverdueTerminable(9)).toBe(false);
    expect(isOverdueTerminable(10)).toBe(true);
    expect(isOverdueTerminable(13)).toBe(true);
  });

  it('加行不改旧行、舍入为 0.00 不加行、已结清/已解约不加行', () => {
    const baseLines: BillLineItem[] = [{ id: 'line-rent-1', lineKind: 'RENT', label: '测试-勿用·第1期房租', amount: '3600.00' }];
    const accrued = accrueLateFeeLine({ lines: baseLines, monthlyRent: '1200.00', dueDate: '2026-12-03', asOfDate: '2026-12-08' });
    expect(accrued.overdueDays).toBe(5);
    expect(accrued.accruedAmount).toBe('120.00');
    expect(accrued.addedLine?.lineKind).toBe('LATE_FEE');
    expect(accrued.lines).toHaveLength(2);
    expect(accrued.lines[0].amount).toBe('3600.00');
    expect(baseLines).toHaveLength(1);
    expect(accrued.receivableAmount).toBe('3720.00');
    expect(accrued.currentDebt).toBe('3720.00');
    expect(accrued.terminable).toBe(false);

    const zeroFee = accrueLateFeeLine({ lines: baseLines, monthlyRent: '0.10', dueDate: '2026-12-07', asOfDate: '2026-12-08' });
    expect(zeroFee.accruedAmount).toBe('0.00');
    expect(zeroFee.addedLine).toBeNull();
    expect(zeroFee.lines).toHaveLength(1);

    const settled = accrueLateFeeLine({ lines: baseLines, monthlyRent: '1200.00', dueDate: '2026-12-03', asOfDate: '2026-12-08', receivedAmount: '3600.00' });
    expect(settled.addedLine).toBeNull();
    expect(settled.currentDebt).toBe('0.00');

    const terminated = accrueLateFeeLine({ lines: baseLines, monthlyRent: '1200.00', dueDate: '2026-11-28', asOfDate: '2026-12-08', terminated: true });
    expect(terminated.addedLine).toBeNull();
  });

  it('减免不超当前欠款、不可为负且可归零', () => {
    const ok = applyBillWaiver({ receivableAmount: '3720.00', receivedAmount: '0.00', waivedAmount: '0.00', waiveAmount: '120.00' });
    expect(ok.nextWaivedAmount).toBe('120.00');
    expect(ok.remainingDebt).toBe('3600.00');
    expect(ok.settled).toBe(false);

    const full = applyBillWaiver({ receivableAmount: '3720.00', receivedAmount: '0.00', waivedAmount: '0.00', waiveAmount: '3720.00' });
    expect(full.remainingDebt).toBe('0.00');
    expect(full.settled).toBe(true);

    expect(() => applyBillWaiver({ receivableAmount: '3720.00', receivedAmount: '0.00', waiveAmount: '4000.00' })).toThrowError(/REDUCTION_EXCEEDS_PRINCIPAL/);
    expect(() => applyBillWaiver({ receivableAmount: '3720.00', receivedAmount: '0.00', waiveAmount: '3720.01' })).toThrowError(/REDUCTION_EXCEEDS_PRINCIPAL/);
    expect(() => applyBillWaiver({ receivableAmount: '3720.00', receivedAmount: '0.00', waiveAmount: '-1.00' })).toThrowError(/INVALID_AMOUNT/);
    expect(() => applyBillWaiver({ receivableAmount: '3720.00', receivedAmount: '0.00', waiveAmount: '0.00' })).toThrowError(/INVALID_AMOUNT/);
  });
});

describe('#75 委托方应付结算纯算法', () => {
  it('32015.20 ㎡ 月应付 387383.92', () => {
    const monthly = calculateLandlordPayable({ cumulativeAreaSqm: '32015.20', phaseCode: 'MONTHLY' });
    expect(monthly.monthlyRent).toBe('352167.20');
    expect(monthly.monthlyPropertyFee).toBe('35216.72');
    expect(monthly.monthlyTotal).toBe('387383.92');
    expect(monthly.totalPayable).toBe('387383.92');
    expect(monthly.items).toEqual([{ itemKind: 'RENT', monthsCount: 1, amount: '352167.20' }, { itemKind: 'PROPERTY_FEE', monthsCount: 1, amount: '35216.72' }]);
  });

  it('2+4+按月节奏与培育期、福利房抵减及边界校验', () => {
    expect(calculateLandlordPayable({ cumulativeAreaSqm: '32015.20', phaseCode: 'CULTIVATION' }).totalPayable).toBe('0.00');
    expect(calculateLandlordPayable({ cumulativeAreaSqm: '32015.20', phaseCode: 'TWO_MONTH', effectiveFrom: '2026-04-01' }).totalPayable).toBe('774767.84');
    expect(calculateLandlordPayable({ cumulativeAreaSqm: '32015.20', phaseCode: 'FOUR_MONTH' }).totalPayable).toBe('1549535.68');
    const withDeduction = calculateLandlordPayable({ cumulativeAreaSqm: '32015.20', phaseCode: 'MONTHLY', welfareDeductionAmount: '1000.00' });
    expect(withDeduction.totalPayable).toBe('386383.92');
    expect(withDeduction.items).toHaveLength(3);
    expect(calculateLandlordPayable({ cumulativeAreaSqm: '0', phaseCode: 'MONTHLY' }).totalPayable).toBe('0.00');
    expect(() => calculateLandlordPayable({ cumulativeAreaSqm: '-1.00', phaseCode: 'MONTHLY' })).toThrowError(/HANDOVER_AREA_NEGATIVE/);
    expect(() => calculateLandlordPayable({ cumulativeAreaSqm: '32015.20', phaseCode: 'MONTHLY', welfareDeductionAmount: '387383.93' })).toThrowError(/REDUCTION_EXCEEDS_PAYABLE/);
  });
});

describe('#76 单位整租汇总账单纯算法与属性守恒', () => {
  it('汇总可拆且总额守恒，支持按职工收款与边界拒绝', () => {
    const bill = consolidateEnterpriseBill({
      subjectName: '测试-勿用·单位 A', billingCycle: 'QUARTERLY',
      rooms: [
        { roomId: 'room-1', contractId: 'contract-1', tenantId: 'tenant-1', employeeNameMasked: '测试-勿用·张*', rentAmount: '1200.00', depositAmount: '1000.00' },
        { roomId: 'room-2', contractId: 'contract-2', tenantId: 'tenant-2', employeeNameMasked: '测试-勿用·李*', rentAmount: '1200.00', depositAmount: '1000.00' },
      ],
    });
    expect(bill.totalRent).toBe('2400.00');
    expect(bill.totalDeposit).toBe('2000.00');
    expect(bill.totalAmount).toBe('4400.00');
    expect(bill.items).toHaveLength(2);

    const afterCollect = applyEmployeeCollection(bill, { tenantId: 'tenant-1', amount: '2200.00' });
    expect(afterCollect.totalReceived).toBe('2200.00');
    expect(afterCollect.totalOutstanding).toBe('2200.00');
    expect(afterCollect.items[0].outstandingAmount).toBe('0.00');
    expect(afterCollect.items[1].outstandingAmount).toBe('2200.00');

    expect(() => consolidateEnterpriseBill({ subjectName: '测试-勿用·单位 A', billingCycle: 'QUARTERLY', rooms: [] })).toThrowError(/ENTERPRISE_NO_ROOMS/);
    expect(() => consolidateEnterpriseBill({ subjectName: '测试-勿用·单位 A', billingCycle: '  ', rooms: [{ roomId: 'r1', contractId: 'c1', tenantId: 't1', employeeNameMasked: '测试-勿用·王*', rentAmount: '1200.00' }] })).toThrowError(/BILLING_CYCLE_REQUIRED/);
    expect(() => consolidateEnterpriseBill({ subjectName: '测试-勿用·单位 A', billingCycle: 'QUARTERLY', rooms: [{ roomId: 'r1', contractId: 'c1', tenantId: 't1', employeeNameMasked: '测试-勿用·王*', rentAmount: '1200.00', depositAmount: '1000.00' }], expectedTotalAmount: '2199.99' })).toThrowError(/BILL_TOTAL_MISMATCH/);
  });

  it('属性测试（可复现 seed）：汇总总额、押金与明细之和严格守恒', () => {
    const SEED = Number(process.env.PROP_SEED || 20261208);
    const rand = createMulberry32(SEED);
    for (let caseIdx = 0; caseIdx < 40; caseIdx += 1) {
      const roomCount = randomInt(rand, 1, 15);
      const rooms = Array.from({ length: roomCount }, (_, idx) => {
        const rent = toMoneyStr(`${randomInt(rand, 500, 5000)}.${String(randomInt(rand, 0, 99)).padStart(2, '0')}`);
        const deposit = randomInt(rand, 0, 1) === 1 ? '1000.00' : '0.00';
        const lineMax = addMoney(rent, deposit);
        const received = randomInt(rand, 0, 1) === 1 ? rent : '0.00';
        return { roomId: `room-${caseIdx}-${idx}`, contractId: `contract-${caseIdx}-${idx}`, tenantId: `tenant-${caseIdx}-${idx}`, employeeNameMasked: `测试-勿用·职${idx}`, rentAmount: rent, depositAmount: deposit, receivedAmount: compareMoney(received, lineMax) <= 0 ? received : '0.00' };
      });
      const bill = consolidateEnterpriseBill({ subjectName: `测试-勿用·单位-${caseIdx}`, billingCycle: 'QUARTERLY', rooms });
      expect(bill.totalRent).toBe(bill.items.reduce((acc, item) => addMoney(acc, item.rentAmount), '0.00'));
      expect(bill.totalDeposit).toBe(bill.items.reduce((acc, item) => addMoney(acc, item.depositAmount), '0.00'));
      expect(bill.totalAmount).toBe(addMoney(bill.totalRent, bill.totalDeposit));
      expect(bill.totalAmount).toBe(bill.items.reduce((acc, item) => addMoney(acc, item.lineTotal), '0.00'));
      expect(bill.totalReceived).toBe(bill.items.reduce((acc, item) => addMoney(acc, item.receivedAmount), '0.00'));
      expect(bill.totalOutstanding).toBe(subMoney(bill.totalAmount, bill.totalReceived));
      expect(bill.totalOutstanding).toBe(bill.items.reduce((acc, item) => addMoney(acc, item.outstandingAmount), '0.00'));
    }
  });
});
