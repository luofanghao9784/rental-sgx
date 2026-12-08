import { z } from 'zod';

export const TENANT_STAGES = ['PENDING_INITIAL', 'PENDING_FINAL', 'APPROVED', 'REJECTED'] as const;

export const tenantListQuerySchema = z.object({
  stage: z.enum(TENANT_STAGES).optional(),
  keyword: z.string().trim().max(64).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export type TenantListQuery = z.infer<typeof tenantListQuerySchema>;
