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

// RQ-006 §4.2：住建备案五态流转；推进 ENTERED 必须携带非空备案号（领域规则二次校验）。
export const housingFilingStatusSchema = z.enum(['PENDING_ENTRY', 'ENTERED', 'UNDER_FINAL_REVIEW', 'FILED', 'FINAL_REVIEW_REJECTED']);
export const housingFilingTransitionBodySchema = z.object({
  toStatus: housingFilingStatusSchema,
  filingNo: z.string().trim().min(1).max(100).optional(),
  reason: z.string().trim().min(1).max(500),
  expectedVersion: z.number().int().min(0),
}).strict();
export type HousingFilingTransitionBody = z.infer<typeof housingFilingTransitionBodySchema>;

// RQ-006 §4.2/§6.1：公安备案只记状态；status 先按字符串接收，非法枚举由服务层统一返回 POLICE_FILING_STATUS_INVALID。
export const policeFilingUpdateBodySchema = z.object({
  status: z.string().trim().min(1).max(50),
  reason: z.string().trim().min(1).max(500),
  expectedVersion: z.number().int().min(0),
}).strict();
export type PoliceFilingUpdateBody = z.infer<typeof policeFilingUpdateBodySchema>;

// RQ-006 §6.1 导出过滤：状态与签约日期区间；空过滤返回全项目（空数据集仍返表头模板）。
export const housingFilingExportQuerySchema = z.object({
  status: z.enum(['PENDING_ENTRY', 'ENTERED', 'UNDER_FINAL_REVIEW', 'FILED', 'FINAL_REVIEW_REJECTED']).optional(),
  signDateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  signDateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
}).strict();
export type HousingFilingExportQuery = z.infer<typeof housingFilingExportQuerySchema>;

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

// RQ-006 §4.2/§6.1：生命周期 AMEND|RENEW|TERMINATE|RESCIND；RENEW 必带已生成续租子合同 id。
export const contractLifecycleBodySchema = z.object({
  action: z.enum(['AMEND', 'RENEW', 'TERMINATE', 'RESCIND']),
  reason: z.string().trim().min(1).max(500),
  targetContractId: z.string().uuid().optional(),
  expectedVersion: z.number().int().min(0),
}).strict();
export type ContractLifecycleBody = z.infer<typeof contractLifecycleBodySchema>;
