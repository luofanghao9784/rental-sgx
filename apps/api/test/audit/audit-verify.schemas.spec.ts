import { describe, expect, it } from 'vitest';
import { parseAuditVerifyBody } from '../../src/audit/audit-query.schemas';
import { DomainHttpException } from '../../src/common/http-envelope';

function captureError(run: () => unknown): DomainHttpException {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainHttpException) return error;
    throw error;
  }
  throw new Error('期望抛出 DomainHttpException，但调用成功');
}

const UUID = '33333333-3333-4333-8333-333333333333';

describe('parseAuditVerifyBody', () => {
  it('缺省 body 返回空范围（由完整性校验服务按全量范围校验）', () => {
    expect(parseAuditVerifyBody(undefined)).toEqual({});
  });

  it('接受 chainScopeKey 与十进制字符串 seqNo 并归一化为 bigint', () => {
    expect(parseAuditVerifyBody({ chainScopeKey: `PROJECT:${UUID}`, fromSeqNo: '12', toSeqNo: '34' })).toEqual({
      chainScopeKey: `PROJECT:${UUID}`, fromSeqNo: 12n, toSeqNo: 34n,
    });
  });

  it('接受安全整数 seqNo', () => {
    expect(parseAuditVerifyBody({ fromSeqNo: 0, toSeqNo: 9 })).toEqual({ fromSeqNo: 0n, toSeqNo: 9n });
  });

  it('fromSeqNo 大于 toSeqNo 返回 400 AUDIT_PAYLOAD_INVALID', () => {
    const error = captureError(() => parseAuditVerifyBody({ fromSeqNo: '9', toSeqNo: '3' }));
    expect(error.getStatus()).toBe(400);
    expect(error.errorCode).toBe('AUDIT_PAYLOAD_INVALID');
  });

  it.each([
    { fromSeqNo: -1 },
    { fromSeqNo: '1.5' },
    { fromSeqNo: '-3' },
    { fromSeqNo: 1.5 },
    { fromSeqNo: 'abc' },
    { toSeqNo: ' 5' },
    { chainScopeKey: '' },
    { chainScopeKey: 42 },
  ])('非法入参 %o 统一返回 400 AUDIT_PAYLOAD_INVALID', (input) => {
    const error = captureError(() => parseAuditVerifyBody(input));
    expect(error.getStatus()).toBe(400);
    expect(error.errorCode).toBe('AUDIT_PAYLOAD_INVALID');
  });
});
