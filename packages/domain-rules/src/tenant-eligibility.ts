/**
 * RQ-005 租客准入与资格纯领域规则（支撑 #12、#28）。
 * 未拍板口径（`2/29` 非闰年生日归属、「家庭」界定）显式标「待确认」并预留可替换策略。
 */
import { DEFAULT_BUSINESS_DATE, type ClockPort } from './clock';
import { parseIsoDateStrict } from './leasing-rules';
import {
  hasContactMaskMarker, isContactDisplayPlaceholder, isMaskedPlaceholder, normalizeContactStorageValue,
} from './masked-placeholder';

export const DEFAULT_MAX_TENANT_AGE = 50;
export const LEAP_FEB29_BIRTHDAY_STATUS = '待确认' as const;
export const HOUSEHOLD_DEFINITION_STATUS = '待确认' as const;

export type LeapFeb29Policy = 'PENDING' | 'MARCH_1' | 'FEB_28';
export type MaritalStatus = 'MARRIED' | 'DIVORCED' | 'UNMARRIED';
export type TenantMaterialType =
  | 'ID_CARD_FRONT' | 'ID_CARD_BACK' | 'HOUSEHOLD_COVER' | 'HOUSEHOLD_SELF'
  | 'EMPLOYMENT_CERT' | 'MARRIAGE_CERT' | 'DIVORCE_CERT' | 'UNMARRIED_COMMITMENT';
export type MaterialValidationErrorCode = 'FILE_REQUIRED' | 'CONFLICT' | 'MATERIAL_INCOMPLETE';
export type EligibilityViolationCode =
  | 'BIRTH_DATE_REQUIRED' | 'BIRTH_DATE_INVALID' | 'TENANT_AGE_EXCEEDED'
  | 'PROPERTY_OWNED' | 'WORK_CITY_INVALID' | 'HOUSEHOLD_ALREADY_HAS_ROOM';
export type CohabitantValidationErrorCode =
  | 'MASKED_VALUE_WRITE_FORBIDDEN' | 'COHABITANT_FIELD_REQUIRED' | 'COHABITANT_ID_DUPLICATED';

export interface TenantMaterialInput { materialType: TenantMaterialType; fileId?: string | null; sealVerified?: boolean; }
export interface MaterialValidationResult {
  valid: boolean;
  errorCode: MaterialValidationErrorCode | null;
  errorCodes: MaterialValidationErrorCode[];
  missingMaterials: TenantMaterialType[];
  duplicateFileIds: string[];
}
export interface TenantEligibilityInput {
  birthDate: string | null | undefined;
  referenceDate?: string;
  ownsHighTechZoneProperty: boolean;
  workCity: string;
  householdHasActiveOccupancy: boolean;
  leapFeb29Policy?: LeapFeb29Policy;
}
export interface TenantEligibilityResult {
  eligible: boolean;
  computedAge: number | null;
  violations: EligibilityViolationCode[];
}
export interface CohabitantEligibilityInput { name: string; idCard: string; phone: string; relation: string; }
export interface CohabitantValidationResult {
  valid: boolean;
  errorCode: CohabitantValidationErrorCode | null;
  normalizedIdCards: string[];
}

const BASE_REQUIRED_MATERIALS: readonly TenantMaterialType[] = [
  'ID_CARD_FRONT', 'ID_CARD_BACK', 'HOUSEHOLD_COVER', 'HOUSEHOLD_SELF', 'EMPLOYMENT_CERT',
];
const MARITAL_BRANCH_MATERIAL: Readonly<Record<MaritalStatus, TenantMaterialType>> = {
  MARRIED: 'MARRIAGE_CERT', DIVORCED: 'DIVORCE_CERT', UNMARRIED: 'UNMARRIED_COMMITMENT',
};

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function resolveEligibilityReferenceDate(expectedMoveInDate?: string | null, clock?: ClockPort): string {
  const candidate = typeof expectedMoveInDate === 'string' ? expectedMoveInDate.trim() : '';
  if (candidate) return candidate;
  return clock ? clock.todayIso() : DEFAULT_BUSINESS_DATE;
}

export function computeAgeOnDate(
  birthDateIso: string,
  referenceDateIso: string,
  options?: { leapFeb29Policy?: LeapFeb29Policy },
): number | null {
  const birth = parseIsoDateStrict(birthDateIso.trim());
  const ref = parseIsoDateStrict(referenceDateIso.trim());
  if (!birth || !ref || birth.date.getTime() > ref.date.getTime()) return null;

  let birthdayReached: boolean;
  if (birth.month === 2 && birth.day === 29 && !isLeapYear(ref.year)) {
    birthdayReached = options?.leapFeb29Policy === 'FEB_28'
      ? ref.month > 2 || (ref.month === 2 && ref.day >= 28)
      : ref.month > 2;
  } else {
    birthdayReached = ref.month > birth.month || (ref.month === birth.month && ref.day >= birth.day);
  }
  return ref.year - birth.year - (birthdayReached ? 0 : 1);
}

export function isGuiyangWorkCity(workCity: string): boolean {
  const normalized = normalizeContactStorageValue(workCity);
  return normalized === '贵阳' || normalized === '贵阳市';
}

export function evaluateTenantEligibility(input: TenantEligibilityInput): TenantEligibilityResult {
  const violations: EligibilityViolationCode[] = [];
  const referenceDate = resolveEligibilityReferenceDate(input.referenceDate);
  const rawBirth = typeof input.birthDate === 'string' ? input.birthDate.trim() : '';

  let computedAge: number | null = null;
  if (!rawBirth) {
    violations.push('BIRTH_DATE_REQUIRED');
  } else {
    computedAge = computeAgeOnDate(rawBirth, referenceDate, { leapFeb29Policy: input.leapFeb29Policy });
    if (computedAge === null) violations.push('BIRTH_DATE_INVALID');
    else if (computedAge > DEFAULT_MAX_TENANT_AGE) violations.push('TENANT_AGE_EXCEEDED');
  }

  if (input.ownsHighTechZoneProperty) violations.push('PROPERTY_OWNED');
  if (!isGuiyangWorkCity(input.workCity)) violations.push('WORK_CITY_INVALID');
  if (input.householdHasActiveOccupancy) violations.push('HOUSEHOLD_ALREADY_HAS_ROOM');

  return { eligible: violations.length === 0, computedAge, violations };
}

export function validateTenantMaterials(
  maritalStatus: MaritalStatus,
  materials: readonly TenantMaterialInput[],
): MaterialValidationResult {
  const seenFileIds = new Set<string>();
  const duplicateFileIds: string[] = [];
  const byType = new Map<TenantMaterialType, TenantMaterialInput>();
  let hasEmptyFile = false;

  for (const item of materials) {
    const fileId = typeof item.fileId === 'string' ? item.fileId.trim() : '';
    if (!fileId) hasEmptyFile = true;
    else {
      if (seenFileIds.has(fileId) && !duplicateFileIds.includes(fileId)) duplicateFileIds.push(fileId);
      seenFileIds.add(fileId);
    }
    byType.set(item.materialType, { ...item, fileId });
  }

  const required: TenantMaterialType[] = [...BASE_REQUIRED_MATERIALS, MARITAL_BRANCH_MATERIAL[maritalStatus]];
  const missingMaterials: TenantMaterialType[] = [];

  for (const requiredType of required) {
    const found = byType.get(requiredType);
    if (!found) { missingMaterials.push(requiredType); continue; }
    if (!found.fileId) { hasEmptyFile = true; continue; }
    if (requiredType === 'EMPLOYMENT_CERT' && found.sealVerified !== true) missingMaterials.push(requiredType);
  }

  const errorCodes: MaterialValidationErrorCode[] = [];
  if (hasEmptyFile) errorCodes.push('FILE_REQUIRED');
  if (duplicateFileIds.length > 0) errorCodes.push('CONFLICT');
  if (missingMaterials.length > 0) errorCodes.push('MATERIAL_INCOMPLETE');

  return { valid: errorCodes.length === 0, errorCode: errorCodes[0] ?? null, errorCodes, missingMaterials, duplicateFileIds };
}

export function normalizeIdCardKey(rawIdCard: string): string {
  return normalizeContactStorageValue(rawIdCard).toUpperCase();
}

export function normalizeHouseholdKey(rawHouseholdCoverId: string): string {
  return normalizeContactStorageValue(rawHouseholdCoverId);
}

function isMaskedWriteValue(value: string): boolean {
  return isMaskedPlaceholder(value) || isContactDisplayPlaceholder(value) || hasContactMaskMarker(value);
}

export function validateCohabitants(
  tenantIdCard: string,
  cohabitants: readonly CohabitantEligibilityInput[],
): CohabitantValidationResult {
  const seen = new Set<string>([normalizeIdCardKey(tenantIdCard)]);
  const normalizedIdCards: string[] = [];
  let errorCode: CohabitantValidationErrorCode | null = null;

  for (const item of cohabitants) {
    if (isMaskedWriteValue(item.name) || isMaskedWriteValue(item.idCard) || isMaskedWriteValue(item.phone)) {
      errorCode ??= 'MASKED_VALUE_WRITE_FORBIDDEN';
    }
    const name = normalizeContactStorageValue(item.name);
    const phone = normalizeContactStorageValue(item.phone);
    const relation = normalizeContactStorageValue(item.relation);
    const normalizedId = normalizeIdCardKey(item.idCard);

    if (!name || !phone || !relation || !normalizedId) {
      errorCode ??= 'COHABITANT_FIELD_REQUIRED';
      continue;
    }
    normalizedIdCards.push(normalizedId);
    if (seen.has(normalizedId)) errorCode ??= 'COHABITANT_ID_DUPLICATED';
    else seen.add(normalizedId);
  }

  return { valid: errorCode === null, errorCode, normalizedIdCards };
}
