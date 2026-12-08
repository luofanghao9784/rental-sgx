import { describe, expect, it } from 'vitest';
import { parseAuditListQuery } from '../../src/audit/audit-query.schemas';
import { DomainHttpException } from '../../src/common/http-envelope';

const PROJECT_A = '11111111-1111-4111-8111-111111111111';

function captureError(run: () => unknown): DomainHttpException {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainHttpException) return error;
    throw error;
  }
  throw new Error('期望抛出 DomainHttpException，但调用成功');
}

describe('parseAuditListQuery', () => {
  it('缺省分页为 page=1/pageSize=20，且未传筛选项', () => {
    expect(parseAuditListQuery({})).toEqual({ page: 1, pageSize: 20 });
  });

  it('接受合法筛选并归一化分页、日期与金额字符串', () => {
    const parsed = parseAuditListQuery({
      projectId: PROJECT_A,
      actorType: 'INTERNAL_STAFF',
      actorId: '测试-勿用-staff-1',
      actionCode: 'billing:collect',
      resourceType: 'BILL',
      resourceId: '测试-勿用-bill-1',
      from: '2026-12-01T00:00:00+08:00',
      to: '2026-12-08T23:59:59.999Z',
      minDeltaAmount: '-100.5',
      maxDeltaAmount: '1200',
      outcome: 'SUCCESS',
      page: '2',
      pageSize: '100',
    });
    expect(parsed.page).toBe(2);
    expect(parsed.pageSize).toBe(100);
    expect(parsed.from?.toISOString()).toBe('2026-11-30T16:00:00.000Z');
    expect(parsed.to?.toISOString()).toBe('2026-12-08T23:59:59.999Z');
    expect(parsed.minDeltaAmount).toBe('-100.50');
    expect(parsed.maxDeltaAmount).toBe('1200.00');
    expect(parsed.actionCode).toBe('billing:collect');
  });

  it('拒绝非法分页、枚举、UUID、动作码、金额、日期与区间倒置', () => {
    const invalidInputs: Record<string, unknown>[] = [
      { page: 0 },
      { page: 'abc' },
      { pageSize: 101 },
      { projectId: 'not-uuid' },
      { roomId: 'not-uuid' },
      { actorType: 'ADMIN' },
      { outcome: 'OK' },
      { actionCode: 'Billing:Collect' },
      { resourceType: 'UNKNOWN_RESOURCE' },
      { from: '2026-12-01' },
      { to: '2026-12-01T00:00:00' },
      { from: '2026-12-08T00:00:00Z', to: '2026-12-01T00:00:00Z' },
      { minDeltaAmount: '1.005' },
      { minDeltaAmount: 'abc' },
      { maxDeltaAmount: '1e3' },
      { minDeltaAmount: '200', maxDeltaAmount: '100' },
    ];
    for (const input of invalidInputs) {
      const error = captureError(() => parseAuditListQuery(input));
      expect(error.getStatus()).toBe(400);
      expect(error.errorCode).toBe('AUDIT_PAYLOAD_INVALID');
    }
  });

  it('未登记查询参数被忽略且不影响默认分页', () => {
    expect(parseAuditListQuery({ unexpected: 'x' })).toEqual({ page: 1, pageSize: 20 });
  });
});
