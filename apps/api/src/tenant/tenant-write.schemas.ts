/**
 * RQ-005 §6.1 租客登记写接口契约（#182 4/7）。
 * Spec 未逐字段给出 JSON 名，字段名按 schema 与 web 租客草稿具体化，已在 PR 风险注明。
 * birthDate 不做格式 refine：空/非法出生日必须由准入规则映射 BIRTH_DATE_REQUIRED / BIRTH_DATE_INVALID。
 */
import { z } from 'zod';
import type { MaritalStatus, TenantMaterialType } from '@sgx/domain-rules/tenant-eligibility';

function isNaturalDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]); const month = Number(match[2]); const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export const TENANT_MATERIAL_TYPES = [
  'ID_CARD_FRONT', 'ID_CARD_BACK', 'HOUSEHOLD_COVER', 'HOUSEHOLD_SELF',
  'EMPLOYMENT_CERT', 'MARRIAGE_CERT', 'DIVORCE_CERT', 'UNMARRIED_COMMITMENT',
] as const satisfies readonly TenantMaterialType[];

const MARITAL_STATUSES = ['MARRIED', 'DIVORCED', 'UNMARRIED'] as const satisfies readonly MaritalStatus[];

const emergencyContactSchema = z
  .object({ name: z.string().trim().min(1).max(64), phone: z.string().trim().min(1).max(32), relation: z.string().trim().min(1).max(32) })
  .strict();

const tenantMaterialSchema = z
  .object({
    materialType: z.enum(TENANT_MATERIAL_TYPES),
    fileId: z.string().trim().max(64).optional().nullable(),
    sealVerified: z.boolean().optional(),
  })
  .strict();

const cohabitantSchema = z
  .object({ name: z.string().trim().min(1).max(64), idCard: z.string().trim().min(1).max(64), phone: z.string().trim().min(1).max(32), relation: z.string().trim().min(1).max(32) })
  .strict();

export const tenantCreateSchema = z
  .object({
    archiveLabel: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1).max(64),
    idCard: z.string().trim().min(1).max(64),
    phone: z.string().trim().min(1).max(32),
    gender: z.string().trim().min(1).max(16),
    birthDate: z.string().trim().max(32).default(''),
    maritalStatus: z.enum(MARITAL_STATUSES),
    education: z.string().trim().max(64).optional(),
    householdAddress: z.string().trim().max(200).optional(),
    employer: z.string().trim().max(200).optional(),
    workCity: z.string().trim().min(1).max(64),
    ownsHighTechZoneProperty: z.boolean(),
    contactAddress: z.string().trim().max(200).optional(),
    emergencyContact: emergencyContactSchema,
    expectedMoveInDate: z.string().trim().refine(isNaturalDate, '日期必须为合法的 YYYY-MM-DD 自然日').optional(),
    householdKey: z.string().trim().min(1).max(64),
    materials: z.array(tenantMaterialSchema).default([]),
    cohabitants: z.array(cohabitantSchema).max(16).default([]),
  })
  .strict();

export type TenantCreateInput = z.infer<typeof tenantCreateSchema>;

export const cohabitantCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    idCard: z.string().trim().min(1).max(64),
    phone: z.string().trim().min(1).max(32),
    relation: z.string().trim().min(1).max(32),
    expectedTenantVersion: z.number().int().min(0),
  })
  .strict();

export const cohabitantRemoveQuerySchema = z
  .object({ expectedTenantVersion: z.coerce.number().int().min(0) })
  .strict();

export type CohabitantCreateInput = z.infer<typeof cohabitantCreateSchema>;

/** RQ-005 §6.1 PATCH：仅 PENDING_INITIAL 可改核心资料/材料清单/家庭标识/证件号，字段全部可选 + expectedVersion。 */
export const tenantPatchSchema = tenantCreateSchema
  .omit({ cohabitants: true })
  .partial()
  .extend({ expectedVersion: z.number().int().min(0) })
  .strict();

export type TenantPatchInput = z.infer<typeof tenantPatchSchema>;

