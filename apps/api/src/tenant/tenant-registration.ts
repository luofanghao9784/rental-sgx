/**
 * RQ-005 §4.3/§4.4/§4.5 租客登记写路径纯编排（#182 4/7）：校验顺序、错误码映射、PII 加密派生。
 * 幂等/锁/事务/审计/文件绑定在 4b 的 TenantWriteService 内实现，本文件不接触数据库。
 */
import {
  MaskingGuardError,
  assertPlaintextForPiiStorage,
  encryptPiiWithBlindIndex,
  type PiiCryptoPort,
} from '@sgx/domain-rules/masking-guard';
import {
  evaluateTenantEligibility,
  normalizeHouseholdKey,
  resolveEligibilityReferenceDate,
  validateCohabitants,
  validateTenantMaterials,
  type EligibilityViolationCode,
  type LeapFeb29Policy,
  type TenantMaterialType,
} from '@sgx/domain-rules/tenant-eligibility';
import { DomainHttpException } from '../common/http-envelope';
import type { TenantCreateInput } from './tenant-write.schemas';

/** §4.3 材料类型到 P-02 文件业务类型的固定映射。 */
export const TENANT_MATERIAL_BIZ_TYPE: Readonly<Record<TenantMaterialType, string>> = {
  ID_CARD_FRONT: 'TENANT_ID_ORIGINAL', ID_CARD_BACK: 'TENANT_ID_ORIGINAL',
  HOUSEHOLD_COVER: 'TENANT_QUALIFICATION_DOC', HOUSEHOLD_SELF: 'TENANT_QUALIFICATION_DOC',
  EMPLOYMENT_CERT: 'TENANT_QUALIFICATION_DOC', MARRIAGE_CERT: 'TENANT_QUALIFICATION_DOC',
  DIVORCE_CERT: 'TENANT_QUALIFICATION_DOC', UNMARRIED_COMMITMENT: 'TENANT_QUALIFICATION_DOC',
};

/** 准入违规到 HTTP 的映射：家庭已有住房是业务冲突 409，年龄/产权/工作城市按 §6.3 为 422。 */
const ELIGIBILITY_ERRORS: Readonly<Record<EligibilityViolationCode, readonly [number, string, string]>> = {
  BIRTH_DATE_REQUIRED: [400, 'BIRTH_DATE_REQUIRED', '出生日期必填'],
  BIRTH_DATE_INVALID: [400, 'BIRTH_DATE_INVALID', '出生日期必须为合法的 YYYY-MM-DD 自然日且不晚于入住参考日'],
  TENANT_AGE_EXCEEDED: [422, 'TENANT_AGE_EXCEEDED', '承租人年龄超过 50 周岁，不符合准入条件'],
  PROPERTY_OWNED: [422, 'PROPERTY_OWNED', '承租人已在贵阳高新区拥有产权住房，不符合准入条件'],
  WORK_CITY_INVALID: [422, 'WORK_CITY_INVALID', '工作城市须为贵阳或贵阳市'],
  HOUSEHOLD_ALREADY_HAS_ROOM: [409, 'HOUSEHOLD_ALREADY_HAS_ROOM', '该家庭已有在办申请或有效在租合同，不能重复登记'],
};

function maskedWrite(error: unknown): never {
  if (error instanceof MaskingGuardError) throw new DomainHttpException(400, 'MASKED_VALUE_WRITE_FORBIDDEN', error.message);
  throw error;
}
async function guardedPii<T>(task: () => Promise<T> | T): Promise<T> {
  try { return await task(); } catch (error) { maskedWrite(error); }
}
function assertPlainValues(values: ReadonlyArray<readonly [string, string | undefined]>): void {
  try {
    for (const [fieldName, value] of values) if (value !== undefined && value !== '') assertPlaintextForPiiStorage(value, fieldName);
  } catch (error) { maskedWrite(error); }
}

export interface RegistrationValidationOptions { householdHasActiveOccupancy?: boolean; referenceDate?: string; leapFeb29Policy?: LeapFeb29Policy }
export interface RegistrationValidationResult { referenceDate: string; computedAge: number | null }

/** 顺序固定：脱敏写入 → 材料 → 同住人 → 准入，避免同请求多违规时错误码随对象键顺序漂移。 */
export function validateRegistrationInput(
  input: TenantCreateInput,
  options: RegistrationValidationOptions = {},
): RegistrationValidationResult {
  assertPlainValues([
    ['租客姓名', input.name], ['证件号', input.idCard], ['联系电话', input.phone],
    ['紧急联系人姓名', input.emergencyContact.name], ['紧急联系人电话', input.emergencyContact.phone],
    ['户主页证件号', input.householdKey], ['家庭地址', input.householdAddress],
    ['工作单位', input.employer], ['联系地址', input.contactAddress],
  ]);

  const materials = validateTenantMaterials(input.maritalStatus, input.materials);
  if (!materials.valid) {
    if (materials.duplicateFileIds.length > 0) {
      throw new DomainHttpException(409, 'CONFLICT', '同一材料文件不能重复用于多个材料项', materials.duplicateFileIds.map((fileId) => ({ fileId })));
    }
    if (materials.errorCodes.includes('FILE_REQUIRED')) throw new DomainHttpException(400, 'FILE_REQUIRED', '材料文件不能为空，请先上传');
    throw new DomainHttpException(400, 'MATERIAL_INCOMPLETE', '必传材料不完整', materials.missingMaterials.map((materialType) => ({ materialType })));
  }

  const cohabitants = validateCohabitants(input.idCard, input.cohabitants);
  if (!cohabitants.valid) {
    if (cohabitants.errorCode === 'MASKED_VALUE_WRITE_FORBIDDEN') throw new DomainHttpException(400, 'MASKED_VALUE_WRITE_FORBIDDEN', '同住人信息含脱敏占位，禁止写入');
    if (cohabitants.errorCode === 'COHABITANT_ID_DUPLICATED') throw new DomainHttpException(409, 'COHABITANT_ID_DUPLICATED', '同住人证件号与承租人或其他同住人重复');
    throw new DomainHttpException(400, 'VALIDATION_ERROR', '同住人姓名、证件号、电话、关系必填');
  }

  const referenceDate = options.referenceDate ?? resolveEligibilityReferenceDate(input.expectedMoveInDate);
  const eligibility = evaluateTenantEligibility({
    birthDate: input.birthDate,
    referenceDate,
    ownsHighTechZoneProperty: input.ownsHighTechZoneProperty,
    workCity: input.workCity,
    householdHasActiveOccupancy: options.householdHasActiveOccupancy === true,
    leapFeb29Policy: options.leapFeb29Policy,
  });
  for (const violation of eligibility.violations) {
    const mapped = ELIGIBILITY_ERRORS[violation];
    if (mapped) throw new DomainHttpException(mapped[0], mapped[1], mapped[2]);
  }
  return { referenceDate, computedAge: eligibility.computedAge };
}

export interface HouseholdKeyCipherFields { householdKeyCipher: string; householdBlindIndex: string }
export interface IdentityPiiCipherFields {
  nameCipher: string; nameBlindIndex: string; idCardCipher: string; idCardBlindIndex: string;
  phoneCipher: string; phoneBlindIndex: string;
}
export interface TenantPiiCipherFields extends IdentityPiiCipherFields { emergencyNameCipher: string; emergencyPhoneCipher: string }
export type CohabitantPiiCipherFields = IdentityPiiCipherFields;

async function encryptPlainPii(pii: PiiCryptoPort, value: string, field: string): Promise<string> {
  const normalized = assertPlaintextForPiiStorage(value, field);
  return pii.encrypt(normalized, { field });
}
function deriveIdentityPii(
  pii: PiiCryptoPort,
  input: { name: string; idCard: string; phone: string },
): Promise<IdentityPiiCipherFields> {
  return guardedPii(async () => {
    const [name, idCard, phone] = await Promise.all([
      encryptPiiWithBlindIndex(pii, input.name, { field: 'name' }),
      encryptPiiWithBlindIndex(pii, input.idCard, { field: 'idCard' }),
      encryptPiiWithBlindIndex(pii, input.phone, { field: 'phone' }),
    ]);
    return {
      nameCipher: name.ciphertext, nameBlindIndex: name.blindIndex,
      idCardCipher: idCard.ciphertext, idCardBlindIndex: idCard.blindIndex,
      phoneCipher: phone.ciphertext, phoneBlindIndex: phone.blindIndex,
    };
  });
}

/** TBD-RQ005-02 拍板前：户主页证件号原文经 normalizeHouseholdKey + household 盲索引确定家庭。 */
export function deriveHouseholdKey(pii: PiiCryptoPort, rawHouseholdKey: string): Promise<HouseholdKeyCipherFields> {
  return guardedPii(async () => {
    const encrypted = await encryptPiiWithBlindIndex(pii, normalizeHouseholdKey(rawHouseholdKey), { field: 'household' });
    return { householdKeyCipher: encrypted.ciphertext, householdBlindIndex: encrypted.blindIndex };
  });
}

export function deriveCohabitantPiiCrypto(
  pii: PiiCryptoPort,
  input: { name: string; idCard: string; phone: string },
): Promise<CohabitantPiiCipherFields> {
  return deriveIdentityPii(pii, input);
}

export async function deriveTenantPiiCrypto(
  pii: PiiCryptoPort,
  input: Pick<TenantCreateInput, 'name' | 'idCard' | 'phone' | 'emergencyContact'>,
): Promise<TenantPiiCipherFields> {
  const [identity, emergencyNameCipher, emergencyPhoneCipher] = await Promise.all([
    deriveIdentityPii(pii, input),
    guardedPii(() => encryptPlainPii(pii, input.emergencyContact.name, 'emergencyName')),
    guardedPii(() => encryptPlainPii(pii, input.emergencyContact.phone, 'emergencyPhone')),
  ]);
  return { ...identity, emergencyNameCipher, emergencyPhoneCipher };
}
