import { z } from 'zod';

export const WorkOrderStatusSchema = z.enum(['PENDING_ACCEPTANCE', 'IN_PROGRESS', 'COMPLETED']);
export const WorkOrderSourceSchema = z.enum(['WECHAT_TENANT', 'INTERNAL_STAFF']);
export const WorkOrderResponsibilitySchema = z.enum(['TENANT_LIABILITY', 'LANDLORD_LIABILITY']);

export const CreateWorkOrderBodySchema = z
  .object({
    roomId: z.string().uuid(),
    description: z.string().trim().min(1).max(2000),
    contractId: z.string().uuid().optional(),
    tenantProfileId: z.string().uuid().optional(),
    reportFileIds: z.array(z.string().uuid()).max(10).optional(),
  })
  .strict();
export type CreateWorkOrderBody = z.infer<typeof CreateWorkOrderBodySchema>;

export const AcceptWorkOrderBodySchema = z
  .object({ expectedVersion: z.number().int().nonnegative(), note: z.string().trim().max(500).optional() })
  .strict();
export type AcceptWorkOrderBody = z.infer<typeof AcceptWorkOrderBodySchema>;

export const ListWorkOrdersQuerySchema = z
  .object({
    status: WorkOrderStatusSchema.optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();
export type ListWorkOrdersQuery = z.infer<typeof ListWorkOrdersQuerySchema>;

export const CompleteWorkOrderBodySchema = z
  .object({
    expectedVersion: z.number().int().nonnegative(),
    completionNote: z.string().trim().max(500).optional(),
    completionFileIds: z.array(z.string().uuid()).max(10).optional(),
  })
  .strict();
export type CompleteWorkOrderBody = z.infer<typeof CompleteWorkOrderBodySchema>;

export const JudgeResponsibilityBodySchema = z
  .object({
    responsibilityType: WorkOrderResponsibilitySchema,
    responsibilityReason: z.string().trim().min(1).max(500),
    repairFeeAmount: z.string().trim().min(1).optional(),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict();
export type JudgeResponsibilityBody = z.infer<typeof JudgeResponsibilityBodySchema>;
