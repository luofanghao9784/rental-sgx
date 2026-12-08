import type { CheckoutSettlementBranch, CheckoutType } from '@prisma/client';
import { diffDaysIso } from '@sgx/domain-rules/clock';
import { EARLY_TERMINATION_NOTICE_DAYS } from '@sgx/domain-rules/room-lifecycle';
import { DomainHttpException } from '../common/http-envelope';

/** RQ-011 §4.1 / §6.1：退租类型对应的结算分支（触发记录存在时必须一致）。 */
export const CHECKOUT_SETTLEMENT_BRANCH: Readonly<Record<CheckoutType, CheckoutSettlementBranch>> = {
  NORMAL: 'CONTRACT_EXPIRY',
  EARLY_TENANT: 'EARLY_TENANT_REASON',
  EARLY_HOUSE_ISSUE: 'EARLY_HOUSE_ISSUE',
  EXCHANGE: 'EARLY_TENANT_REASON',
};

export interface CheckoutNotice {
  noticeDays: number;
  earlyTermination: boolean;
}

export function assertTriggerBranchConsistent(
  triggerBranch: CheckoutSettlementBranch | null | undefined,
  checkoutType: CheckoutType,
): void {
  if (!triggerBranch) return;
  if (triggerBranch !== CHECKOUT_SETTLEMENT_BRANCH[checkoutType]) {
    throw new DomainHttpException(400, 'VALIDATION_ERROR', '退租类型与提前退租触发记录不一致');
  }
}

/** 提前量按业务日计算：核对日距合同到期日的自然日差，不足 30 天标记提前退租。 */
export function computeCheckoutNotice(applyDateIso: string, contractEndDateIso: string): CheckoutNotice {
  const noticeDays = diffDaysIso(applyDateIso, contractEndDateIso);
  if (noticeDays <= 0) throw new DomainHttpException(409, 'CONTRACT_EXPIRED', '合同已到期或已过到期日');
  return { noticeDays, earlyTermination: noticeDays < EARLY_TERMINATION_NOTICE_DAYS };
}

export function buildCheckoutNo(applyDateIso: string, suffix: string): string {
  return 'CO-' + applyDateIso.replace(/-/g, '') + '-' + suffix.replace(/-/g, '').toUpperCase().slice(0, 8);
}