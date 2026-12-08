import { compareMoney } from '@sgx/domain-rules/money';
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

/** PUT /rooms/:roomId/pricing 请求体（RQ-003 §5.2）：单价字符串 + expectedVersion CAS + 变更原因。 */
export const pricingRoomUpdateBodySchema = z
  .object({
    unitPrice: pricingMoneySchema,
    expectedVersion: z.number().int().min(0, 'expectedVersion 必须为非负整数').nullable(),
    reason: z.string().trim().min(1, '变更原因不能为空').max(500, '变更原因不能超过 500 字'),
  })
  .strict();

export type PricingRoomUpdateBody = z.infer<typeof pricingRoomUpdateBodySchema>;

export type PricingRoomQuery = z.infer<typeof pricingRoomQuerySchema>;
export type PricingRoomPreviewBody = z.infer<typeof pricingRoomPreviewBodySchema>;

/**
 * PUT /projects/:projectId/pricing-rules 请求体（RQ-003 §4.2）：
 * 缺省键 = 保留既有值；显式 null = 清空本层覆写恢复继承；字符串 = 设置本层覆写。
 */
export const pricingRuleUpdateBodySchema = z
  .object({
    scopeType: pricingScopeTierSchema,
    scopeId: pricingIdSchema,
    layoutScopeKey: pricingLayoutScopeKeySchema.optional(),
    unitPriceMin: pricingMoneySchema.nullable().optional(),
    unitPriceMax: pricingMoneySchema.nullable().optional(),
    publicUnitPrice: pricingMoneySchema.nullable().optional(),
    assessedRent: pricingMoneySchema.nullable().optional(),
    refinedRentCapRatio: pricingRateSchema.nullable().optional(),
    expectedVersion: z.number().int().min(0, 'expectedVersion 必须为非负整数').nullable(),
    reason: z.string().trim().min(1, '变更原因不能为空').max(500, '变更原因不能超过 500 字'),
  })
  .strict()
  .superRefine((value, ctx) => {
    const moneyFields = ['unitPriceMin', 'unitPriceMax', 'publicUnitPrice', 'assessedRent'] as const;
    for (const field of moneyFields) {
      const raw = value[field];
      if (typeof raw === 'string' && compareMoney(raw, '0.00') <= 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: '定价规则金额必须为正数' });
      }
    }
    const ratio = value.refinedRentCapRatio;
    if (typeof ratio === 'string' && (compareMoney(ratio, '0.00') <= 0 || compareMoney(ratio, '1.0000') > 0)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['refinedRentCapRatio'], message: '精装上限比率必须大于 0 且不超过 1' });
    }
  });

export type PricingRuleUpdateBody = z.infer<typeof pricingRuleUpdateBodySchema>;
