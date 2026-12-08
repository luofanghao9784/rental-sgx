import { describe, expect, it } from 'vitest';
import { createFixedClock } from '../src/clock';
import {
  DEFAULT_MAX_TENANT_AGE, HOUSEHOLD_DEFINITION_STATUS, LEAP_FEB29_BIRTHDAY_STATUS,
  computeAgeOnDate, evaluateTenantEligibility, normalizeHouseholdKey, normalizeIdCardKey,
  resolveEligibilityReferenceDate, validateCohabitants, validateTenantMaterials, type TenantMaterialInput,
} from '../src/tenant-eligibility';

const BASE_MATERIALS: TenantMaterialInput[] = [
  { materialType: 'ID_CARD_FRONT', fileId: 'file-测试-勿用-id-front' },
  { materialType: 'ID_CARD_BACK', fileId: 'file-测试-勿用-id-back' },
  { materialType: 'HOUSEHOLD_COVER', fileId: 'file-测试-勿用-hh-cover' },
  { materialType: 'HOUSEHOLD_SELF', fileId: 'file-测试-勿用-hh-self' },
  { materialType: 'EMPLOYMENT_CERT', fileId: 'file-测试-勿用-emp', sealVerified: true },
];

describe('RQ-005 租客准入与资格纯领域规则', () => {
  it('入住日满 50 岁通过、51 岁拒绝', () => {
    expect(DEFAULT_MAX_TENANT_AGE).toBe(50);
    expect(evaluateTenantEligibility({
      birthDate: '1991-12-08', referenceDate: '2026-12-08',
      ownsHighTechZoneProperty: false, workCity: '贵阳', householdHasActiveOccupancy: false,
    })).toStrictEqual({ eligible: true, computedAge: 35, violations: [] });

    expect(evaluateTenantEligibility({
      birthDate: '1976-12-08', referenceDate: '2026-12-08',
      ownsHighTechZoneProperty: false, workCity: '贵阳市', householdHasActiveOccupancy: false,
    })).toStrictEqual({ eligible: true, computedAge: 50, violations: [] });

    expect(evaluateTenantEligibility({
      birthDate: '1975-12-08', referenceDate: '2026-12-08',
      ownsHighTechZoneProperty: false, workCity: '贵阳', householdHasActiveOccupancy: false,
    })).toStrictEqual({ eligible: false, computedAge: 51, violations: ['TENANT_AGE_EXCEEDED'] });
  });

  it('生日当天边界', () => {
    expect(computeAgeOnDate('1975-12-09', '2026-12-08')).toBe(50);
    expect(computeAgeOnDate('1975-12-08', '2026-12-08')).toBe(51);
    expect(evaluateTenantEligibility({
      birthDate: '1975-12-09', referenceDate: '2026-12-08',
      ownsHighTechZoneProperty: false, workCity: '贵阳', householdHasActiveOccupancy: false,
    })).toStrictEqual({ eligible: true, computedAge: 50, violations: [] });

    const clockBefore = createFixedClock('2026-12-07T15:59:59Z');
    const clockAfter = createFixedClock('2026-12-07T16:00:00Z');
    expect(resolveEligibilityReferenceDate(null, clockBefore)).toBe('2026-12-07');
    expect(resolveEligibilityReferenceDate(null, clockAfter)).toBe('2026-12-08');
    expect(evaluateTenantEligibility({
      birthDate: '1975-12-08', referenceDate: resolveEligibilityReferenceDate(null, clockBefore),
      ownsHighTechZoneProperty: false, workCity: '贵阳', householdHasActiveOccupancy: false,
    })).toStrictEqual({ eligible: true, computedAge: 50, violations: [] });
  });

  it('空生日、非法或未来日期与其余三条申请条件拦截', () => {
    expect(evaluateTenantEligibility({
      birthDate: null, referenceDate: '2026-12-08',
      ownsHighTechZoneProperty: false, workCity: '贵阳', householdHasActiveOccupancy: false,
    })).toStrictEqual({ eligible: false, computedAge: null, violations: ['BIRTH_DATE_REQUIRED'] });

    expect(evaluateTenantEligibility({
      birthDate: '2026-12-09', referenceDate: '2026-12-08',
      ownsHighTechZoneProperty: true, workCity: '遵义', householdHasActiveOccupancy: true,
    })).toStrictEqual({
      eligible: false,
      computedAge: null,
      violations: ['BIRTH_DATE_INVALID', 'PROPERTY_OWNED', 'WORK_CITY_INVALID', 'HOUSEHOLD_ALREADY_HAS_ROOM'],
    });

    expect(evaluateTenantEligibility({
      birthDate: '2026-02-29', referenceDate: '2026-12-08',
      ownsHighTechZoneProperty: false, workCity: '贵阳', householdHasActiveOccupancy: false,
    })).toStrictEqual({ eligible: false, computedAge: null, violations: ['BIRTH_DATE_INVALID'] });

    expect(LEAP_FEB29_BIRTHDAY_STATUS).toBe('待确认');
    expect(HOUSEHOLD_DEFINITION_STATUS).toBe('待确认');
    expect(computeAgeOnDate('1980-02-29', '2026-02-28', { leapFeb29Policy: 'FEB_28' })).toBe(46);
  });

  it('材料清单分支齐全与缺失/空文件/复用拦截', () => {
    expect(validateTenantMaterials('UNMARRIED', [
      ...BASE_MATERIALS, { materialType: 'UNMARRIED_COMMITMENT', fileId: 'file-测试-勿用-unmarried' },
    ])).toStrictEqual({
      valid: true, errorCode: null, errorCodes: [], missingMaterials: [], duplicateFileIds: [],
    });
    expect(validateTenantMaterials('MARRIED', [
      ...BASE_MATERIALS, { materialType: 'MARRIAGE_CERT', fileId: 'file-测试-勿用-married' },
    ]).valid).toBe(true);
    expect(validateTenantMaterials('DIVORCED', [
      ...BASE_MATERIALS, { materialType: 'DIVORCE_CERT', fileId: 'file-测试-勿用-divorced' },
    ]).valid).toBe(true);

    expect(validateTenantMaterials('UNMARRIED', BASE_MATERIALS)).toStrictEqual({
      valid: false, errorCode: 'MATERIAL_INCOMPLETE', errorCodes: ['MATERIAL_INCOMPLETE'],
      missingMaterials: ['UNMARRIED_COMMITMENT'], duplicateFileIds: [],
    });
    expect(validateTenantMaterials('UNMARRIED', [
      ...BASE_MATERIALS.slice(0, 4),
      { materialType: 'EMPLOYMENT_CERT', fileId: 'file-测试-勿用-emp', sealVerified: false },
      { materialType: 'UNMARRIED_COMMITMENT', fileId: 'file-测试-勿用-unmarried' },
    ])).toStrictEqual({
      valid: false, errorCode: 'MATERIAL_INCOMPLETE', errorCodes: ['MATERIAL_INCOMPLETE'],
      missingMaterials: ['EMPLOYMENT_CERT'], duplicateFileIds: [],
    });
    expect(validateTenantMaterials('UNMARRIED', [
      { materialType: 'ID_CARD_FRONT', fileId: '   ' }, ...BASE_MATERIALS.slice(1),
      { materialType: 'UNMARRIED_COMMITMENT', fileId: 'file-测试-勿用-unmarried' },
    ]).errorCode).toBe('FILE_REQUIRED');
    expect(validateTenantMaterials('UNMARRIED', [
      { materialType: 'ID_CARD_FRONT', fileId: 'file-测试-勿用-dup' },
      { materialType: 'ID_CARD_BACK', fileId: 'file-测试-勿用-dup' },
      ...BASE_MATERIALS.slice(2),
      { materialType: 'UNMARRIED_COMMITMENT', fileId: 'file-测试-勿用-unmarried' },
    ])).toStrictEqual({
      valid: false, errorCode: 'CONFLICT', errorCodes: ['CONFLICT'],
      missingMaterials: [], duplicateFileIds: ['file-测试-勿用-dup'],
    });
  });

  it('同住人独立记录校验与身份证去重键规范化', () => {
    expect(normalizeIdCardKey(' 测试-勿用-52010019900101000x\u200b ')).toBe('测试-勿用-52010019900101000X');
    expect(normalizeHouseholdKey(' 户主页\u200b测试-勿用-001 ')).toBe('户主页测试-勿用-001');
    expect(validateCohabitants('测试-勿用-520100199001010001', [])).toStrictEqual({
      valid: true, errorCode: null, normalizedIdCards: [],
    });
    expect(validateCohabitants('测试-勿用-52010019900101000x', [{
      name: '测试-勿用·同住人甲', idCard: '测试-勿用-52010019900101000X',
      phone: '测试-勿用-13800000001', relation: '配偶',
    }])).toStrictEqual({
      valid: false, errorCode: 'COHABITANT_ID_DUPLICATED', normalizedIdCards: ['测试-勿用-52010019900101000X'],
    });
    expect(validateCohabitants('测试-勿用-520100199001010001', [
      { name: '测试-勿用·同住人甲', idCard: '测试-勿用-520100199001010002', phone: '测试-勿用-13800000001', relation: '配偶' },
      { name: '测试-勿用·同住人乙', idCard: '测试-勿用-520100199001010002', phone: '测试-勿用-13800000002', relation: '子女' },
    ]).errorCode).toBe('COHABITANT_ID_DUPLICATED');
    expect(validateCohabitants('测试-勿用-520100199001010001', [{
      name: '张*', idCard: '测试-勿用-520100199001010003', phone: '测试-勿用-13800000003', relation: '配偶',
    }]).errorCode).toBe('MASKED_VALUE_WRITE_FORBIDDEN');
  });
});
