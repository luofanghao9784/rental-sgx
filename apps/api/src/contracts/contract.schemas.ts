import { parseIsoDateStrict } from '@sgx/domain-rules/leasing-rules';
import { z } from 'zod';

// RQ-006 §6.1：金额/比率一律十进制字符串，禁止 JSON number（浮点）、科学计数法与负号。
const CONTRACT_MONEY_PATTERN = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;
const CONTRACT_RATE_PATTERN = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,4})?$/;
const contractMoneySchema = z.string().regex(CONTRACT_MONEY_PATTERN, '金额必须为最多 2 位小数的十进制字符串（禁止 JSON number）');
const contractRateSchema = z.string().regex(CONTRACT_RATE_PATTERN, '比率必须为最多 4 位小数的十进制字符串（禁止 JSON number）');
// 非季付在 M1 未启用（TBD-RQ006-01）：先接受枚举值，再由领域规则统一抛 400 PAYMENT_METHOD_UNSUPPORTED。
const contractPaymentMethodSchema = z.enum(['QUARTERLY', 'MONTHLY', 'SEMI_ANNUAL', 'ANNUAL']);

export const contractParamsUpdateBodySchema = z.object({
  lessorName: z.string().trim().min(1).max(200),
  entrustPartyId: z.string().uuid().optional(),
  leaseTermMonths: z.number().int().min(1),
  paymentMethod: contractPaymentMethodSchema,
  payAheadDays: z.number().int().min(0),
  depositAmount: contractMoneySchema,
  overdueDailyRate: contractRateSchema,
  terminationOverdueDays: z.number().int().min(1),
  depositRefundDays: z.number().int().min(1),
  roundPartialMonthUp: z.boolean(),
  reason: z.string().trim().min(1).max(500),
  expectedVersion: z.number().int().min(0).nullable(),
}).strict();
export type ContractParamsUpdateBody = z.infer<typeof contractParamsUpdateBodySchema>;

// RQ-006 §6.1：签约日期必须为真实存在的 YYYY-MM-DD（用领域日期工具校验，禁止 JS Date 宽松解析）。
const contractIsoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期必须为 YYYY-MM-DD').refine(
  (value) => parseIsoDateStrict(value) !== null,
  '日期必须为真实存在的日期',
);

export const contractLeaseModeSchema = z.enum(['INDIVIDUAL', 'ENTERPRISE']);
export const contractIdSchema = z.string().uuid();

export const createContractBodySchema = z.object({
  roomId: z.string().uuid(),
  tenantId: z.string().uuid(),
  entrustPartyId: z.string().uuid().optional(),
  signDate: contractIsoDateSchema,
  leaseMode: contractLeaseModeSchema,
  enterpriseName: z.string().trim().min(1).max(200).optional(),
  paymentMethod: contractPaymentMethodSchema.optional(),
  earnestApplied: z.boolean().optional(),
  scanFileId: z.string().uuid().nullable().optional(),
}).strict();
export type CreateContractBody = z.infer<typeof createContractBodySchema>;
