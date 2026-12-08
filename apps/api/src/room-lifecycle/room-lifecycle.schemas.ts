import { z } from 'zod';
import { decimalMoneySchema, isoDateSchema } from '../property/property-write.schemas';

// RQ-004 §6.1：金额/读数一律十进制字符串（禁止 JSON number），未知字段严格拒绝。
export const roomStatusEventSchema = z.enum([
  'PREPARE_READY',
  'REVERT_PREPARE',
  'CHECK_IN',
  'RENEW',
  'START_CHECKOUT',
  'START_EXCHANGE',
  'EARLY_TERMINATE',
  'COMPLETE_CHECKOUT',
]);

export const statusTransitionSchema = z
  .object({
    eventType: roomStatusEventSchema,
    reason: z.string().trim().min(1).max(500),
    contractId: z.string().uuid().optional(),
    checkoutId: z.string().uuid().optional(),
    expectedVersion: z.number().int().min(0),
  })
  .strict();

export const earnestDepositSchema = z
  .object({
    tenantId: z.string().uuid(),
    amount: decimalMoneySchema.optional(),
    remark: z.string().trim().max(500).optional(),
  })
  .strict();

export const earnestActionSchema = z.enum(['REFUND', 'FORFEIT', 'OFFSET']);
export const earnestOffsetModeSchema = z.enum(['RENT', 'DEPOSIT']);

export const settleEarnestDepositSchema = z
  .object({
    action: earnestActionSchema,
    offsetMode: earnestOffsetModeSchema.optional(),
    contractId: z.string().uuid().optional(),
    reason: z.string().trim().min(1).max(500),
    expectedVersion: z.number().int().min(0),
  })
  .strict();

export const handoverItemConditionSchema = z.enum(['INTACT', 'DAMAGED']);

export const handoverItemSchema = z
  .object({
    sourceItemId: z.string().uuid(),
    condition: handoverItemConditionSchema,
    note: z.string().trim().max(500).optional(),
  })
  .strict();

// 明细最多 200 行：清单深拷贝规模受 RQ-002 家具清单上限约束，防止超长载荷。
export const moveInHandoverSchema = z
  .object({
    signedDate: isoDateSchema,
    meterReading: decimalMoneySchema,
    items: z.array(handoverItemSchema).max(200),
    lockRemark: z.string().trim().max(500).optional(),
    attachmentFileId: z.string().uuid().optional(),
    expectedRoomVersion: z.number().int().min(0),
  })
  .strict();

export type StatusTransitionInput = z.infer<typeof statusTransitionSchema>;
export type EarnestDepositInput = z.infer<typeof earnestDepositSchema>;
export type SettleEarnestDepositInput = z.infer<typeof settleEarnestDepositSchema>;
export type MoveInHandoverInput = z.infer<typeof moveInHandoverSchema>;
export type HandoverItemInput = z.infer<typeof handoverItemSchema>;