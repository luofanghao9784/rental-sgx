import { z } from 'zod';

// RQ-009 §5.1/§6.2：电价是比率 Decimal(14,4)、金额/阈值 Decimal(14,2)，JSON 一律十进制字符串。
const MONEY_PATTERN = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;
const RATE_PATTERN = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,4})?$/;

const decimalMoneySchema = z.string().regex(MONEY_PATTERN, '金额必须为最多 2 位小数的十进制字符串（禁止 JSON number）');
const decimalRateSchema = z.string().regex(RATE_PATTERN, '电价/比率必须为最多 4 位小数的十进制字符串（禁止 JSON number）');

/**
 * PUT /api/v1/projects/:projectId/meter-tariff-rules 请求体。
 * 省略字段=保持原值（更新场景）/落库 NULL（新建场景）；显式 null=清除该级覆盖。
 */
export const meterTariffUpdateSchema = z
  .object({
    scopeType: z.enum(['PROJECT', 'BUILDING', 'ROOM']),
    scopeId: z.string().uuid('scopeId 必须为 UUID'),
    utilityBasePrice: decimalRateSchema.nullable().optional(),
    markupPerKwh: decimalRateSchema.nullable().optional(),
    lowBalanceThreshold: decimalMoneySchema.nullable().optional(),
    expectedVersion: z.number().int().min(0, 'expectedVersion 必须为非负整数'),
  })
  .strict();

export type MeterTariffUpdateInput = z.infer<typeof meterTariffUpdateSchema>;
/**
 * POST /api/v1/smart-meters/:meterId/recharges 请求体（Spec §6.2）。
 * amount 为正的十进制金额字符串，>0 由领域规则二次校验（INVALID_AMOUNT -> 400）。
 */
export const meterRechargeSchema = z
  .object({
    amount: decimalMoneySchema,
    channel: z.string().trim().min(1, 'channel 不能为空').max(32, 'channel 最长 32 字符'),
    expectedVersion: z.number().int().min(0, 'expectedVersion 必须为非负整数'),
  })
  .strict();

export type MeterRechargeInput = z.infer<typeof meterRechargeSchema>;
/**
 * POST /api/v1/smart-meters/:meterId/power-control 请求体（Spec §6.2）。
 * reason 为人工操作原因说明，仅参与幂等指纹；控电流水 triggerReason 固定 MANUAL。
 */
export const meterPowerControlSchema = z
  .object({
    action: z.enum(['CUT_OFF', 'RESTORE']),
    reason: z.string().trim().min(1, 'reason 不能为空').max(64, 'reason 最长 64 字符'),
    expectedVersion: z.number().int().min(0, 'expectedVersion 必须为非负整数'),
  })
  .strict();

export type MeterPowerControlInput = z.infer<typeof meterPowerControlSchema>;
/**
 * POST /api/v1/smart-meters/:meterId/simulate-reading 请求体（Spec §6.2）。
 * 仅 SIMULATED_STUB 网关可用；读数回退由领域规则抛 METER_READING_REGRESSION -> 400。
 */
export const meterSimulateReadingSchema = z
  .object({
    currReadingKwh: decimalRateSchema,
    expectedVersion: z.number().int().min(0, 'expectedVersion 必须为非负整数'),
  })
  .strict();

export type MeterSimulateReadingInput = z.infer<typeof meterSimulateReadingSchema>;
