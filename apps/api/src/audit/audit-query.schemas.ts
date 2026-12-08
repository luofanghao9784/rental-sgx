import { z } from 'zod';
import { compareMoney, toMoneyStr } from '@sgx/domain-rules/money';
import { DomainHttpException } from '../common/http-envelope';
import { AUDIT_RESOURCE_TYPES, type AuditResourceType } from './audit-log.writer';

const actionCodeSchema = z.string().regex(/^[a-z][a-z0-9_]*(:[a-z][a-z0-9_]*){1,2}$/, 'actionCode 不合法');
const isoDateTimeSchema = z.string().datetime({ offset: true, message: '必须为带时区的 ISO-8601 日期时间' });
const moneyFilterSchema = z
  .string()
  .regex(/^-?(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/, '金额筛选必须为十进制字符串且最多两位小数')
  .transform((value) => toMoneyStr(value));
const uuidSchema = z.string().uuid();
const requiredTextSchema = z.string().trim().min(1);
const resourceTypeSchema = z.custom<AuditResourceType>(
  (value) => typeof value === 'string' && (AUDIT_RESOURCE_TYPES as readonly string[]).includes(value),
  'resourceType 不合法',
);

const auditFilterShape = {
  projectId: uuidSchema.optional(),
  roomId: uuidSchema.optional(),
  actorType: z.enum(['INTERNAL_STAFF', 'EXTERNAL_SUBJECT', 'SYSTEM']).optional(),
  actorId: requiredTextSchema.optional(),
  actionCode: actionCodeSchema.optional(),
  resourceType: resourceTypeSchema.optional(),
  resourceId: requiredTextSchema.optional(),
  from: isoDateTimeSchema.transform((value) => new Date(value)).optional(),
  to: isoDateTimeSchema.transform((value) => new Date(value)).optional(),
  minDeltaAmount: moneyFilterSchema.optional(),
  maxDeltaAmount: moneyFilterSchema.optional(),
  outcome: z.enum(['SUCCESS', 'FAILURE']).optional(),
} satisfies z.ZodRawShape;

export type AuditLogFilters = z.infer<z.ZodObject<typeof auditFilterShape>>;

/** from 不晚于 to、minDeltaAmount 不大于 maxDeltaAmount：列表与导出共用同一套区间校验。 */
function checkAuditRanges(value: AuditLogFilters, ctx: z.RefinementCtx): void {
  if (value.from !== undefined && value.to !== undefined && value.from.getTime() > value.to.getTime()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: 'to 不得早于 from' });
  }
  if (
    value.minDeltaAmount !== undefined &&
    value.maxDeltaAmount !== undefined &&
    compareMoney(value.minDeltaAmount, value.maxDeltaAmount) > 0
  ) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['maxDeltaAmount'], message: 'maxDeltaAmount 不得小于 minDeltaAmount' });
  }
}

const auditListQuerySchema = z
  .object({
    ...auditFilterShape,
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
  })
  .superRefine((value, ctx) => checkAuditRanges(value, ctx));

const auditExportBodySchema = z
  .object({ ...auditFilterShape, reason: z.string().trim().min(1, 'reason 不能为空').max(500, 'reason 过长') })
  .superRefine((value, ctx) => checkAuditRanges(value, ctx));

export type AuditLogListQuery = z.infer<typeof auditListQuerySchema>;

export interface ParsedAuditExportBody {
  filters: AuditLogFilters;
  reason: string;
}

/** 审计查询参数统一以 400 AUDIT_PAYLOAD_INVALID 拒绝，不向调用方泄露内部校验细节。 */
function invalidQuery(error: z.ZodError): never {
  throw new DomainHttpException(
    400,
    'AUDIT_PAYLOAD_INVALID',
    '审计查询参数不合法',
    error.issues.map((issue) => ({ field: issue.path.join('.') || '(root)', message: issue.message })),
  );
}

function invalidPayload(error: z.ZodError): never {
  throw new DomainHttpException(
    400,
    'AUDIT_PAYLOAD_INVALID',
    '审计请求参数不合法',
    error.issues.map((issue) => ({ field: issue.path.join('.') || '(root)', message: issue.message })),
  );
}

export function parseAuditListQuery(input: unknown): AuditLogListQuery {
  const result = auditListQuerySchema.safeParse(input ?? {});
  if (!result.success) invalidQuery(result.error);
  return result.data;
}

const auditDetailParamsSchema = z.object({ auditId: uuidSchema });

/** 单条审计详情路径参数校验；非法 UUID 同样以 400 AUDIT_PAYLOAD_INVALID 拒绝。 */
export function parseAuditDetailParams(input: unknown): string {
  const result = auditDetailParamsSchema.safeParse(input ?? {});
  if (!result.success) invalidQuery(result.error);
  return result.data.auditId;
}

/** 导出请求体：筛选条件与列表一致，另带必填 export reason；导出本身会写 audit:export 审计。 */
export function parseAuditExportBody(input: unknown): ParsedAuditExportBody {
  const result = auditExportBodySchema.safeParse(input ?? {});
  if (!result.success) invalidPayload(result.error);
  const { reason, ...filters } = result.data;
  return { filters, reason };
}

/** seqNo 入参：bigint / 安全整数 / 十进制字符串，统一归一化为 bigint（AC-5 完整性校验范围）。 */
const seqNoSchema = z
  .union([z.bigint(), z.number().int().safe(), z.string().regex(/^(?:0|[1-9]\d*)$/, 'seqNo 必须为非负十进制整数')])
  .transform((value) => (typeof value === 'bigint' ? value : BigInt(value)))
  .refine((value) => value >= 0n, 'seqNo 必须为非负整数');

const auditVerifyBodySchema = z
  .object({
    chainScopeKey: z.string().trim().min(1, 'chainScopeKey 不能为空').max(200, 'chainScopeKey 过长').optional(),
    fromSeqNo: seqNoSchema.optional(),
    toSeqNo: seqNoSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.fromSeqNo !== undefined && value.toSeqNo !== undefined && value.fromSeqNo > value.toSeqNo) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['toSeqNo'], message: 'toSeqNo 不得小于 fromSeqNo' });
    }
  });

export interface ParsedAuditVerifyBody {
  chainScopeKey?: string;
  fromSeqNo?: bigint;
  toSeqNo?: bigint;
}

/** 完整性校验请求体：缺省按全量范围校验；调用方只能声明范围，不能指定状态或 hash。 */
export function parseAuditVerifyBody(input: unknown): ParsedAuditVerifyBody {
  const result = auditVerifyBodySchema.safeParse(input ?? {});
  if (!result.success) invalidPayload(result.error);
  return result.data;
}
