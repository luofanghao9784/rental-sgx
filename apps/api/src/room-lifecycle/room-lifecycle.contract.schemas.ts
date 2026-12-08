import { z } from 'zod';
import { decimalMoneySchema, isoDateSchema } from '../property/property-write.schemas';

// RQ-004 §6.1：续租/换房/提前退租一律十进制字符串金额、严格拒绝未知字段。
export const contractRenewalSchema = z
  .object({
    signDate: isoDateSchema.optional(),
    newMonthlyRent: decimalMoneySchema.optional(),
    newUnitPrice: decimalMoneySchema.optional(),
    expectedContractVersion: z.number().int().min(0),
    expectedRoomVersion: z.number().int().min(0),
  })
  .strict();

export const roomExchangeSchema = z
  .object({
    targetRoomId: z.string().uuid(),
    reasonCategory: z.string().trim().min(1).max(50),
    houseIssueReason: z.string().trim().max(500).optional(),
    serviceFee: decimalMoneySchema.optional(),
    evidenceFileId: z.string().uuid().optional(),
    expectedContractVersion: z.number().int().min(0),
    expectedSourceRoomVersion: z.number().int().min(0),
    expectedTargetRoomVersion: z.number().int().min(0),
  })
  .strict();

export const earlyTerminationSchema = z
  .object({
    expectedDate: isoDateSchema,
    reason: z.string().trim().min(1).max(500),
    houseIssueReason: z.string().trim().max(500).optional(),
    expectedContractVersion: z.number().int().min(0),
    expectedRoomVersion: z.number().int().min(0),
  })
  .strict();

export type ContractRenewalInput = z.infer<typeof contractRenewalSchema>;
export type RoomExchangeInput = z.infer<typeof roomExchangeSchema>;
export type EarlyTerminationInput = z.infer<typeof earlyTerminationSchema>;
