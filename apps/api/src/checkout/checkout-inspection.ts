/** RQ-011 §4.2/§6.1：退租验房与重新验房的纯规则编排（金额、版本、锁定与截止日），不触库。 */
import { DEFAULT_REFUND_DEADLINE_DAYS } from '@sgx/domain-rules/checkout-settlement';
import { addDaysIso } from '@sgx/domain-rules/leasing-rules';
import { addMoney, toMoneyStr } from '@sgx/domain-rules/money';
import { DomainHttpException } from '../common/http-envelope';
import type { CheckoutInspectionInput } from './checkout.schemas';

const MONEY_PATTERN = /^\d{1,12}(?:\.\d{1,2})?$/;
const INSPECTABLE_STATUSES: readonly string[] = ['APPLIED', 'INSPECTED'];

export interface NormalizedInspectionItem {
  handoverItemId: string | null; itemName: string; isIntact: boolean;
  damageAmount: string; evidenceFileId: string | null; remark: string | null;
}

export interface ValidatedInspectionInput { meterReading: string; items: NormalizedInspectionItem[]; damageTotal: string; }

export type CheckoutInspectionAction = 'checkout:inspect' | 'checkout:reinspect';

export interface InspectionPlan { inspectionVersion: number; isReinspection: boolean; auditAction: CheckoutInspectionAction; }

/** 金额只接受非负、最多两位小数的 Decimal 字符串，禁止浮点。 */
export function normalizeInspectionAmount(raw: string, label: string): string {
  const value = String(raw ?? '').trim();
  if (!MONEY_PATTERN.test(value)) throw new DomainHttpException(400, 'INVALID_AMOUNT', label + '金额格式不合法');
  return toMoneyStr(value);
}

/** 校验验房读数与逐项清单，返回规范化金额与损坏赔付合计。 */
export function validateInspectionInput(input: CheckoutInspectionInput): ValidatedInspectionInput {
  if (input.meterReading === undefined || input.meterReading.trim() === '') {
    throw new DomainHttpException(400, 'METER_READING_REQUIRED', '验房电表读数必填');
  }
  const meterReading = normalizeInspectionAmount(input.meterReading, '电表读数');
  if (input.items.length === 0) throw new DomainHttpException(400, 'INSPECTION_INCOMPLETE', '验房清单不能为空');
  let damageTotal = '0.00';
  const items = input.items.map((item) => {
    const damageAmount = normalizeInspectionAmount(item.damageAmount, '损坏赔付');
    damageTotal = addMoney(damageTotal, damageAmount);
    return { handoverItemId: item.handoverItemId ?? null, itemName: item.itemName, isIntact: item.isIntact,
      damageAmount, evidenceFileId: item.evidenceFileId ?? null, remark: item.remark ?? null };
  });
  return { meterReading, items, damageTotal };
}

/** 只有审批开始前（APPLIED/INSPECTED）可验房或重验；重验必须填原因且版本递增。 */
export function computeInspectionPlan(params: {
  status: string;
  latestInspectionVersion: number | null;
  reinspectReason?: string;
}): InspectionPlan {
  if (!INSPECTABLE_STATUSES.includes(params.status)) {
    throw new DomainHttpException(409, 'INSPECTION_LOCKED', '审批已开始或退租单当前状态不允许验房');
  }
  const isReinspection = params.latestInspectionVersion !== null;
  if (isReinspection && (params.reinspectReason ?? '').trim() === '') {
    throw new DomainHttpException(400, 'INSPECTION_REASON_REQUIRED', '重新验房必须填写原因');
  }
  return {
    inspectionVersion: (params.latestInspectionVersion ?? 0) + 1,
    isReinspection,
    auditAction: isReinspection ? 'checkout:reinspect' : 'checkout:inspect',
  };
}

/** 退款截止日 = 验房日 +7 天（RQ-011 §4.1）。 */
export function computeInspectionRefundDeadline(inspectedDate: string): string {
  return addDaysIso(inspectedDate, DEFAULT_REFUND_DEADLINE_DAYS);
}
