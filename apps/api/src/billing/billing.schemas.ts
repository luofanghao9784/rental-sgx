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

export const GenerateBillsResponseSchema = z.object({
  bills: z.array(BillSummarySchema),
  generated: z.boolean(),
});
export type GenerateBillsResponse = z.infer<typeof GenerateBillsResponseSchema>;
