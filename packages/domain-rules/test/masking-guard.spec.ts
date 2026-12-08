import { describe, expect, it } from 'vitest';
import { isMaskedPlaceholder } from '../src/masked-placeholder';
import { maskIdCard, maskName, maskPhone } from '../src/masking';
import * as maskingGuard from '../src/masking-guard';
import {
  DEFAULT_LOG_ALLOWED_FIELDS, MaskingGuardError, PII_CRYPTO_PORT, PII_KEY_MANAGEMENT_STATUS,
  PII_MINIMAL_ENCRYPTED_FIELDS, SELF_MASKING_FORBIDDEN, TEST_DATA_PREFIX,
  assertNoSelfMasking, assertTestDataPrefix, encryptPiiWithBlindIndex, hasTestDataPrefix,
  maskIdCardDisplay, maskNameDisplay, maskPersonDisplay, maskPhoneDisplay,
  sanitizeLogPayload, scanSourceMaskingViolations, serializeSafeLog, type PiiCryptoPort,
} from '../src/masking-guard';

const TEST_PHONE = '测试-勿用-13800000000';
const TEST_ID_CARD = '测试-勿用-520100199001010000';
const TEST_NAME = '测试-勿用·张三';

describe('脱敏统一入口与 PII 加密边界（Issue #82）', () => {
  it('统一入口且日志无原文', () => {
    const maskedPhone = maskPhoneDisplay(TEST_PHONE);
    const maskedIdCard = maskIdCardDisplay(TEST_ID_CARD);
    const maskedName = maskNameDisplay(TEST_NAME);

    expect(maskedPhone).toBe(maskPhone(TEST_PHONE));
    expect(maskedIdCard).toBe(maskIdCard(TEST_ID_CARD));
    expect(maskedName).toBe(maskName(TEST_NAME));
    expect(isMaskedPlaceholder(maskedPhone)).toBe(true);
    expect(isMaskedPlaceholder(maskedIdCard)).toBe(true);
    expect(isMaskedPlaceholder(maskedName)).toBe(true);
    expect(maskPersonDisplay({ name: TEST_NAME, idCard: TEST_ID_CARD, phone: TEST_PHONE })).toStrictEqual({
      name: maskedName, idCard: maskedIdCard, phone: maskedPhone,
    });

    const sanitized = sanitizeLogPayload(
      {
        requestId: 'req-测试-勿用-001', action: 'TENANT_DETAIL_VIEW', projectId: 'proj-01',
        name: TEST_NAME, phone: TEST_PHONE, idCard: TEST_ID_CARD,
        password: '测试-勿用-password-123', token: '测试-勿用-token-xyz', unlistedRawField: TEST_PHONE,
        message: `查看档案 ${TEST_PHONE} 证件 ${TEST_ID_CARD}`,
      },
      { allowedFields: [...DEFAULT_LOG_ALLOWED_FIELDS, 'name', 'phone', 'idCard'] },
    );

    expect(sanitized).toStrictEqual({
      requestId: 'req-测试-勿用-001', action: 'TENANT_DETAIL_VIEW', projectId: 'proj-01',
      name: maskedName, phone: maskedPhone, idCard: maskedIdCard,
      message: `查看档案 ${maskedPhone} 证件 ${maskedIdCard}`,
    });
    expect('unlistedRawField' in sanitized).toBe(false);
    expect('password' in sanitized).toBe(false);
    expect('token' in sanitized).toBe(false);

    const serialized = serializeSafeLog(
      { requestId: 'req-测试-勿用-002', phone: TEST_PHONE, idCard: TEST_ID_CARD, name: TEST_NAME, extraSecret: TEST_PHONE },
      { allowedFields: ['requestId', 'phone', 'idCard', 'name'] },
    );
    expect(serialized.includes(TEST_PHONE)).toBe(false);
    expect(serialized.includes('13800000000')).toBe(false);
    expect(serialized.includes(TEST_ID_CARD)).toBe(false);
    expect(serialized.includes('520100199001010000')).toBe(false);
    expect(serialized.includes(TEST_NAME)).toBe(false);
    expect(serialized.includes('张三')).toBe(false);
  });

  it('自写掩码被拦截', () => {
    const selfMaskSnippet = "const masked = phone.slice(0, 3) + '****' + phone.slice(-4);";
    const repeatMaskSnippet = "const masked = '*'.repeat(4) + idCard.slice(-4);";
    const replaceMaskSnippet = "const masked = phone.replace(/(\\d{3})\\d{4}(\\d{4})/, '$1****$2');";
    const bypassEntrySnippet = 'export function maskPhone(v: string) { return v; }';
    const reverseMaskSnippet = 'export function unmaskPhone(masked: string) { return masked; }';

    const litScan = scanSourceMaskingViolations(selfMaskSnippet);
    expect(litScan.ok).toBe(false);
    expect(litScan.errorCode).toBe(SELF_MASKING_FORBIDDEN);
    expect(litScan.violations).toHaveLength(1);
    expect(litScan.violations[0].code).toBe(SELF_MASKING_FORBIDDEN);

    expect(scanSourceMaskingViolations(repeatMaskSnippet).errorCode).toBe(SELF_MASKING_FORBIDDEN);
    expect(scanSourceMaskingViolations(replaceMaskSnippet).errorCode).toBe(SELF_MASKING_FORBIDDEN);
    expect(scanSourceMaskingViolations(bypassEntrySnippet).errorCode).toBe(SELF_MASKING_FORBIDDEN);
    expect(scanSourceMaskingViolations(reverseMaskSnippet).errorCode).toBe(SELF_MASKING_FORBIDDEN);
    expect(() => assertNoSelfMasking(selfMaskSnippet)).toThrow(MaskingGuardError);
    expect(() => assertNoSelfMasking(selfMaskSnippet)).toThrow(SELF_MASKING_FORBIDDEN);

    const compliantSnippet = [
      "// 注释里的 '****' 不应误报",
      "import { maskPhoneDisplay } from '@sgx/domain-rules/masking-guard';",
      'export const shown = maskPhoneDisplay(rawPhone);',
    ].join('\n');
    expect(scanSourceMaskingViolations(compliantSnippet)).toStrictEqual({ ok: true, errorCode: null, violations: [] });
    expect(scanSourceMaskingViolations(selfMaskSnippet, { filePath: 'packages/domain-rules/src/masking.ts' }))
      .toStrictEqual({ ok: true, errorCode: null, violations: [] });
  });

  it('边界：空值输出 —、短号与超长串安全不越界、幂等且无反推导出', () => {
    expect(maskNameDisplay(null)).toBe('—');
    expect(maskPhoneDisplay(undefined)).toBe('—');
    expect(maskIdCardDisplay('   \u200b  ')).toBe('—');
    expect(maskPersonDisplay({ name: null, idCard: '', phone: '  ' })).toStrictEqual({ name: '—', idCard: '—', phone: '—' });

    expect(maskPhoneDisplay('1')).toBe('*');
    expect(maskPhoneDisplay('12')).toBe('**');
    expect(maskPhoneDisplay('13800001')).toBe('13****01');
    expect(maskIdCardDisplay('1234')).toBe('****');
    expect(maskNameDisplay('甲')).toBe('*');

    const longPhone = `测试-勿用-${'9'.repeat(200)}`;
    const longId = `测试-勿用-${'8'.repeat(200)}`;
    const longName = `测试-勿用·${'甲'.repeat(120)}`;
    expect(maskPhoneDisplay(longPhone)).toBe('测试-****9999');
    expect(maskIdCardDisplay(longId)).toBe('测试-勿****8888');
    expect(maskNameDisplay(longName)).toHaveLength(126);

    const maskedOnce = maskPhoneDisplay(TEST_PHONE);
    expect(maskPhoneDisplay(maskedOnce)).toBe(maskedOnce);
    expect(Object.keys(maskingGuard).filter((key) => /unmask|demask|reverse/i.test(key))).toHaveLength(0);
  });

  it('假数据测试-勿用前缀校验与默认日志白名单剔除未知 PII', () => {
    expect(TEST_DATA_PREFIX).toBe('测试-勿用');
    expect(hasTestDataPrefix(TEST_PHONE)).toBe(true);
    expect(hasTestDataPrefix(TEST_NAME)).toBe(true);
    expect(hasTestDataPrefix('13800000000')).toBe(false);
    expect(assertTestDataPrefix(TEST_NAME, '姓名')).toBe(TEST_NAME);
    expect(() => assertTestDataPrefix('张三', '姓名')).toThrow('TEST_DATA_PREFIX_REQUIRED');

    const defaultLog = sanitizeLogPayload({
      requestId: 'req-测试-勿用-003', phone: TEST_PHONE, idCard: TEST_ID_CARD, name: TEST_NAME, arbitraryNote: TEST_PHONE,
    });
    expect(defaultLog).toStrictEqual({ requestId: 'req-测试-勿用-003' });
  });

  it('PiiCryptoPort 抽象加密与盲索引并显式保留待确认口径，拒绝掩码回写加密', async () => {
    expect(typeof PII_CRYPTO_PORT).toBe('symbol');
    expect(PII_KEY_MANAGEMENT_STATUS).toBe('待确认');
    expect(PII_MINIMAL_ENCRYPTED_FIELDS).toStrictEqual(['name', 'phone', 'idCard']);

    const mockPort: PiiCryptoPort = {
      keyManagementStatus: PII_KEY_MANAGEMENT_STATUS,
      encrypt: (plaintext, ctx) => `enc:${ctx.field}:${plaintext}`,
      decrypt: (cipher, ctx) => cipher.replace(`enc:${ctx.field}:`, ''),
      hmacBlindIndex: (normalized, ctx) => `idx:${ctx.field}:${normalized}`,
    };

    const encrypted = await encryptPiiWithBlindIndex(mockPort, ` ${TEST_PHONE}\u200b `, { field: 'phone' });
    expect(encrypted).toStrictEqual({ ciphertext: `enc:phone:${TEST_PHONE}`, blindIndex: `idx:phone:${TEST_PHONE}`, keyVersion: undefined });
    expect(mockPort.decrypt(encrypted.ciphertext, { field: 'phone' })).toBe(TEST_PHONE);

    await expect(encryptPiiWithBlindIndex(mockPort, '138****1234', { field: 'phone' })).rejects.toThrow('MASKED_WRITE_FORBIDDEN');
    await expect(encryptPiiWithBlindIndex(mockPort, '—', { field: 'name' })).rejects.toThrow('MASKED_WRITE_FORBIDDEN');
  });
});
