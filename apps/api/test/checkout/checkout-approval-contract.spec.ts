import { describe, expect, it } from 'vitest';
import { checkoutApprovalSchema } from '../../src/checkout/checkout.schemas';

describe('退租审批请求契约', () => {
  it('解析签批并去除意见首尾空白', () => {
    const parsed = checkoutApprovalSchema.parse({ action: 'APPROVE', comment: '  测试-勿用-同意  ', expectedVersion: 0 });
    expect(parsed).toEqual({ action: 'APPROVE', comment: '测试-勿用-同意', expectedVersion: 0 });
  });

  it('允许不填意见且拒绝未知字段', () => {
    expect(checkoutApprovalSchema.parse({ action: 'REJECT', expectedVersion: 2 })).toEqual({ action: 'REJECT', expectedVersion: 2 });
    expect(checkoutApprovalSchema.safeParse({ action: 'APPROVE', expectedVersion: 0, comment: '测试-勿用-意见', vacantDays: 1 }).success).toBe(false);
  });

  it('拒绝非法动作、缺失或非整数版本与超长意见', () => {
    expect(checkoutApprovalSchema.safeParse({ action: 'SIGN', expectedVersion: 0 }).success).toBe(false);
    expect(checkoutApprovalSchema.safeParse({ expectedVersion: 0 }).success).toBe(false);
    expect(checkoutApprovalSchema.safeParse({ action: 'APPROVE', expectedVersion: -1 }).success).toBe(false);
    expect(checkoutApprovalSchema.safeParse({ action: 'APPROVE', expectedVersion: 0.5 }).success).toBe(false);
    expect(checkoutApprovalSchema.safeParse({ action: 'APPROVE', expectedVersion: 0, comment: '测'.repeat(501) }).success).toBe(false);
  });

  it('拒绝非字符串意见与字符串版本号', () => {
    expect(checkoutApprovalSchema.safeParse({ action: 'APPROVE', expectedVersion: 0, comment: 42 }).success).toBe(false);
    expect(checkoutApprovalSchema.safeParse({ action: 'APPROVE', expectedVersion: '0' }).success).toBe(false);
  });
});