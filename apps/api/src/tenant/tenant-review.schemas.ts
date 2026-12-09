import { z } from 'zod';
import { REVIEW_OPINION_MAX_LENGTH, type ReviewConclusion } from './tenant-review.rules';

const reviewConclusionSchema = z.enum(['PASS', 'REJECT']);
const reviewOpinionSchema = z.string().trim().max(REVIEW_OPINION_MAX_LENGTH).optional();

function requireOpinionForReject(value: { conclusion: ReviewConclusion; opinion?: string }, context: z.RefinementCtx): void {
  if (value.conclusion === 'REJECT' && (value.opinion ?? '').length === 0) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['opinion'], message: '驳回必须填写审核意见' });
  }
}

/** POST /api/v1/tenants/:tenantId/reviews/initial（§6.1）：驳回必须带意见，未知字段直接拒绝。 */
export const tenantInitialReviewSchema = z
  .object({
    conclusion: reviewConclusionSchema,
    opinion: reviewOpinionSchema,
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine(requireOpinionForReject);

/** POST /api/v1/tenants/:tenantId/reviews/final（§6.1）：终审额外携带 externalRefNo（住建审核流水号，可选）。 */
export const tenantFinalReviewSchema = z
  .object({
    conclusion: reviewConclusionSchema,
    opinion: reviewOpinionSchema,
    externalRefNo: z.string().trim().max(64).optional(),
    expectedVersion: z.number().int().nonnegative(),
  })
  .strict()
  .superRefine(requireOpinionForReject);

export type TenantInitialReviewInput = z.infer<typeof tenantInitialReviewSchema>;
export type TenantFinalReviewInput = z.infer<typeof tenantFinalReviewSchema>;
