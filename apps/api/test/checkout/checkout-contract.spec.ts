import { describe, expect, it } from 'vitest';
import { checkoutApplicationSchema } from '../../src/checkout/checkout.schemas';

describe('RQ-011 退租申请请求契约（§6.1）', () => {
  it('合法请求应解析并保留退租类型与期望退租日', () => {
    expect(checkoutApplicationSchema.parse({ expectedDate: '2026-12-09', checkoutType: 'EARLY_TENANT' })).toEqual({
      expectedDate: '2026-12-09',
      checkoutType: 'EARLY_TENANT',
    });
  });
  it('房屋问题原因应去除首尾空白', () => {
    const parsed = checkoutApplicationSchema.parse({
      expectedDate: '2026-12-09',
      checkoutType: 'EARLY_HOUSE_ISSUE',
      houseIssueReason: ' 测试-勿用-墙面渗水 ',
    });
    expect(parsed.houseIssueReason).toBe('测试-勿用-墙面渗水');
  });
  it('应拒绝未知字段、非法日期、非法类型与超长原因', () => {
    expect(checkoutApplicationSchema.safeParse({ expectedDate: '2026-12-09', checkoutType: 'NORMAL', vacantDays: 1 }).success).toBe(false);
    expect(checkoutApplicationSchema.safeParse({ expectedDate: '2026-02-30', checkoutType: 'NORMAL' }).success).toBe(false);
    expect(checkoutApplicationSchema.safeParse({ expectedDate: '2026-12-09', checkoutType: 'UNKNOWN' }).success).toBe(false);
    expect(checkoutApplicationSchema.safeParse({ expectedDate: '2026-12-09', checkoutType: 'EARLY_HOUSE_ISSUE', houseIssueReason: '测'.repeat(201) }).success).toBe(false);
  });
  it('应拒绝缺失期望退租日或退租类型', () => {
    expect(checkoutApplicationSchema.safeParse({ checkoutType: 'NORMAL' }).success).toBe(false);
    expect(checkoutApplicationSchema.safeParse({ expectedDate: '2026-12-09' }).success).toBe(false);
  });
});