/** RQ-011 §4/§5.2/§6.1：固定四级审批链的纯规则编排（节点、权限、通过/驳回/重提计划），不触库。 */
import type { InternalRoleCode } from '@prisma/client';
import { evaluatePermission } from '../auth/permission-matrix';
import { DomainHttpException } from '../common/http-envelope';

export const MAX_CHECKOUT_APPROVAL_NODE = 4;
export type CheckoutRejectionStrategy = 'PREVIOUS_NODE' | 'STAY_AT_NODE';
/** TBD-RQ011-04 未拍板前默认驳回回退上一节点；保留 STAY_AT_NODE 可配置开关常量。 */
export const DEFAULT_CHECKOUT_REJECTION_STRATEGY: CheckoutRejectionStrategy = 'PREVIOUS_NODE';
export const CHECKOUT_SETTLE_OPERATION = 'checkout:settle';

export interface CheckoutApprovalNodeDefinition {
  nodeOrder: number;
  roleCode: InternalRoleCode;
  permissionCode: string;
}

/** 固定审批链：LEASING → BUSINESS_MANAGER → REGIONAL_MANAGER → FINANCE（RQ-011 §3.2）。 */
export const CHECKOUT_APPROVAL_NODES: readonly CheckoutApprovalNodeDefinition[] = [
  { nodeOrder: 1, roleCode: 'LEASING', permissionCode: 'checkout:approve:node1' },
  { nodeOrder: 2, roleCode: 'BUSINESS_MANAGER', permissionCode: 'checkout:approve:node2' },
  { nodeOrder: 3, roleCode: 'REGIONAL_MANAGER', permissionCode: 'checkout:approve:node3' },
  { nodeOrder: 4, roleCode: 'FINANCE', permissionCode: 'checkout:approve:node4' },
];

export function approvalNodeDefinition(nodeOrder: number): CheckoutApprovalNodeDefinition {
  const definition = CHECKOUT_APPROVAL_NODES.find((node) => node.nodeOrder === nodeOrder);
  if (!definition) throw new DomainHttpException(409, 'CONFLICT', '退租单审批节点状态异常');
  return definition;
}

export interface CheckoutApprovalNodeRow {
  checkoutId: string;
  projectId: string;
  nodeOrder: number;
  roleCode: InternalRoleCode;
  status: 'PENDING';
  version: number;
}

/** 结算提交审批时同事务初始化的 4 个待审节点行（§5.2 IN_APPROVAL node1→4）。 */
export function buildApprovalNodeRows(checkoutId: string, projectId: string): CheckoutApprovalNodeRow[] {
  return CHECKOUT_APPROVAL_NODES.map((node) => ({
    checkoutId, projectId, nodeOrder: node.nodeOrder, roleCode: node.roleCode, status: 'PENDING' as const, version: 0,
  }));
}

/** 越权签批统一 403 APPROVAL_NOT_CURRENT_NODE（不泄露节点之外的信息）。 */
export function assertApprovalPermission(
  nodeOrder: number,
  roles: readonly InternalRoleCode[],
): CheckoutApprovalNodeDefinition {
  const definition = approvalNodeDefinition(nodeOrder);
  if (evaluatePermission(definition.permissionCode, roles) !== 'ALLOW') {
    throw new DomainHttpException(403, 'APPROVAL_NOT_CURRENT_NODE', '不是当前审批节点或该角色无权审批');
  }
  return definition;
}

export type CheckoutApprovalAction = 'APPROVE' | 'REJECT' | 'RESUBMIT';
export type CheckoutApprovalAuditAction = 'checkout:approve' | 'checkout:reject' | 'checkout:resubmit';

export interface CheckoutApprovalActionPlan {
  nodeOrder: number;
  roleCode: InternalRoleCode;
  nodeDecision: 'APPROVED' | 'REJECTED' | null;
  checkoutStatus: 'IN_APPROVAL' | 'APPROVED' | 'REJECTED';
  nextCurrentApprovalNode: number;
  resetNodeOrder: number | null;
  resetRejectedFromNodeOrder: number | null;
  auditAction: CheckoutApprovalAuditAction;
}

export interface PlanCheckoutApprovalInput {
  status: string;
  currentApprovalNode: number | null;
  nodeStatus: string;
  action: CheckoutApprovalAction;
  comment?: string;
  roles: readonly InternalRoleCode[];
  strategy?: CheckoutRejectionStrategy;
}

function requireCurrentNode(currentApprovalNode: number | null): number {
  if (!currentApprovalNode || currentApprovalNode < 1 || currentApprovalNode > MAX_CHECKOUT_APPROVAL_NODE) {
    throw new DomainHttpException(409, 'CONFLICT', '退租单审批节点状态异常');
  }
  return currentApprovalNode;
}

function requireReason(comment: string | undefined): string {
  const reason = (comment ?? '').trim();
  if (reason === '') throw new DomainHttpException(400, 'APPROVAL_REASON_REQUIRED', '驳回或重新提交必须填写原因');
  return reason;
}

/** 生成审批动作计划：先校验当前节点角色，再校验退租单状态与节点待审状态。 */
export function planApprovalAction(input: PlanCheckoutApprovalInput): CheckoutApprovalActionPlan {
  const nodeOrder = requireCurrentNode(input.currentApprovalNode);
  if (input.action === 'RESUBMIT') {
    const definition = approvalNodeDefinition(nodeOrder);
    if (evaluatePermission(CHECKOUT_SETTLE_OPERATION, input.roles) !== 'ALLOW') {
      throw new DomainHttpException(403, 'APPROVAL_NOT_CURRENT_NODE', '不是当前审批节点或该角色无权审批');
    }
    requireReason(input.comment);
    if (input.status !== 'REJECTED') throw new DomainHttpException(409, 'CONFLICT', '退租单当前状态不允许重新提交');
    return {
      nodeOrder, roleCode: definition.roleCode, nodeDecision: null, checkoutStatus: 'IN_APPROVAL',
      nextCurrentApprovalNode: nodeOrder, resetNodeOrder: null, resetRejectedFromNodeOrder: nodeOrder,
      auditAction: 'checkout:resubmit',
    };
  }
  const definition = assertApprovalPermission(nodeOrder, input.roles);
  if (input.status !== 'IN_APPROVAL') throw new DomainHttpException(409, 'CONFLICT', '退租单当前状态不允许审批');
  if (input.nodeStatus !== 'PENDING') {
    throw new DomainHttpException(409, 'APPROVAL_ALREADY_SIGNED', '当前审批节点已签批');
  }
  if (input.action === 'APPROVE') {
    const isLastNode = nodeOrder === MAX_CHECKOUT_APPROVAL_NODE;
    return {
      nodeOrder, roleCode: definition.roleCode, nodeDecision: 'APPROVED',
      checkoutStatus: isLastNode ? 'APPROVED' : 'IN_APPROVAL',
      nextCurrentApprovalNode: isLastNode ? nodeOrder : nodeOrder + 1,
      resetNodeOrder: null, resetRejectedFromNodeOrder: null, auditAction: 'checkout:approve',
    };
  }
  requireReason(input.comment);
  const strategy = input.strategy ?? DEFAULT_CHECKOUT_REJECTION_STRATEGY;
  const fallbackToPrevious = strategy === 'PREVIOUS_NODE' && nodeOrder > 1;
  return {
    nodeOrder, roleCode: definition.roleCode, nodeDecision: 'REJECTED', checkoutStatus: 'REJECTED',
    nextCurrentApprovalNode: fallbackToPrevious ? nodeOrder - 1 : nodeOrder,
    resetNodeOrder: fallbackToPrevious ? nodeOrder - 1 : null, resetRejectedFromNodeOrder: null,
    auditAction: 'checkout:reject',
  };
}
