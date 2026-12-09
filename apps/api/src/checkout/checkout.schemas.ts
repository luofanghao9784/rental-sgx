import type { CheckoutType } from '@prisma/client';
import { z } from 'zod';

/** RQ-011 §6.1：退租申请请求契约，严格拒绝未知字段与浮点/非法日期。 */
export const CHECKOUT_TYPES = ['NORMAL', 'EARLY_TENANT', 'EARLY_HOUSE_ISSUE', 'EXCHANGE'] as const satisfies readonly CheckoutType[];

const isNaturalDate = (value: string): boolean => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
};

export const checkoutApplicationSchema = z
  .object({
    expectedDate: z.string().trim().refine(isNaturalDate, { message: 'expectedDate 必须是自然日期 YYYY-MM-DD' }),
    checkoutType: z.enum(CHECKOUT_TYPES),
    houseIssueReason: z.string().trim().max(200).optional(),
  })
  .strict();

export type CheckoutApplicationInput = z.infer<typeof checkoutApplicationSchema>;

export const checkoutInspectionItemSchema = z
  .object({
    handoverItemId: z.string().uuid().optional(),
    itemName: z.string().trim().min(1).max(200),
    isIntact: z.boolean(),
    damageAmount: z.string().trim().min(1).max(32),
    evidenceFileId: z.string().uuid().optional(),
    remark: z.string().trim().max(200).optional(),
  })
  .strict();

export const checkoutInspectionSchema = z
  .object({
    inspectedDate: z.string().trim().refine(isNaturalDate, { message: 'inspectedDate 必须是自然日期 YYYY-MM-DD' }),
    meterReading: z.string().trim().max(32).optional(),
    items: z.array(checkoutInspectionItemSchema).max(200).default([]),
    reinspectReason: z.string().trim().max(200).optional(),
    expectedVersion: z.number().int().min(0),
  })
  .strict();

export type CheckoutInspectionInput = z.infer<typeof checkoutInspectionSchema>;

export const checkoutSettlementSchema = z.object({
  exchangeServiceFee: z.string().trim().max(32).optional(),
  confirmedDate: z.string().trim().refine(isNaturalDate).optional(),
  expectedVersion: z.number().int().min(0),
}).strict();
export type CheckoutSettlementBody = z.infer<typeof checkoutSettlementSchema>;

/** RQ-011 §6.1：四级审批操作契约（签批/驳回/重新提交）。 */
export const CHECKOUT_APPROVAL_ACTIONS = ['APPROVE', 'REJECT', 'RESUBMIT'] as const;

export const checkoutApprovalSchema = z
  .object({
    action: z.enum(CHECKOUT_APPROVAL_ACTIONS),
    comment: z.string().trim().max(500).optional(),
    expectedVersion: z.number().int().min(0),
  })
  .strict();

export type CheckoutApprovalBody = z.infer<typeof checkoutApprovalSchema>;

/** RQ-011 §6.1：财务退款/换房结清契约；金额一律由服务端结算快照派生，不收客户端金额。 */
export const CHECKOUT_REFUND_MODES = ['ORIGINAL_ACCOUNT', 'EXCHANGE_TRANSFER'] as const;

export const checkoutRefundSchema = z
  .object({
    refundMode: z.enum(CHECKOUT_REFUND_MODES),
    originalAccountSnapshot: z.string().trim().max(200).optional(),
    targetContractId: z.string().uuid().optional(),
    expectedVersion: z.number().int().min(0),
  })
  .strict();

export type CheckoutRefundBody = z.infer<typeof checkoutRefundSchema>;
