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