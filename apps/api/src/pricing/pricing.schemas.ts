import { z } from 'zod';

/** RQ-003 §6.1：金额/面积/单价 JSON 一律十进制字符串（禁止 JSON number）。 */
export const PRICING_MONEY_PATTERN = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;
/** RQ-003 §6.1：比率 JSON 一律十进制字符串，最多 4 位小数。 */
export const PRICING_RATE_PATTERN = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,4})?$/;

export const pricingMoneySchema = z
  .string()
  .regex(PRICING_MONEY_PATTERN, '金额/单价必须为最多 2 位小数的十进制字符串（禁止 JSON number）');
export const pricingRateSchema = z
  .string()
  .regex(PRICING_RATE_PATTERN, '比率必须为最多 4 位小数的十进制字符串（禁止 JSON number）');
export const pricingIdSchema = z.string().uuid('资源标识必须为 UUID');

export const pricingScopeTierSchema = z.enum(['PROJECT', 'BUILDING', 'ROOM']);
export const pricingLayoutScopeKeySchema = z.enum(['ALL', 'TWO_BEDROOM', 'THREE_BEDROOM']);
export const pricingLeaseModeSchema = z.enum(['INDIVIDUAL', 'ENTERPRISE']);

/** GET /projects/:projectId/pricing-rules 查询参数（RQ-003 §6.2）。 */
export const pricingRuleListQuerySchema = z
  .object({
    scopeType: pricingScopeTierSchema.optional(),
    scopeId: pricingIdSchema.optional(),
    layoutScopeKey: pricingLayoutScopeKeySchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.scopeId !== undefined && value.scopeType === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['scopeType'],
        message: '按 scopeId 过滤时必须同时提供 scopeType',
      });
    }
  });

export type PricingRuleListQuery = z.infer<typeof pricingRuleListQuerySchema>;

/** GET /rooms/:roomId/pricing 查询参数（RQ-003 §6.2）。 */
export const pricingRoomQuerySchema = z.object({ leaseMode: pricingLeaseModeSchema.optional() });

/** POST /rooms/:roomId/pricing/preview 请求体：单价十进制字符串，禁止 JSON number（RQ-003 §6.1）。 */
export const pricingRoomPreviewBodySchema = z
  .object({ unitPrice: pricingMoneySchema, leaseMode: pricingLeaseModeSchema.optional() })
  .strict();

export type PricingRoomQuery = z.infer<typeof pricingRoomQuerySchema>;
export type PricingRoomPreviewBody = z.infer<typeof pricingRoomPreviewBodySchema>;
