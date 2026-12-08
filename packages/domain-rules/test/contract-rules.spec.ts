import { describe, expect, it } from 'vitest';
import { createFixedClock } from '../src/clock';
import {
  ContractRuleError,
  buildContractParameterSnapshot,
  canTransitionHousingFiling,
  evaluateHousingFilingReminder,
  resolvePaymentCycleMonths,
  transitionContractLifecycle,
  transitionHousingFilingStatus,
  type ContractParameterConfigInput,
} from '../src/contract-rules';

function expectRuleError(fn: () => unknown, code: string, statusCode: 400 | 409): void {
  let caught = false;
  try {
    fn();
  } catch (err) {
    caught = true;
    expect(err).toBeInstanceOf(ContractRuleError);
    const ruleErr = err as ContractRuleError;
    expect(ruleErr.code).toBe(code);
    expect(ruleErr.statusCode).toBe(statusCode);
  }
  expect(caught).toBe(true);
}

describe('RQ-006 合同参数化校验与签约快照', () => {
  const baseConfig: ContractParameterConfigInput = {
    leaseTermMonths: 12,
    paymentMethod: 'QUARTERLY',
    payAheadDays: 15,
    depositAmount: '1000',
    overdueDailyRate: '0.02',
    terminationOverdueDays: 10,
    depositRefundDays: 7,
    roundPartialMonthUp: true,
    earnestAmount: '500',
    parameterConfigVersion: 1,
  };

  it('全部参数来自配置并按 Decimal(14,2)/(14,4) ROUND_HALF_UP 生成不可变快照', () => {
    const snap = buildContractParameterSnapshot(baseConfig);
    expect(snap).toEqual({
      leaseTermMonths: 12,
      paymentMethod: 'QUARTERLY',
      cycleMonths: 3,
      payAheadDays: 15,
      depositAmount: '1000.00',
      overdueDailyRate: '0.0200',
      terminationOverdueDays: 10,
      depositRefundDays: 7,
      roundPartialMonthUp: true,
      earnestAmount: '500.00',
      parameterConfigVersion: 1,
    });
    expect(Object.isFrozen(snap)).toBe(true);

    const custom = buildContractParameterSnapshot({
      leaseTermMonths: 24,
      paymentMethod: 'QUARTERLY',
      payAheadDays: 20,
      depositAmount: '2500.555',
      overdueDailyRate: '0.01555',
      terminationOverdueDays: 14,
      depositRefundDays: 5,
      roundPartialMonthUp: false,
    });
    expect(custom).toEqual({
      leaseTermMonths: 24,
      paymentMethod: 'QUARTERLY',
      cycleMonths: 3,
      payAheadDays: 20,
      depositAmount: '2500.56',
      overdueDailyRate: '0.0156',
      terminationOverdueDays: 14,
      depositRefundDays: 5,
      roundPartialMonthUp: false,
    });
  });

  it('校验必填参数、负数、非法 Decimal 及付款方式隔离', () => {
    expectRuleError(() => buildContractParameterSnapshot({ ...baseConfig, leaseTermMonths: 0 }), 'CONTRACT_PARAM_REQUIRED', 400);
    expectRuleError(() => buildContractParameterSnapshot({ ...baseConfig, payAheadDays: -1 }), 'CONTRACT_PARAM_REQUIRED', 400);
    expectRuleError(() => buildContractParameterSnapshot({ ...baseConfig, depositAmount: '-0.01' }), 'CONTRACT_PARAM_REQUIRED', 400);
    expectRuleError(() => buildContractParameterSnapshot({ ...baseConfig, overdueDailyRate: 'bad' }), 'CONTRACT_PARAM_REQUIRED', 400);
    expectRuleError(() => buildContractParameterSnapshot({ ...baseConfig, terminationOverdueDays: 0 }), 'CONTRACT_PARAM_REQUIRED', 400);
    expectRuleError(() => buildContractParameterSnapshot({ ...baseConfig, depositRefundDays: 1.5 }), 'CONTRACT_PARAM_REQUIRED', 400);
    expectRuleError(() => buildContractParameterSnapshot({ ...baseConfig, roundPartialMonthUp: null }), 'CONTRACT_PARAM_REQUIRED', 400);

    expectRuleError(() => resolvePaymentCycleMonths(''), 'PAYMENT_METHOD_REQUIRED', 400);
    expectRuleError(() => resolvePaymentCycleMonths(null), 'PAYMENT_METHOD_REQUIRED', 400);
    expectRuleError(() => resolvePaymentCycleMonths('MONTHLY'), 'PAYMENT_METHOD_UNSUPPORTED', 400);
    expectRuleError(() => resolvePaymentCycleMonths('SEMI_ANNUAL'), 'PAYMENT_METHOD_UNSUPPORTED', 400);
    expectRuleError(() => resolvePaymentCycleMonths('ANNUAL'), 'PAYMENT_METHOD_UNSUPPORTED', 400);
    expect(resolvePaymentCycleMonths('QUARTERLY')).toBe(3);
  });
});

describe('RQ-006 住建备案五态状态机与未录入提醒（#68）', () => {
  it('支持五态合法流转、终审不通过退回重录并拦截非法跳态与空备案号', () => {
    expect(canTransitionHousingFiling('PENDING_ENTRY', 'ENTERED')).toBe(true);
    expect(canTransitionHousingFiling('PENDING_ENTRY', 'FILED')).toBe(false);

    expect(
      transitionHousingFilingStatus({ currentStatus: 'PENDING_ENTRY', toStatus: 'ENTERED', filingNo: ' 测试-勿用·备案号-001 ' }),
    ).toEqual({ fromStatus: 'PENDING_ENTRY', toStatus: 'ENTERED', filingNoSnapshot: '测试-勿用·备案号-001' });

    expect(transitionHousingFilingStatus({ currentStatus: 'ENTERED', toStatus: 'UNDER_FINAL_REVIEW' })).toEqual({
      fromStatus: 'ENTERED',
      toStatus: 'UNDER_FINAL_REVIEW',
    });
    expect(transitionHousingFilingStatus({ currentStatus: 'UNDER_FINAL_REVIEW', toStatus: 'FILED' })).toEqual({
      fromStatus: 'UNDER_FINAL_REVIEW',
      toStatus: 'FILED',
    });
    expect(transitionHousingFilingStatus({ currentStatus: 'UNDER_FINAL_REVIEW', toStatus: 'FINAL_REVIEW_REJECTED' })).toEqual({
      fromStatus: 'UNDER_FINAL_REVIEW',
      toStatus: 'FINAL_REVIEW_REJECTED',
    });
    expect(
      transitionHousingFilingStatus({ currentStatus: 'FINAL_REVIEW_REJECTED', toStatus: 'ENTERED', filingNo: '测试-勿用·备案号-002' }),
    ).toEqual({ fromStatus: 'FINAL_REVIEW_REJECTED', toStatus: 'ENTERED', filingNoSnapshot: '测试-勿用·备案号-002' });

    expectRuleError(
      () => transitionHousingFilingStatus({ currentStatus: 'PENDING_ENTRY', toStatus: 'ENTERED', filingNo: '   ' }),
      'FILING_NO_REQUIRED',
      400,
    );
    expectRuleError(
      () => transitionHousingFilingStatus({ currentStatus: 'PENDING_ENTRY', toStatus: 'FILED' }),
      'FILING_TRANSITION_INVALID',
      409,
    );
    expectRuleError(
      () => transitionHousingFilingStatus({ currentStatus: 'FILED', toStatus: 'ENTERED', filingNo: '测试-勿用·X' }),
      'FILING_TRANSITION_INVALID',
      409,
    );
  });

  it('注入 ClockPort 按 Asia/Shanghai 自然日判定未录入超时提醒与同日幂等', () => {
    const clock = createFixedClock('2026-12-07T16:00:00Z');
    expect(clock.todayIso()).toBe('2026-12-08');

    expect(
      evaluateHousingFilingReminder({ contractStatus: 'ACTIVE', housingFilingStatus: 'PENDING_ENTRY', signDate: '2026-12-05', thresholdDays: 3, clock }),
    ).toEqual({ shouldRemind: true, reason: 'OVERDUE_UNENTERED', windowDate: '2026-12-08', elapsedDays: 3 });

    expect(
      evaluateHousingFilingReminder({
        contractStatus: 'ACTIVE',
        housingFilingStatus: 'PENDING_ENTRY',
        signDate: '2026-12-05',
        thresholdDays: 3,
        lastRemindedDate: '2026-12-08',
        clock,
      }),
    ).toEqual({ shouldRemind: false, reason: 'ALREADY_REMINDED_TODAY', windowDate: '2026-12-08', elapsedDays: 3 });

    expect(
      evaluateHousingFilingReminder({ contractStatus: 'ACTIVE', housingFilingStatus: 'PENDING_ENTRY', signDate: '2026-12-06', thresholdDays: 3, clock }),
    ).toEqual({ shouldRemind: false, reason: 'WITHIN_THRESHOLD', windowDate: '2026-12-08', elapsedDays: 2 });

    expect(
      evaluateHousingFilingReminder({ contractStatus: 'ACTIVE', housingFilingStatus: 'ENTERED', signDate: '2026-12-01', thresholdDays: 3, clock }),
    ).toEqual({ shouldRemind: false, reason: 'NOT_ELIGIBLE', windowDate: '2026-12-08', elapsedDays: 7 });
  });
});

describe('RQ-006 合同主生命周期变更/解除/续租状态流转守卫（#70）', () => {
  it('在租可合法变更、续租、终止、解除，且重复解除幂等', () => {
    expect(transitionContractLifecycle({ currentStatus: 'ACTIVE', action: 'AMEND' })).toEqual({ fromStatus: 'ACTIVE', toStatus: 'ACTIVE', action: 'AMEND', idempotent: false });
    expect(transitionContractLifecycle({ currentStatus: 'ACTIVE', action: 'RENEW' })).toEqual({ fromStatus: 'ACTIVE', toStatus: 'RENEWED', action: 'RENEW', idempotent: false });
    expect(transitionContractLifecycle({ currentStatus: 'ACTIVE', action: 'TERMINATE' })).toEqual({ fromStatus: 'ACTIVE', toStatus: 'TERMINATED', action: 'TERMINATE', idempotent: false });
    expect(transitionContractLifecycle({ currentStatus: 'ACTIVE', action: 'RESCIND' })).toEqual({ fromStatus: 'ACTIVE', toStatus: 'RESCINDED', action: 'RESCIND', idempotent: false });
    expect(transitionContractLifecycle({ currentStatus: 'RESCINDED', action: 'RESCIND' })).toEqual({ fromStatus: 'RESCINDED', toStatus: 'RESCINDED', action: 'RESCIND', idempotent: true });
  });

  it('拦截已终止/已解除合同再次续租及非法状态转移', () => {
    expectRuleError(() => transitionContractLifecycle({ currentStatus: 'TERMINATED', action: 'RENEW' }), 'CONTRACT_TERMINATED', 409);
    expectRuleError(() => transitionContractLifecycle({ currentStatus: 'RESCINDED', action: 'RENEW' }), 'CONTRACT_TERMINATED', 409);
    expectRuleError(() => transitionContractLifecycle({ currentStatus: 'RENEWED', action: 'TERMINATE' }), 'CONTRACT_STATUS_TRANSITION_INVALID', 409);
    expectRuleError(() => transitionContractLifecycle({ currentStatus: 'TERMINATED', action: 'RESCIND' }), 'CONTRACT_STATUS_TRANSITION_INVALID', 409);
  });
});
