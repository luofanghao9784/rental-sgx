import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { DomainHttpException } from '../../src/common/http-envelope';
import { computeInspectionPlan, computeInspectionRefundDeadline, normalizeInspectionAmount, validateInspectionInput } from '../../src/checkout/checkout-inspection';
import { checkoutInspectionSchema } from '../../src/checkout/checkout.schemas';

const expectDomainError = async (run: () => unknown, status: number, code: string): Promise<void> => {
  try { await run(); } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    const domainError = error as DomainHttpException;
    expect(domainError.getStatus()).toBe(status);
    expect(domainError.errorCode).toBe(code);
    return;
  }
  throw new Error('预期抛出 DomainHttpException，但调用成功返回');
};

const item = (overrides: Record<string, unknown> = {}) => ({ itemName: '测试-勿用-餐桌', isIntact: false, damageAmount: '200.00', ...overrides });
const body = (overrides: Record<string, unknown> = {}) => ({ inspectedDate: '2026-12-09', meterReading: '12345.6', items: [item()], expectedVersion: 0, ...overrides });

describe('验房金额与清单（纯规则）', () => {
  it('金额只接受两位小数非负 Decimal 字符串并补零', () => {
    expect(normalizeInspectionAmount('12345.6', '电表读数')).toBe('12345.60');
    expect(normalizeInspectionAmount(' 200 ', '损坏赔付')).toBe('200.00');
    void expectDomainError(() => normalizeInspectionAmount('12.345', '损坏赔付'), 400, 'INVALID_AMOUNT');
    void expectDomainError(() => normalizeInspectionAmount('-1.00', '损坏赔付'), 400, 'INVALID_AMOUNT');
  });

  it('缺读数、空清单、非法损坏金额分别给专用错误码', () => {
    void expectDomainError(() => validateInspectionInput(checkoutInspectionSchema.parse(body({ meterReading: undefined }))), 400, 'METER_READING_REQUIRED');
    void expectDomainError(() => validateInspectionInput(checkoutInspectionSchema.parse(body({ items: [] }))), 400, 'INSPECTION_INCOMPLETE');
    void expectDomainError(() => validateInspectionInput(checkoutInspectionSchema.parse(body({ items: [item({ damageAmount: 'abc' })] }))), 400, 'INVALID_AMOUNT');
  });

  it('合法清单计算损坏合计并保留可选字段为空', () => {
    const validated = validateInspectionInput(checkoutInspectionSchema.parse(body({ items: [item(), item({ itemName: '测试-勿用-衣柜', damageAmount: '75.5', isIntact: true })] })));
    expect(validated.meterReading).toBe('12345.60');
    expect(validated.damageTotal).toBe('275.50');
    expect(validated.items).toEqual([
      { handoverItemId: null, itemName: '测试-勿用-餐桌', isIntact: false, damageAmount: '200.00', evidenceFileId: null, remark: null },
      { handoverItemId: null, itemName: '测试-勿用-衣柜', isIntact: true, damageAmount: '75.50', evidenceFileId: null, remark: null },
    ]);
  });
});

describe('验房版本与重验（纯规则）', () => {
  it('首次验房版本 1，审批前重验版本递增且必须填原因', () => {
    expect(computeInspectionPlan({ status: 'APPLIED', latestInspectionVersion: null })).toEqual({ inspectionVersion: 1, isReinspection: false, auditAction: 'checkout:inspect' });
    expect(computeInspectionPlan({ status: 'INSPECTED', latestInspectionVersion: 2, reinspectReason: '测试-勿用-复核' })).toEqual({ inspectionVersion: 3, isReinspection: true, auditAction: 'checkout:reinspect' });
    void expectDomainError(() => computeInspectionPlan({ status: 'INSPECTED', latestInspectionVersion: 2 }), 400, 'INSPECTION_REASON_REQUIRED');
  });

  it('审批开始及之后状态一律锁定', () => {
    for (const status of ['IN_APPROVAL', 'APPROVED', 'REJECTED', 'REFUNDED', 'CLOSED']) {
      void expectDomainError(() => computeInspectionPlan({ status, latestInspectionVersion: 1, reinspectReason: '测试-勿用-复核' }), 409, 'INSPECTION_LOCKED');
    }
  });

  it('退款截止日为验房日 +7 天并跨月', () => {
    expect(computeInspectionRefundDeadline('2026-12-09')).toBe('2026-12-16');
    expect(computeInspectionRefundDeadline('2026-12-28')).toBe('2027-01-04');
  });
});

describe('验房请求契约（Zod）', () => {
  it('缺省 items 为空数组，拒绝未知字段/缺版本/非法日期/非法 UUID', () => {
    const parsed = checkoutInspectionSchema.parse({ inspectedDate: '2026-12-09', expectedVersion: 0 });
    expect(parsed.items).toEqual([]);
    expect(parsed.meterReading).toBeUndefined();
    const invalid = [
      { ...body(), unknownField: 1 },
      { inspectedDate: '2026-12-09', items: [] },
      { ...body(), inspectedDate: '2026-02-30' },
      { ...body(), items: [item({ handoverItemId: 'not-uuid' })] },
    ];
    for (const candidate of invalid) expect(() => checkoutInspectionSchema.parse(candidate)).toThrow(ZodError);
  });
});
