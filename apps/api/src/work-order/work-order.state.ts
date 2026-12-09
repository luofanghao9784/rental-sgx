import { formatShanghaiDate } from '@sgx/domain-rules/clock';
import { compareMoney, toMoneyStr } from '@sgx/domain-rules/money';
import { DomainHttpException } from '../common/http-envelope';

export type WorkOrderStatus = 'PENDING_ACCEPTANCE' | 'IN_PROGRESS' | 'COMPLETED';
export type WorkOrderAction = 'ACCEPT' | 'JUDGE' | 'COMPLETE';
export type WorkOrderResponsibility = 'TENANT_LIABILITY' | 'LANDLORD_LIABILITY';

const REQUIRED_STATUS: Record<WorkOrderAction, WorkOrderStatus> = { ACCEPT: 'PENDING_ACCEPTANCE', JUDGE: 'IN_PROGRESS', COMPLETE: 'IN_PROGRESS' };
const ACTION_LABEL: Record<WorkOrderAction, string> = { ACCEPT: '受理', JUDGE: '责任判定', COMPLETE: '完工' };

/** RQ-010 §5.2：三态闭环，任一非法流转均 409 CONFLICT（终态不可逆）。 */
export function assertWorkOrderTransition(current: WorkOrderStatus, action: WorkOrderAction): void {
  if (current !== REQUIRED_STATUS[action]) {
    throw new DomainHttpException(409, 'CONFLICT', `工单当前状态不可${ACTION_LABEL[action]}，请刷新后重试`);
  }
}

export function assertJudgementAllowed(current: WorkOrderStatus): void {
  assertWorkOrderTransition(current, 'JUDGE');
}

/** 完结前置：必须已判定责任方（RQ-010 §5.2），否则 400 RESPONSIBILITY_REQUIRED。 */
export function assertWorkOrderCompletable(current: WorkOrderStatus, responsibilityType: WorkOrderResponsibility | null): void {
  assertWorkOrderTransition(current, 'COMPLETE');
  if (responsibilityType === null) throw new DomainHttpException(400, 'RESPONSIBILITY_REQUIRED', '完结前必须先完成责任方判定');
}

/** 维修费金额仅业务记录：Decimal(14,2) ROUND_HALF_UP 收敛，负数/非法 400 INVALID_AMOUNT。 */
export function normalizeRepairFeeAmount(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  let normalized: string;
  try {
    normalized = toMoneyStr(value);
  } catch {
    throw new DomainHttpException(400, 'INVALID_AMOUNT', '维修费金额不合法，必须为 Decimal(14,2) 非负金额');
  }
  if (compareMoney(normalized, '0') < 0) throw new DomainHttpException(400, 'INVALID_AMOUNT', '维修费金额不合法，必须为 Decimal(14,2) 非负金额');
  return normalized;
}

/** 工单编号：WO-yyyyMMdd（Asia/Shanghai 自然日）-8 位大写十六进制；格式为实现约定，非已签字业务规则。 */
export function formatWorkOrderNo(now: Date, randomHex: string): string {
  return `WO-${formatShanghaiDate(now).replace(/-/g, '')}-${randomHex.toUpperCase()}`;
}

export interface JudgementSnapshot {
  readonly responsibilityType: WorkOrderResponsibility;
  readonly responsibilityReason: string;
  readonly repairFeeAmount: string | null;
}

/** RQ-010 §5.2：已判定工单以「责任方 + 原因 + 维修费」三元组判重，一致视为幂等快照，不一致 409 CONFLICT。 */
export function assertJudgementConsistent(existing: JudgementSnapshot, next: JudgementSnapshot): void {
  if (
    existing.responsibilityType !== next.responsibilityType ||
    existing.responsibilityReason !== next.responsibilityReason ||
    existing.repairFeeAmount !== next.repairFeeAmount
  ) {
    throw new DomainHttpException(409, 'CONFLICT', '责任方判定已存在且与本次判定不一致，不可改判');
  }
}
