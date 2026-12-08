import { describe, expect, it } from 'vitest';
import { DomainHttpException } from '../../src/common/http-envelope';
import {
  canonicalizeAuditJson,
  sanitizeAuditActorName,
  sanitizeAuditReason,
  sanitizeAuditSnapshot,
} from '../../src/audit/audit-sanitizer';

function captureAuditError(execute: () => unknown): DomainHttpException {
  try {
    execute();
  } catch (error) {
    if (error instanceof DomainHttpException) return error;
    throw error;
  }
  throw new Error('测试-勿用：预期抛出 DomainHttpException');
}

describe('sanitizeAuditSnapshot 脱敏与清洗', () => {
  it('按登记键脱敏姓名、手机号与证件号，非 PII 字段原样保留', () => {
    const sanitized = sanitizeAuditSnapshot({
      name: '张三',
      phone: '13800138000',
      idCard: '110101199001011234',
      status: 'ACTIVE',
      amount: '1200.00',
    });
    expect(sanitized).toEqual({
      name: '张*',
      phone: '138****8000',
      idCard: '1101****1234',
      status: 'ACTIVE',
      amount: '1200.00',
    });
  });

  it('姓名、手机号、证件号的常见别名键同样脱敏', () => {
    const sanitized = sanitizeAuditSnapshot({
      tenantName: '李四',
      contactPhone: '13900139000',
      idCardNumber: '110101199001011234',
    });
    expect(sanitized).toEqual({
      tenantName: '李*',
      contactPhone: '139****9000',
      idCardNumber: '1101****1234',
    });
  });

  it('嵌套对象与数组递归清洗', () => {
    const sanitized = sanitizeAuditSnapshot({
      tenant: { name: '李四', phone: '13900139000' },
      cohabitants: [{ name: '王五', idCard: '110101199001011234' }],
      meta: { note: '测试-勿用备注', verified: true },
    });
    expect(sanitized).toEqual({
      tenant: { name: '李*', phone: '139****9000' },
      cohabitants: [{ name: '王*', idCard: '1101****1234' }],
      meta: { note: '测试-勿用备注', verified: true },
    });
  });

  it('已是掩码占位的值不二次改写', () => {
    const sanitized = sanitizeAuditSnapshot({
      name: '张*',
      phone: '138****8000',
      idCard: '1101****1234',
    });
    expect(sanitized).toEqual({ name: '张*', phone: '138****8000', idCard: '1101****1234' });
  });

  it('空快照返回 null', () => {
    expect(sanitizeAuditSnapshot(null)).toBeNull();
    expect(sanitizeAuditSnapshot(undefined)).toBeNull();
  });

  it('快照顶层必须是对象，数组与标量按非法载荷拒绝', () => {
    const arrayError = captureAuditError(() => sanitizeAuditSnapshot([{ name: '张三' }]));
    expect(arrayError.getStatus()).toBe(400);
    expect(arrayError.errorCode).toBe('AUDIT_PAYLOAD_INVALID');
    const scalarError = captureAuditError(() => sanitizeAuditSnapshot('测试-勿用快照'));
    expect(scalarError.errorCode).toBe('AUDIT_PAYLOAD_INVALID');
  });

  it('剥离凭据类字段，包括嵌套对象与 *Cipher / *BlindIndex 后缀键', () => {
    const sanitized = sanitizeAuditSnapshot({
      status: 'ACTIVE',
      password: '测试-勿用口令',
      passwordHash: '测试-勿用哈希',
      profile: { accessToken: '测试-勿用令牌', refreshToken: '测试-勿用刷新令牌' },
      file: {
        signedUrl: 'https://example.invalid/测试-勿用',
        secret: '测试-勿用密钥',
        payloadCipher: '测试-勿用密文',
        tenantBlindIndex: '测试-勿用盲索引',
      },
    });
    expect(sanitized).toEqual({
      status: 'ACTIVE',
      profile: {},
      file: {},
    });
  });
});

describe('明文敏感数据拒绝（Fail-Closed）', () => {
  it('未登记的文本字段出现明文手机号时拒绝写入', () => {
    const error = captureAuditError(() =>
      sanitizeAuditSnapshot({ note: '测试-勿用：联系电话 13800138000' }),
    );
    expect(error.getStatus()).toBe(400);
    expect(error.errorCode).toBe('AUDIT_SENSITIVE_DATA_REJECTED');
  });

  it('未登记的文本字段出现 18 位证件号时拒绝写入', () => {
    const error = captureAuditError(() =>
      sanitizeAuditSnapshot({ remark: '证件 110101199001011234 已核验' }),
    );
    expect(error.errorCode).toBe('AUDIT_SENSITIVE_DATA_REJECTED');
  });

  it('数字形式的明文手机号同样拒绝', () => {
    const error = captureAuditError(() => sanitizeAuditSnapshot({ contact: 13800138000 }));
    expect(error.errorCode).toBe('AUDIT_SENSITIVE_DATA_REJECTED');
  });

  it('reason 中出现明文敏感数据时拒绝写入', () => {
    const error = captureAuditError(() => sanitizeAuditReason('测试-勿用 身份证 110101199001011234'));
    expect(error.getStatus()).toBe(400);
    expect(error.errorCode).toBe('AUDIT_SENSITIVE_DATA_REJECTED');
  });

  it('正常 reason 去除首尾空白，空 reason 落 null', () => {
    expect(sanitizeAuditReason('  测试-勿用减免 120 元  ')).toBe('测试-勿用减免 120 元');
    expect(sanitizeAuditReason('   ')).toBeNull();
    expect(sanitizeAuditReason(null)).toBeNull();
  });
});

describe('sanitizeAuditActorName', () => {
  it('内部员工姓名脱敏后落库', () => {
    expect(sanitizeAuditActorName({ actorType: 'INTERNAL_STAFF', actorName: '张三' })).toBe('张*');
  });

  it('已脱敏的姓名占位保持原样', () => {
    expect(sanitizeAuditActorName({ actorType: 'EXTERNAL_SUBJECT', actorName: '李*' })).toBe('李*');
  });

  it('SYSTEM 固定使用非 PII 标识', () => {
    expect(sanitizeAuditActorName({ actorType: 'SYSTEM', actorName: '测试-勿用系统' })).toBe('SYSTEM_JOB');
  });
});

describe('canonicalizeAuditJson 规范化', () => {
  it('对象键递归排序，数组顺序保持不变', () => {
    expect(canonicalizeAuditJson({ b: 1, a: { d: [2, 1], c: null } })).toBe('{"a":{"c":null,"d":[2,1]},"b":1}');
    expect(canonicalizeAuditJson({ a: { c: null, d: [2, 1] }, b: 1 })).toBe('{"a":{"c":null,"d":[2,1]},"b":1}');
    expect(canonicalizeAuditJson([1, 2, 3])).toBe('[1,2,3]');
  });

  it('拒绝非 JSON 值，避免哈希口径漂移', () => {
    const error = captureAuditError(() => canonicalizeAuditJson({ fn: () => undefined }));
    expect(error.errorCode).toBe('AUDIT_PAYLOAD_INVALID');
  });
});