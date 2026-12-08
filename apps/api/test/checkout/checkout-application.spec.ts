import { describe, expect, it } from 'vitest';
import { DomainHttpException } from '../../src/common/http-envelope';
import {
  CHECKOUT_SETTLEMENT_BRANCH, assertTriggerBranchConsistent, buildCheckoutNo, computeCheckoutNotice,
} from '../../src/checkout/checkout-application';

const expectDomainError = async (run: () => unknown, status: number, code: string) => {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    const domain = error as DomainHttpException;
    expect(domain.getStatus()).toBe(status);
    expect(domain.errorCode).toBe(code);
    return;
  }
  throw new Error('预期抛出 DomainHttpException，但调用成功返回');
};

describe('RQ-011 退租申请提前量计算（AC-1 / §4.1）', () => {
  it('合同 2026-12-09 到期、2026-12-08 申请应提前 1 天并标记提前退租', () => {
    expect(computeCheckoutNotice('2026-12-08', '2026-12-09')).toEqual({ noticeDays: 1, earlyTermination: true });
  });
  it('提前 30 天不标记提前退租，提前 29 天标记提前退租', () => {
    expect(computeCheckoutNotice('2026-11-09', '2026-12-09')).toEqual({ noticeDays: 30, earlyTermination: false });
    expect(computeCheckoutNotice('2026-11-10', '2026-12-09')).toEqual({ noticeDays: 29, earlyTermination: true });
  });
  it('到期当日或已过到期日应返回 409 CONTRACT_EXPIRED', async () => {
    await expectDomainError(() => computeCheckoutNotice('2026-12-09', '2026-12-09'), 409, 'CONTRACT_EXPIRED');
    await expectDomainError(() => computeCheckoutNotice('2026-12-10', '2026-12-09'), 409, 'CONTRACT_EXPIRED');
  });
});

describe('RQ-011 退租类型对应的结算分支与单号', () => {
  it('四类退租类型应映射到 §4.1 结算分支', () => {
    expect(CHECKOUT_SETTLEMENT_BRANCH).toEqual({
      NORMAL: 'CONTRACT_EXPIRY',
      EARLY_TENANT: 'EARLY_TENANT_REASON',
      EARLY_HOUSE_ISSUE: 'EARLY_HOUSE_ISSUE',
      EXCHANGE: 'EARLY_TENANT_REASON',
    });
  });
  it('触发记录为空或分支一致放行，不一致返回 400 VALIDATION_ERROR', async () => {
    expect(assertTriggerBranchConsistent(null, 'NORMAL')).toBeUndefined();
    expect(assertTriggerBranchConsistent('EARLY_HOUSE_ISSUE', 'EARLY_HOUSE_ISSUE')).toBeUndefined();
    await expectDomainError(() => assertTriggerBranchConsistent('CONTRACT_EXPIRY', 'EARLY_TENANT'), 400, 'VALIDATION_ERROR');
  });
  it('退租单号应由申请日期与后缀组成', () => {
    expect(buildCheckoutNo('2026-12-08', 'a1b2-c3d4-e5f6')).toBe('CO-20261208-A1B2C3D4');
  });
});