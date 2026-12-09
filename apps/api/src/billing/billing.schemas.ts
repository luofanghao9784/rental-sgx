import { z } from 'zod';

/** POST /api/v1/contracts/:contractId/bills/generate 请求体（RQ-008 §6.1）。 */
export const GenerateBillsBodySchema = z
  .object({
    expectedContractVersion: z.number().int().nonnegative(),
    earnestTarget: z.enum(['RENT', 'DEPOSIT']).optional(),
  })
  .strict();
export type GenerateBillsBody = z.infer<typeof GenerateBillsBodySchema>;

export const BillLineSummarySchema = z.object({
  lineKind: z.enum(['RENT', 'DEPOSIT', 'LATE_FEE', 'PARKING_FEE', 'OTHER']),
  label: z.string().min(1),
  amount: z.string().min(1),
});
export type BillLineSummaryContract = z.infer<typeof BillLineSummarySchema>;

export const BillSummarySchema = z.object({
  billId: z.string().uuid(),
  billNo: z.string().min(1),
  billKind: z.enum(['RENT', 'DEPOSIT', 'OTHER']),
  periodNo: z.number().int().nonnegative(),
  periodStart: z.string().min(1),
  periodEnd: z.string().min(1),
  dueDate: z.string().min(1),
  receivableAmount: z.string().min(1),
  receivedAmount: z.string().min(1),
  waivedAmount: z.string().min(1),
  status: z.enum(['UNPAID', 'PARTIAL', 'PAID', 'OVERDUE']),
  version: z.number().int().nonnegative(),
  lines: z.array(BillLineSummarySchema),
});
export type BillSummaryContract = z.infer<typeof BillSummarySchema>;

export const ListBillsResponseSchema = z.object({ bills: z.array(BillSummarySchema) });
export type ListBillsResponse = z.infer<typeof ListBillsResponseSchema>;

/** POST /api/v1/bills/:billId/collections 请求体（RQ-008 §6.1，金额只收十进制字符串）。 */
export const CollectBillBodySchema = z
  .object({
    amount: z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/, '金额必须为十进制字符串'),
    collectionChannel: z.enum(['CORPORATE_TRANSFER', 'ONLINE_PAYMENT', 'CORPORATE_QR']),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict();
export type CollectBillBody = z.infer<typeof CollectBillBodySchema>;

export const CollectionSummarySchema = z.object({
  collectionId: z.string().uuid(),
  billId: z.string().uuid(),
  amount: z.string().min(1),
  collectionChannel: z.enum(['CORPORATE_TRANSFER', 'ONLINE_PAYMENT', 'CORPORATE_QR']),
  receivedAmount: z.string().min(1),
  outstandingAmount: z.string().min(1),
  status: z.enum(['UNPAID', 'PARTIAL', 'PAID', 'OVERDUE']),
  version: z.number().int().nonnegative(),
});
export type CollectionSummaryContract = z.infer<typeof CollectionSummarySchema>;

/** POST /api/v1/contracts/:contractId/signing-collections 请求体（RQ-008 §6.1，签约首日合并收款）。 */
export const SigningCollectionBodySchema = z
  .object({
    amount: z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/, '金额必须为十进制字符串'),
    collectionChannel: z.enum(['CORPORATE_TRANSFER', 'ONLINE_PAYMENT', 'CORPORATE_QR']),
    expectedContractVersion: z.number().int().nonnegative(),
    expectedBillVersions: z.array(z.object({ billId: z.string().uuid(), expectedVersion: z.number().int().nonnegative() }).strict()).min(1).max(20),
  })
  .strict();
export type SigningCollectionBody = z.infer<typeof SigningCollectionBodySchema>;

export const SigningCollectionResponseSchema = z.object({
  contractId: z.string().uuid(),
  totalAmount: z.string().min(1),
  collections: z.array(CollectionSummarySchema),
});
export type SigningCollectionResponse = z.infer<typeof SigningCollectionResponseSchema>;

export const GenerateBillsResponseSchema = z.object({
  bills: z.array(BillSummarySchema),
  generated: z.boolean(),
});
export type GenerateBillsResponse = z.infer<typeof GenerateBillsResponseSchema>;

/** POST /api/v1/bills/:billId/late-fee/accrue 请求体（RQ-008 §6.1 #73）。 */
export const AccrueLateFeeBodySchema = z
  .object({
    asOfDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'asOfDate 必须为 YYYY-MM-DD').optional(),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict();
export type AccrueLateFeeBody = z.infer<typeof AccrueLateFeeBodySchema>;

export const LateFeeAccrueResponseSchema = z.object({
  billId: z.string().uuid(),
  overdueDays: z.number().int().nonnegative(),
  accruedAmount: z.string().min(1),
  addedLine: z.boolean(),
  receivableAmount: z.string().min(1),
  currentDebt: z.string().min(1),
  terminable: z.boolean(),
  version: z.number().int().nonnegative(),
});
export type LateFeeAccrueResponse = z.infer<typeof LateFeeAccrueResponseSchema>;

/** POST /api/v1/bills/:billId/waivers 请求体（RQ-008 §6.1 #73）。 */
export const WaiveBillBodySchema = z
  .object({
    amount: z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/, '金额必须为十进制字符串'),
    reason: z.string().trim().min(1).max(500),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict();
export type WaiveBillBody = z.infer<typeof WaiveBillBodySchema>;

export const BillWaiverResponseSchema = z.object({
  waiverId: z.string().uuid(),
  billId: z.string().uuid(),
  amount: z.string().min(1),
  waivedAmount: z.string().min(1),
  remainingDebt: z.string().min(1),
  settled: z.boolean(),
  status: z.enum(['UNPAID', 'PARTIAL', 'PAID', 'OVERDUE']),
  version: z.number().int().nonnegative(),
});
export type BillWaiverResponse = z.infer<typeof BillWaiverResponseSchema>;
