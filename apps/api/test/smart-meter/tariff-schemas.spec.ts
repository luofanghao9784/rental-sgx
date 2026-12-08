import { describe, expect, it } from 'vitest';
import { meterTariffUpdateSchema } from '../../src/smart-meter/smart-meter.schemas';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const ROOM_ID = '22222222-2222-4222-8222-222222222222';

function validInput(): Record<string, unknown> {
  return {
    scopeType: 'ROOM',
    scopeId: ROOM_ID,
    utilityBasePrice: '0.5000',
    markupPerKwh: '0.1000',
    lowBalanceThreshold: '20.00',
    expectedVersion: 0,
  };
}

describe('智能电表电价写入请求校验（RQ-009 §6.2，无库单测）', () => {
  it('接受三级作用域、可空价格字段与 0 起始版本，并保留四位/两位小数精度', () => {
    const parsed = meterTariffUpdateSchema.parse(validInput());
    expect(parsed.scopeType).toBe('ROOM');
    expect(parsed.utilityBasePrice).toBe('0.5000');
    expect(parsed.markupPerKwh).toBe('0.1000');
    expect(parsed.lowBalanceThreshold).toBe('20.00');
    expect(parsed.expectedVersion).toBe(0);

    const nullable = meterTariffUpdateSchema.parse({ scopeType: 'PROJECT', scopeId: PROJECT_ID, expectedVersion: 3 });
    expect(nullable.utilityBasePrice).toBeUndefined();
    expect(nullable.markupPerKwh).toBeUndefined();
    expect(nullable.lowBalanceThreshold).toBeUndefined();
  });

  it('拒绝未知字段、非法作用域/作用域 ID、负版本与非规格价格文本', () => {
    expect(meterTariffUpdateSchema.safeParse({ ...validInput(), extra: 1 }).success).toBe(false);
    expect(meterTariffUpdateSchema.safeParse({ ...validInput(), scopeType: 'CITY' }).success).toBe(false);
    expect(meterTariffUpdateSchema.safeParse({ ...validInput(), scopeId: 'not-a-uuid' }).success).toBe(false);
    expect(meterTariffUpdateSchema.safeParse({ ...validInput(), expectedVersion: -1 }).success).toBe(false);
    expect(meterTariffUpdateSchema.safeParse({ ...validInput(), expectedVersion: 1.5 }).success).toBe(false);
    expect(meterTariffUpdateSchema.safeParse({ ...validInput(), utilityBasePrice: '0.50001' }).success).toBe(false);
    expect(meterTariffUpdateSchema.safeParse({ ...validInput(), markupPerKwh: '-0.1000' }).success).toBe(false);
    expect(meterTariffUpdateSchema.safeParse({ ...validInput(), lowBalanceThreshold: '20.001' }).success).toBe(false);
    expect(meterTariffUpdateSchema.safeParse({ ...validInput(), utilityBasePrice: '1e2' }).success).toBe(false);
  });
});
