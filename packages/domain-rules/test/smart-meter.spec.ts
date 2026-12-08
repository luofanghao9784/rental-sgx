import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOW_BALANCE_THRESHOLD,
  DEFAULT_MARKUP_PER_KWH,
  MoneyGuardError,
  SmartMeterRuleError,
  addMoney,
  calculateMeterReadingDeduction,
  calculateMeterRecharge,
  compareMoney,
  evaluateMeterBalanceStatus,
  resolveEffectiveMeterTariff,
  subMoney,
  toDecimal,
  toRateStr,
} from '../src';

function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

describe('RQ-009 智能电表纯领域规则', () => {
  describe('resolveEffectiveMeterTariff（三级电价继承 PROJECT > BUILDING > ROOM）', () => {
    it('按三级优先级合并叶子键，默认加价 0.1000 与阈值 20.00，null 不覆盖上层', () => {
      const tariff = resolveEffectiveMeterTariff(
        [
          { scopeType: 'PROJECT', scopeId: 'proj-1', utilityBasePrice: '0.5000', markupPerKwh: '0.1000', lowBalanceThreshold: '20.00' },
          { scopeType: 'BUILDING', scopeId: 'bld-1', utilityBasePrice: '0.5200', markupPerKwh: null, lowBalanceThreshold: null },
          { scopeType: 'ROOM', scopeId: 'room-1', utilityBasePrice: null, markupPerKwh: '0.1200', lowBalanceThreshold: '25.00' },
        ],
        { projectId: 'proj-1', buildingId: 'bld-1', roomId: 'room-1' },
      );

      expect(tariff.utilityBasePrice).toBe('0.5200');
      expect(tariff.markupPerKwh).toBe('0.1200');
      expect(tariff.effectiveUnitPrice).toBe('0.6400');
      expect(tariff.lowBalanceThreshold).toBe('25.00');
      expect(tariff.pendingCollectionFields).toEqual([]);
      expect(tariff.keySources.utilityBasePrice).toBe('BUILDING');
      expect(tariff.keySources.markupPerKwh).toBe('ROOM');
      expect(tariff.keySources.lowBalanceThreshold).toBe('ROOM');
    });

    it('供电局基准电价未采集时返回 null 与 pendingCollectionFields 占位，不写死猜测值', () => {
      const tariff = resolveEffectiveMeterTariff([{ scopeType: 'PROJECT', scopeId: 'proj-1', utilityBasePrice: null }], { projectId: 'proj-1' });
      expect(tariff.utilityBasePrice).toBeNull();
      expect(tariff.markupPerKwh).toBe(DEFAULT_MARKUP_PER_KWH);
      expect(tariff.effectiveUnitPrice).toBeNull();
      expect(tariff.lowBalanceThreshold).toBe(DEFAULT_LOW_BALANCE_THRESHOLD);
      expect(tariff.pendingCollectionFields).toEqual(['utilityBasePrice']);
    });

    it('拒绝非法电价、负加价、浮点输入与脱敏占位值', () => {
      expect(() => resolveEffectiveMeterTariff([{ scopeType: 'PROJECT', scopeId: 'proj-1', utilityBasePrice: '0.0000' }], { projectId: 'proj-1' })).toThrowError(SmartMeterRuleError);
      expect(() => resolveEffectiveMeterTariff([{ scopeType: 'PROJECT', scopeId: 'proj-1', markupPerKwh: '-0.0100' }], { projectId: 'proj-1' })).toThrowError(SmartMeterRuleError);
      expect(() => resolveEffectiveMeterTariff([{ scopeType: 'PROJECT', scopeId: 'proj-1', utilityBasePrice: 0.5 as unknown as string }], { projectId: 'proj-1' })).toThrowError(MoneyGuardError);
      expect(() => resolveEffectiveMeterTariff([{ scopeType: 'PROJECT', scopeId: 'proj-1', utilityBasePrice: '***' }], { projectId: 'proj-1' })).toThrowError(MoneyGuardError);
    });
  });

  describe('calculateMeterReadingDeduction（读数增量扣费、ROUND_HALF_UP 与倒退拦截）', () => {
    it('按 0.5000 + 0.1000 = 0.6000 与 ROUND_HALF_UP 计算扣费算例', () => {
      const tariff = resolveEffectiveMeterTariff([{ scopeType: 'PROJECT', scopeId: 'proj-1', utilityBasePrice: '0.5000' }], { projectId: 'proj-1' });
      expect(tariff.effectiveUnitPrice).toBe('0.6000');

      const res1 = calculateMeterReadingDeduction({ prevReadingKwh: '100.0000', currReadingKwh: '133.3400', balanceBefore: '100.00', tariff });
      expect(res1.deltaKwh).toBe('33.3400');
      expect(res1.deductedAmount).toBe('20.00');
      expect(res1.balanceAfter).toBe('80.00');
      expect(res1.triggeredLowBalance).toBe(false);
      expect(res1.triggeredPowerOff).toBe(false);
      expect(res1.powerState).toBe('ON');

      const tariff55 = resolveEffectiveMeterTariff([{ scopeType: 'PROJECT', scopeId: 'proj-1', utilityBasePrice: '0.4500', markupPerKwh: '0.1000' }], { projectId: 'proj-1' });
      const res2 = calculateMeterReadingDeduction({ prevReadingKwh: '0.0000', currReadingKwh: '10.0100', balanceBefore: '50.00', tariff: tariff55 });
      expect(res2.deductedAmount).toBe('5.51');
      expect(res2.balanceAfter).toBe('44.49');
    });

    it('零增量读数扣费 0.00；新读数低于旧读数抛出 METER_READING_REGRESSION', () => {
      const pendingTariff = resolveEffectiveMeterTariff([], { projectId: 'proj-1' });
      const zeroRes = calculateMeterReadingDeduction({ prevReadingKwh: '12.5000', currReadingKwh: '12.5000', balanceBefore: '25.00', tariff: pendingTariff });
      expect(zeroRes.deltaKwh).toBe('0.0000');
      expect(zeroRes.deductedAmount).toBe('0.00');
      expect(zeroRes.balanceAfter).toBe('25.00');

      expect(() => calculateMeterReadingDeduction({ prevReadingKwh: '12.5000', currReadingKwh: '12.4999', balanceBefore: '25.00', tariff: pendingTariff })).toThrowError(/METER_READING_REGRESSION/);
    });

    it('供电局电价未采集（null）时拒绝非零用量扣费并抛出 METER_UTILITY_PRICE_PENDING', () => {
      const pendingTariff = resolveEffectiveMeterTariff([], { projectId: 'proj-1' });
      expect(() => calculateMeterReadingDeduction({ prevReadingKwh: '10.0000', currReadingKwh: '11.0000', balanceBefore: '100.00', tariff: pendingTariff })).toThrowError(/METER_UTILITY_PRICE_PENDING/);
    });
  });

  describe('evaluateMeterBalanceStatus & calculateMeterRecharge（低余额 < 20.00、归零 <= 0.00 断电与充值复电）', () => {
    it('精确校验 20.00 不触发、19.99 触发低余额，0.00 及负余额触发断电', () => {
      const at20 = evaluateMeterBalanceStatus({ balanceYuan: '20.00' });
      expect(at20.isLowBalance).toBe(false);
      expect(at20.shouldTriggerLowBalanceAlert).toBe(false);
      expect(at20.shouldCutOffPower).toBe(false);
      expect(at20.shouldResolveAlertEpisode).toBe(true);

      const at1999 = evaluateMeterBalanceStatus({ balanceYuan: '19.99' });
      expect(at1999.isLowBalance).toBe(true);
      expect(at1999.shouldTriggerLowBalanceAlert).toBe(true);
      expect(at1999.shouldCutOffPower).toBe(false);
      expect(at1999.shouldResolveAlertEpisode).toBe(false);

      const atZero = evaluateMeterBalanceStatus({ balanceYuan: '0.00', currentPowerState: 'ON' });
      expect(atZero.shouldTriggerLowBalanceAlert).toBe(false);
      expect(atZero.shouldCutOffPower).toBe(true);
      expect(atZero.nextPowerState).toBe('OFF');

      const atNegative = evaluateMeterBalanceStatus({ balanceYuan: '-1.50', currentPowerState: 'ON' });
      expect(atNegative.shouldCutOffPower).toBe(true);
      expect(atNegative.nextPowerState).toBe('OFF');
    });

    it('断电后充值恢复正余额自动复电，充至 >= 20.00 收敛告警；非正充值金额拒绝', () => {
      const partial = calculateMeterRecharge({ balanceBefore: '-2.00', amount: '15.00', currentPowerState: 'OFF' });
      expect(partial.balanceAfter).toBe('13.00');
      expect(partial.powerRestored).toBe(true);
      expect(partial.powerState).toBe('ON');
      expect(partial.shouldResolveAlertEpisode).toBe(false);
      expect(partial.remainsLowBalance).toBe(true);

      const full = calculateMeterRecharge({ balanceBefore: '13.00', amount: '7.00', currentPowerState: 'ON' });
      expect(full.balanceAfter).toBe('20.00');
      expect(full.powerRestored).toBe(false);
      expect(full.powerState).toBe('ON');
      expect(full.shouldResolveAlertEpisode).toBe(true);
      expect(full.remainsLowBalance).toBe(false);

      expect(() => calculateMeterRecharge({ balanceBefore: '0.00', amount: '0.00', currentPowerState: 'OFF' })).toThrowError(/INVALID_AMOUNT/);
    });
  });

  describe('基于属性的测试（电量与余额守恒、单调性与阈值一致性，seed=20261208）', () => {
    it('连续读数扣费与充值满足余额守恒、扣费单调非负且阈值判定一致', () => {
      const rand = createPrng(20261208);
      const tariff = resolveEffectiveMeterTariff(
        [{ scopeType: 'PROJECT', scopeId: 'proj-prop', utilityBasePrice: '0.5000', markupPerKwh: '0.1000' }],
        { projectId: 'proj-prop' },
      );
      const formatCents = (cents: number): string => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
      let prevKwh = '0.0000';
      let balance = '100.00';

      for (let i = 0; i < 60; i += 1) {
        const deltaStep = formatCents(Math.floor(rand() * 2500));
        const currKwh = toRateStr(toDecimal(prevKwh).plus(toDecimal(deltaStep)));
        const deduction = calculateMeterReadingDeduction({ prevReadingKwh: prevKwh, currReadingKwh: currKwh, balanceBefore: balance, tariff });

        expect(compareMoney(deduction.deductedAmount, '0.00')).toBeGreaterThanOrEqual(0);
        expect(deduction.balanceAfter).toBe(subMoney(balance, deduction.deductedAmount));
        expect(deduction.triggeredPowerOff).toBe(compareMoney(deduction.balanceAfter, '0.00') <= 0);
        expect(deduction.triggeredLowBalance).toBe(
          compareMoney(deduction.balanceAfter, '0.00') > 0 && compareMoney(deduction.balanceAfter, tariff.lowBalanceThreshold) < 0,
        );

        prevKwh = currKwh;
        balance = deduction.balanceAfter;

        if (compareMoney(balance, '10.00') < 0) {
          const rechargeAmt = formatCents(Math.floor(rand() * 5000) + 100);
          const recharged = calculateMeterRecharge({ balanceBefore: balance, amount: rechargeAmt, currentPowerState: deduction.powerState });
          expect(recharged.balanceAfter).toBe(addMoney(balance, rechargeAmt));
          balance = recharged.balanceAfter;
        }
      }
    });
  });
});
