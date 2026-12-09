import { describe, expect, it } from 'vitest';
import { DomainHttpException } from '../../src/common/http-envelope';
import {
  CHECKOUT_APPROVAL_NODES, DEFAULT_CHECKOUT_REJECTION_STRATEGY, approvalNodeDefinition,
  assertApprovalPermission, buildApprovalNodeRows, planApprovalAction, type PlanCheckoutApprovalInput,
} from '../../src/checkout/checkout-approval';
const expectDomainError = (run: () => unknown, status: number, code: string): void => {
  try { run(); } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    const domainError = error as DomainHttpException;
    expect(domainError.getStatus()).toBe(status);
    expect(domainError.errorCode).toBe(code);
    return;
  }
  throw new Error('预期抛出 DomainHttpException，但调用成功返回');
};
const action = (overrides: Partial<PlanCheckoutApprovalInput> = {}): PlanCheckoutApprovalInput => ({
  status: 'IN_APPROVAL', currentApprovalNode: 1, nodeStatus: 'PENDING', action: 'APPROVE',
  roles: ['LEASING'], ...overrides,
});
describe('四级固定审批链节点模型（纯规则）', () => {
  it('节点顺序、角色与权限码固定且默认驳回策略为回退上一节点', () => {
    expect(CHECKOUT_APPROVAL_NODES.map((node) => ({ nodeOrder: node.nodeOrder, roleCode: node.roleCode, permissionCode: node.permissionCode }))).toEqual([
      { nodeOrder: 1, roleCode: 'LEASING', permissionCode: 'checkout:approve:node1' },
      { nodeOrder: 2, roleCode: 'BUSINESS_MANAGER', permissionCode: 'checkout:approve:node2' },
      { nodeOrder: 3, roleCode: 'REGIONAL_MANAGER', permissionCode: 'checkout:approve:node3' },
      { nodeOrder: 4, roleCode: 'FINANCE', permissionCode: 'checkout:approve:node4' },
    ]);
    expect(DEFAULT_CHECKOUT_REJECTION_STRATEGY).toBe('PREVIOUS_NODE');
    expect(approvalNodeDefinition(3)).toEqual({ nodeOrder: 3, roleCode: 'REGIONAL_MANAGER', permissionCode: 'checkout:approve:node3' });
    void expectDomainError(() => approvalNodeDefinition(5), 409, 'CONFLICT');
  });
  it('结算后初始化 4 个待审节点行', () => {
    expect(buildApprovalNodeRows('checkout-1', 'project-1')).toEqual([
      { checkoutId: 'checkout-1', projectId: 'project-1', nodeOrder: 1, roleCode: 'LEASING', status: 'PENDING', version: 0 },
      { checkoutId: 'checkout-1', projectId: 'project-1', nodeOrder: 2, roleCode: 'BUSINESS_MANAGER', status: 'PENDING', version: 0 },
      { checkoutId: 'checkout-1', projectId: 'project-1', nodeOrder: 3, roleCode: 'REGIONAL_MANAGER', status: 'PENDING', version: 0 },
      { checkoutId: 'checkout-1', projectId: 'project-1', nodeOrder: 4, roleCode: 'FINANCE', status: 'PENDING', version: 0 },
    ]);
  });
});
describe('审批权限按当前节点判定', () => {
  it('各节点仅对应角色可签批，越权返回 APPROVAL_NOT_CURRENT_NODE', () => {
    expect(assertApprovalPermission(1, ['LEASING']).roleCode).toBe('LEASING');
    expect(assertApprovalPermission(2, ['BUSINESS_MANAGER']).roleCode).toBe('BUSINESS_MANAGER');
    expect(assertApprovalPermission(3, ['REGIONAL_MANAGER']).roleCode).toBe('REGIONAL_MANAGER');
    expect(assertApprovalPermission(4, ['FINANCE']).roleCode).toBe('FINANCE');
    void expectDomainError(() => assertApprovalPermission(1, ['FINANCE']), 403, 'APPROVAL_NOT_CURRENT_NODE');
    void expectDomainError(() => assertApprovalPermission(2, ['LEASING']), 403, 'APPROVAL_NOT_CURRENT_NODE');
    void expectDomainError(() => assertApprovalPermission(1, ['LEASING', 'FINANCE']), 403, 'APPROVAL_NOT_CURRENT_NODE');
  });
});
describe('签批动作计划（纯规则）', () => {
  it('前三个节点通过后推进到下一节点，第四节点通过后置 APPROVED', () => {
    expect(planApprovalAction(action({ currentApprovalNode: 1 }))).toEqual({
      nodeOrder: 1, roleCode: 'LEASING', nodeDecision: 'APPROVED', checkoutStatus: 'IN_APPROVAL',
      nextCurrentApprovalNode: 2, resetNodeOrder: null, resetRejectedFromNodeOrder: null, auditAction: 'checkout:approve',
    });
    expect(planApprovalAction(action({ currentApprovalNode: 3, roles: ['REGIONAL_MANAGER'] })).nextCurrentApprovalNode).toBe(4);
    expect(planApprovalAction(action({ currentApprovalNode: 4, roles: ['FINANCE'] }))).toEqual({
      nodeOrder: 4, roleCode: 'FINANCE', nodeDecision: 'APPROVED', checkoutStatus: 'APPROVED',
      nextCurrentApprovalNode: 4, resetNodeOrder: null, resetRejectedFromNodeOrder: null, auditAction: 'checkout:approve',
    });
  });
  it('重复签批返回 APPROVAL_ALREADY_SIGNED，非审批中状态返回 CONFLICT', () => {
    void expectDomainError(() => planApprovalAction(action({ nodeStatus: 'APPROVED' })), 409, 'APPROVAL_ALREADY_SIGNED');
    for (const status of ['APPLIED', 'INSPECTED', 'APPROVED', 'REJECTED', 'REFUNDED', 'CLOSED']) {
      void expectDomainError(() => planApprovalAction(action({ status })), 409, 'CONFLICT');
    }
  });
  it('驳回必须填原因，默认回退上一节点并重置待审', () => {
    void expectDomainError(() => planApprovalAction(action({ action: 'REJECT', currentApprovalNode: 3, roles: ['REGIONAL_MANAGER'] })), 400, 'APPROVAL_REASON_REQUIRED');
    void expectDomainError(() => planApprovalAction(action({ action: 'REJECT', currentApprovalNode: 3, roles: ['REGIONAL_MANAGER'], comment: '   ' })), 400, 'APPROVAL_REASON_REQUIRED');
    expect(planApprovalAction(action({ action: 'REJECT', currentApprovalNode: 3, roles: ['REGIONAL_MANAGER'], comment: '测试-勿用-材料不齐' }))).toEqual({
      nodeOrder: 3, roleCode: 'REGIONAL_MANAGER', nodeDecision: 'REJECTED', checkoutStatus: 'REJECTED',
      nextCurrentApprovalNode: 2, resetNodeOrder: 2, resetRejectedFromNodeOrder: null, auditAction: 'checkout:reject',
    });
    expect(planApprovalAction(action({ action: 'REJECT', comment: '测试-勿用-不通过' }))).toEqual({
      nodeOrder: 1, roleCode: 'LEASING', nodeDecision: 'REJECTED', checkoutStatus: 'REJECTED',
      nextCurrentApprovalNode: 1, resetNodeOrder: null, resetRejectedFromNodeOrder: null, auditAction: 'checkout:reject',
    });
    expect(planApprovalAction(action({ action: 'REJECT', currentApprovalNode: 3, roles: ['REGIONAL_MANAGER'], comment: '测试-勿用-不通过', strategy: 'STAY_AT_NODE' })).nextCurrentApprovalNode).toBe(3);
  });
  it('重新提交由结算角色发起且必须填原因，重置被驳回节点', () => {
    const resubmit = (overrides: Partial<PlanCheckoutApprovalInput> = {}) => action({ action: 'RESUBMIT', status: 'REJECTED', nodeStatus: 'REJECTED', roles: ['LEASING'], comment: '测试-勿用-已补充材料', ...overrides });
    expect(planApprovalAction(resubmit({ currentApprovalNode: 2 }))).toEqual({
      nodeOrder: 2, roleCode: 'BUSINESS_MANAGER', nodeDecision: null, checkoutStatus: 'IN_APPROVAL',
      nextCurrentApprovalNode: 2, resetNodeOrder: null, resetRejectedFromNodeOrder: 2, auditAction: 'checkout:resubmit',
    });
    void expectDomainError(() => planApprovalAction(resubmit({ comment: undefined })), 400, 'APPROVAL_REASON_REQUIRED');
    void expectDomainError(() => planApprovalAction(resubmit({ status: 'IN_APPROVAL' })), 409, 'CONFLICT');
    void expectDomainError(() => planApprovalAction(resubmit({ roles: ['BUSINESS_MANAGER'] })), 403, 'APPROVAL_NOT_CURRENT_NODE');
  });
});
