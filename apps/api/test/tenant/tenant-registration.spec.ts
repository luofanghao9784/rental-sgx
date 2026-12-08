import { describe, expect, it } from 'vitest';
import { PII_KEY_MANAGEMENT_STATUS, type PiiCryptoPort } from '@sgx/domain-rules/masking-guard';
import { DomainHttpException } from '../../src/common/http-envelope';
import {
  TENANT_MATERIAL_BIZ_TYPE, deriveCohabitantPiiCrypto, deriveHouseholdKey, deriveTenantPiiCrypto, validateRegistrationInput,
} from '../../src/tenant/tenant-registration';
import { tenantCreateSchema, type TenantCreateInput } from '../../src/tenant/tenant-write.schemas';

/** 仅用于断言加密端口调用参数的桩实现，不参与任何真实加密。 */
const fakePiiCrypto: PiiCryptoPort = {
  keyManagementStatus: PII_KEY_MANAGEMENT_STATUS,
  encrypt: (plaintext: string) => '测试-勿用-cipher-' + plaintext,
  decrypt: (ciphertext: string) => ciphertext,
  hmacBlindIndex: (normalized: string) => '测试-勿用-blind-' + normalized,
};

const MATERIAL_TYPES = [
  'ID_CARD_FRONT', 'ID_CARD_BACK', 'HOUSEHOLD_COVER', 'HOUSEHOLD_SELF', 'EMPLOYMENT_CERT', 'UNMARRIED_COMMITMENT',
] as const;

function fullMaterials() {
  return MATERIAL_TYPES.map((materialType) => ({ materialType, fileId: '测试-勿用-file-' + materialType, sealVerified: true }));
}

function validCreateInput(overrides: Partial<TenantCreateInput> = {}): TenantCreateInput {
  return tenantCreateSchema.parse({
    archiveLabel: '测试-勿用-档案A', name: '测试-勿用-张三', idCard: '110101199001011234', phone: '13800138000',
    gender: '男', birthDate: '1990-01-01', maritalStatus: 'UNMARRIED', workCity: '贵阳', ownsHighTechZoneProperty: false,
    householdKey: '110101196001011234', materials: fullMaterials(), cohabitants: [],
    emergencyContact: { name: '测试-勿用-李四', phone: '13900139000', relation: '配偶' },
    ...overrides,
  });
}

async function expectDomainError(run: () => Promise<unknown> | unknown, status: number, code: string): Promise<void> {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    const domainError = error as DomainHttpException;
    expect(domainError.getStatus()).toBe(status);
    expect(domainError.errorCode).toBe(code);
    return;
  }
  throw new Error('预期抛出 DomainHttpException，但调用成功返回');
}

describe('RQ-005 租客登记纯规则与写契约（#182 4/7）', () => {
  it('材料类型固定映射到 P-02 文件业务类型', () => {
    expect(TENANT_MATERIAL_BIZ_TYPE).toEqual({
      ID_CARD_FRONT: 'TENANT_ID_ORIGINAL', ID_CARD_BACK: 'TENANT_ID_ORIGINAL',
      HOUSEHOLD_COVER: 'TENANT_QUALIFICATION_DOC', HOUSEHOLD_SELF: 'TENANT_QUALIFICATION_DOC',
      EMPLOYMENT_CERT: 'TENANT_QUALIFICATION_DOC', MARRIAGE_CERT: 'TENANT_QUALIFICATION_DOC',
      DIVORCE_CERT: 'TENANT_QUALIFICATION_DOC', UNMARRIED_COMMITMENT: 'TENANT_QUALIFICATION_DOC',
    });
  });

  it('合法输入按业务时钟解析参考日，年龄按参考日逐日判断且满 51 拒绝', async () => {
    expect(validateRegistrationInput(validCreateInput())).toEqual({ referenceDate: '2026-12-08', computedAge: 36 });
    expect(validateRegistrationInput(validCreateInput({ expectedMoveInDate: '2026-11-30' })).referenceDate).toBe('2026-11-30');
    expect(validateRegistrationInput(validCreateInput({ birthDate: '1976-12-08', expectedMoveInDate: '2026-12-08' })).computedAge).toBe(50);
    expect(validateRegistrationInput(validCreateInput({ birthDate: '1975-12-09', expectedMoveInDate: '2026-12-08' })).computedAge).toBe(50);
    await expectDomainError(() => validateRegistrationInput(validCreateInput({ birthDate: '1975-12-08' })), 422, 'TENANT_AGE_EXCEEDED');
  });

  it('产权房、非贵阳工作城市、出生日期缺失/非法与家庭已有住房分别映射 422/400/409', async () => {
    await expectDomainError(() => validateRegistrationInput(validCreateInput({ ownsHighTechZoneProperty: true })), 422, 'PROPERTY_OWNED');
    await expectDomainError(() => validateRegistrationInput(validCreateInput({ workCity: '遵义' })), 422, 'WORK_CITY_INVALID');
    await expectDomainError(() => validateRegistrationInput(validCreateInput({ birthDate: '' })), 400, 'BIRTH_DATE_REQUIRED');
    await expectDomainError(() => validateRegistrationInput(validCreateInput({ birthDate: '1990-02-30' })), 400, 'BIRTH_DATE_INVALID');
    await expectDomainError(() => validateRegistrationInput(validCreateInput(), { householdHasActiveOccupancy: true }), 409, 'HOUSEHOLD_ALREADY_HAS_ROOM');
  });

  it('材料缺失给出逐项明细，空文件与重复文件分别 400/409', async () => {
    try {
      validateRegistrationInput(validCreateInput({ materials: [] }));
      throw new Error('预期 MATERIAL_INCOMPLETE');
    } catch (error) {
      expect(error).toBeInstanceOf(DomainHttpException);
      const domainError = error as DomainHttpException;
      expect(domainError.errorCode).toBe('MATERIAL_INCOMPLETE');
      expect(domainError.details).toEqual(MATERIAL_TYPES.map((materialType) => ({ materialType })));
    }
    const emptyFile = fullMaterials().map((item) => (item.materialType === 'ID_CARD_BACK' ? { ...item, fileId: '' } : item));
    await expectDomainError(() => validateRegistrationInput(validCreateInput({ materials: emptyFile })), 400, 'FILE_REQUIRED');
    const duplicated = fullMaterials().map((item) => ({ ...item, fileId: '测试-勿用-同文件' }));
    await expectDomainError(() => validateRegistrationInput(validCreateInput({ materials: duplicated })), 409, 'CONFLICT');
  });

  it('脱敏占位写回、同住人重复证件号与同住人脱敏值分别返回 400/409', async () => {
    await expectDomainError(() => validateRegistrationInput(validCreateInput({ name: '测*******' })), 400, 'MASKED_VALUE_WRITE_FORBIDDEN');
    await expectDomainError(() => validateRegistrationInput(validCreateInput({ householdKey: '1101********1234' })), 400, 'MASKED_VALUE_WRITE_FORBIDDEN');
    const sameIdCard = [{ name: '测试-勿用-王五', idCard: '110101199001011234', phone: '13700137000', relation: '子女' }];
    await expectDomainError(() => validateRegistrationInput(validCreateInput({ cohabitants: sameIdCard })), 409, 'COHABITANT_ID_DUPLICATED');
    const maskedPhone = [{ name: '测试-勿用-王五', idCard: '110101200001011234', phone: '138****0000', relation: '子女' }];
    await expectDomainError(() => validateRegistrationInput(validCreateInput({ cohabitants: maskedPhone })), 400, 'MASKED_VALUE_WRITE_FORBIDDEN');
  });

  it('写契约默认材料与出生日为空、由领域规则报错，并拒绝未定义字段', () => {
    const parsed = tenantCreateSchema.parse({
      archiveLabel: '测试-勿用-档案B', name: '测试-勿用-张三', idCard: '110101199001011234', phone: '13800138000',
      gender: '女', maritalStatus: 'UNMARRIED', workCity: '贵阳市', ownsHighTechZoneProperty: false,
      householdKey: '110101196001011234',
      emergencyContact: { name: '测试-勿用-李四', phone: '13900139000', relation: '配偶' },
    });
    expect(parsed.materials).toEqual([]);
    expect(parsed.birthDate).toBe('');
    expect(parsed.cohabitants).toEqual([]);
    expect(tenantCreateSchema.safeParse({ ...validCreateInput(), vacantDays: 3 }).success).toBe(false);
    expect(tenantCreateSchema.safeParse({ ...validCreateInput(), birthDate: null }).success).toBe(false);
    expect(tenantCreateSchema.safeParse({ ...validCreateInput(), maritalStatus: 'WIDOWED' }).success).toBe(false);
    expect(tenantCreateSchema.safeParse({ ...validCreateInput(), expectedMoveInDate: '2026-02-30' }).success).toBe(false);
  });

  it('户主页键与承租人 PII 经端口派生，脱敏值被拒绝写入', async () => {
    expect(await deriveHouseholdKey(fakePiiCrypto, ' 110101196001011234 ')).toEqual({
      householdKeyCipher: '测试-勿用-cipher-110101196001011234',
      householdBlindIndex: '测试-勿用-blind-110101196001011234',
    });
    expect(await deriveTenantPiiCrypto(fakePiiCrypto, validCreateInput())).toEqual({
      nameCipher: '测试-勿用-cipher-测试-勿用-张三', nameBlindIndex: '测试-勿用-blind-测试-勿用-张三',
      idCardCipher: '测试-勿用-cipher-110101199001011234', idCardBlindIndex: '测试-勿用-blind-110101199001011234',
      phoneCipher: '测试-勿用-cipher-13800138000', phoneBlindIndex: '测试-勿用-blind-13800138000',
      emergencyNameCipher: '测试-勿用-cipher-测试-勿用-李四', emergencyPhoneCipher: '测试-勿用-cipher-13900139000',
    });
    await expectDomainError(() => deriveHouseholdKey(fakePiiCrypto, '1101********1234'), 400, 'MASKED_VALUE_WRITE_FORBIDDEN');
  });

  it('同住人 PII 派生经同一身份加密链路', async () => {
    expect(await deriveCohabitantPiiCrypto(fakePiiCrypto, { name: '测试-勿用-王五', idCard: '110101200001011234', phone: '13700137000' })).toEqual({
      nameCipher: '测试-勿用-cipher-测试-勿用-王五', nameBlindIndex: '测试-勿用-blind-测试-勿用-王五',
      idCardCipher: '测试-勿用-cipher-110101200001011234', idCardBlindIndex: '测试-勿用-blind-110101200001011234',
      phoneCipher: '测试-勿用-cipher-13700137000', phoneBlindIndex: '测试-勿用-blind-13700137000',
    });
  });
});
