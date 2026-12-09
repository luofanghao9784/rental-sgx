import type { TenantQualificationStage } from '@prisma/client';
import { DomainHttpException } from '../common/http-envelope';

/** 审核节点：初审 INITIAL、终审 FINAL，与 TenantReviewStage 枚举一一对应。 */
export type TenantReviewStage = 'INITIAL' | 'FINAL';
/** 审核结论：通过 PASS、驳回 REJECT，与 ReviewConclusion 枚举一一对应。 */
export type ReviewConclusion = 'PASS' | 'REJECT';

/** 审核意见上限，与前端输入契约保持一致（§6.1）。 */
export const REVIEW_OPINION_MAX_LENGTH = 500;

const REVIEW_STAGE_LABEL: Readonly<Record<TenantReviewStage, string>> = {
  INITIAL: '初审',
  FINAL: '终审',
};

/**
 * RQ-005 §5.3 两级审核状态机：只允许四条合法迁移。
 * 返回 null 表示当前阶段与审核节点不匹配（跳级、重复审核、终态再审），由调用方映射为 409 REVIEW_ORDER_INVALID。
 */
export function nextTenantStage(
  currentStage: TenantQualificationStage,
  reviewStage: TenantReviewStage,
  conclusion: ReviewConclusion,
): TenantQualificationStage | null {
  if (reviewStage === 'INITIAL') {
    if (currentStage !== 'PENDING_INITIAL') return null;
    return conclusion === 'PASS' ? 'PENDING_FINAL' : 'REJECTED';
  }
  if (currentStage !== 'PENDING_FINAL') return null;
  return conclusion === 'PASS' ? 'APPROVED' : 'REJECTED';
}

/** 严格顺序校验：跳过初审直接终审、重复初审、对 APPROVED/REJECTED 再审统一 409 REVIEW_ORDER_INVALID 且零写入。 */
export function assertReviewOrder(currentStage: TenantQualificationStage, reviewStage: TenantReviewStage): void {
  if (nextTenantStage(currentStage, reviewStage, 'PASS') !== null) return;
  throw new DomainHttpException(
    409,
    'REVIEW_ORDER_INVALID',
    `当前阶段不允许${REVIEW_STAGE_LABEL[reviewStage]}，请按 PENDING_INITIAL → PENDING_FINAL → APPROVED/REJECTED 顺序操作`,
  );
}

/**
 * 审核意见规则：PASS 可省略（落库空串）；REJECT 必须填写非空原因（产品拍板：无原因 400 VALIDATION_ERROR）。
 * 返回 trim 后的意见，供 TenantReviewRecord.opinion 落库。
 */
export function assertReviewOpinion(
  reviewStage: TenantReviewStage,
  conclusion: ReviewConclusion,
  opinion: string | undefined,
): string {
  const normalized = (opinion ?? '').trim();
  if (normalized.length > REVIEW_OPINION_MAX_LENGTH) {
    throw new DomainHttpException(400, 'VALIDATION_ERROR', `审核意见不能超过 ${REVIEW_OPINION_MAX_LENGTH} 个字符`);
  }
  if (conclusion === 'REJECT' && normalized.length === 0) {
    throw new DomainHttpException(400, 'VALIDATION_ERROR', `${REVIEW_STAGE_LABEL[reviewStage]}驳回必须填写审核意见`);
  }
  return normalized;
}
