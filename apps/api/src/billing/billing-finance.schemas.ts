import { z } from 'zod';
import { decimalMoneySchema, isoDateSchema } from '../property/property-write.schemas';

/**
 * RQ-008 §6.1 财务类接口契约（#74 发票标记 / #75 委托方应付结算 / #76 单位整租汇总账单）。
 * 金额、面积、单价一律十进制字符串（禁 JSON number），日期为 YYYY-MM-DD 自然日，与冻结的 http-envelope 错误包保持一致。
 */

/** #74 PATCH /api/v1/bills/:billId/invoice-mark 请求体（RQ-008 §6.1，AC-4 C-B-P1）。 */
export const InvoiceMarkBodySchema = z
  .object({
    invoiceRequired: z.boolean(),
    invoiceType: z.string().trim().min(1).max(64).nullable().optional(),
    invoiceIssued: z.boolean(),
    invoiceRecordId: z.string().uuid().nullable().optional(),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict();
export type InvoiceMarkBody = z.infer<typeof InvoiceMarkBodySchema>;

export const InvoiceMarkResponseSchema = z.object({
  billId: z.string().uuid(),
  invoiceRequired: z.boolean(),
  invoiceType: z.string().min(1).nullable(),
  invoiceIssued: z.boolean(),
  invoiceRecordId: z.string().uuid().nullable(),
  version: z.number().int().nonnegative(),
});
export type InvoiceMarkResponse = z.infer<typeof InvoiceMarkResponseSchema>;

export const LandlordPayablePhaseCodeSchema = z.enum(['CULTIVATION', 'TWO_MONTH', 'FOUR_MONTH', 'MONTHLY']);
export type LandlordPayablePhaseCode = z.infer<typeof LandlordPayablePhaseCodeSchema>;

/** #75 POST /api/v1/projects/:projectId/landlord-payables 请求体（RQ-008 §6.1）。 */
export const LandlordPayableBodySchema = z
  .object({
    phaseCode: LandlordPayablePhaseCodeSchema,
    periodStart: isoDateSchema,
    periodEnd: isoDateSchema,
    effectiveFrom: isoDateSchema.optional(),
    rentUnitPrice: decimalMoneySchema.optional(),
    propertyUnitPrice: decimalMoneySchema.optional(),
    welfareDeductionAmount: decimalMoneySchema.optional(),
    entrustPartyId: z.string().uuid().optional(),
    expectedProjectVersion: z.number().int().nonnegative(),
  })
  .strict();
export type LandlordPayableBody = z.infer<typeof LandlordPayableBodySchema>;

export const LandlordPayableItemSchema = z.object({
  itemKind: z.enum(['RENT', 'PROPERTY_FEE', 'WELFARE_DEDUCTION']),
  monthsCount: z.number().int().nonnegative(),
  amount: z.string().min(1),
  note: z.string().nullable(),
});
export type LandlordPayableItemContract = z.infer<typeof LandlordPayableItemSchema>;

export const LandlordPayableSettlementSchema = z.object({
  settlementId: z.string().uuid(),
  projectId: z.string().uuid(),
  entrustPartyId: z.string().uuid(),
  phaseCode: LandlordPayablePhaseCodeSchema,
  periodStart: z.string().min(1),
  periodEnd: z.string().min(1),
  effectiveFrom: z.string().min(1).nullable(),
  cumulativeAreaSqm: z.string().min(1),
  rentUnitPrice: z.string().min(1),
  propertyUnitPrice: z.string().min(1),
  totalPayable: z.string().min(1),
  version: z.number().int().nonnegative(),
  items: z.array(LandlordPayableItemSchema),
});
export type LandlordPayableSettlementContract = z.infer<typeof LandlordPayableSettlementSchema>;

export const LandlordPayableListResponseSchema = z.object({
  items: z.array(LandlordPayableSettlementSchema),
});
export type LandlordPayableListResponse = z.infer<typeof LandlordPayableListResponseSchema>;

/** #76 POST /api/v1/projects/:projectId/enterprise-bills 请求体（RQ-008 §6.1，AC-4）。 */
export const EnterpriseBillBodySchema = z
  .object({
    subjectId: z.string().uuid(),
    periodStart: isoDateSchema,
    periodEnd: isoDateSchema,
    billingCycle: z.string().trim().min(1).max(32),
    roomContractIds: z.array(z.string().uuid()).min(1).max(500),
    dueDate: isoDateSchema.optional(),
  })
  .strict();
export type EnterpriseBillBody = z.infer<typeof EnterpriseBillBodySchema>;

export const EnterpriseBillItemSchema = z.object({
  itemId: z.string().uuid(),
  roomId: z.string().uuid(),
  contractId: z.string().uuid(),
  tenantRefId: z.string().uuid(),
  employeeNameMasked: z.string().min(1),
  rentAmount: z.string().min(1),
  depositAmount: z.string().min(1),
  receivedAmount: z.string().min(1),
  outstandingAmount: z.string().min(1),
});
export type EnterpriseBillItemContract = z.infer<typeof EnterpriseBillItemSchema>;

export const EnterpriseBillResponseSchema = z.object({
  billId: z.string().uuid(),
  projectId: z.string().uuid(),
  subjectId: z.string().uuid(),
  subjectName: z.string().min(1),
  billingCycle: z.string().min(1),
  periodStart: z.string().min(1),
  periodEnd: z.string().min(1),
  dueDate: z.string().min(1),
  totalRent: z.string().min(1),
  totalDeposit: z.string().min(1),
  totalAmount: z.string().min(1),
  receivedAmount: z.string().min(1),
  version: z.number().int().nonnegative(),
  items: z.array(EnterpriseBillItemSchema),
});
export type EnterpriseBillResponse = z.infer<typeof EnterpriseBillResponseSchema>;

/** #76 POST /api/v1/projects/:projectId/enterprise-bills/collections 请求体（RQ-008 §6.1，按职工收款）。 */
export const EnterpriseCollectionBodySchema = z
  .object({
    itemId: z.string().uuid(),
    amount: decimalMoneySchema,
    collectionChannel: z.enum(['CORPORATE_TRANSFER', 'ONLINE_PAYMENT', 'CORPORATE_QR']),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict();
export type EnterpriseCollectionBody = z.infer<typeof EnterpriseCollectionBodySchema>;

export const EnterpriseCollectionResponseSchema = z.object({
  collectionId: z.string().uuid(),
  billId: z.string().uuid(),
  itemId: z.string().uuid(),
  amount: z.string().min(1),
  itemReceivedAmount: z.string().min(1),
  totalReceivedAmount: z.string().min(1),
  version: z.number().int().nonnegative(),
});
export type EnterpriseCollectionResponse = z.infer<typeof EnterpriseCollectionResponseSchema>;
