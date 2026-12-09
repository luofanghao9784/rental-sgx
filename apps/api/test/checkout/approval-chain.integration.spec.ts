import { randomUUID } from 'node:crypto';
import { maskName } from '@sgx/domain-rules/masking';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  startCheckoutInspectionContext,
  type CheckoutInspectionContext,
  type CheckoutInspectionSeed,
  type Envelope,
} from './helpers/checkout-inspection-context';
interface ApprovalPayload {
  checkoutId: string; action: string; nodeOrder: number; nodeStatus: string | null;
  checkoutStatus: string; currentApprovalNode: number; version: number;
}
const approvalUrl = (checkoutId: string) => '/api/v1/checkouts/' + checkoutId + '/approvals';
const writeHeaders = () => ({ 'idempotency-key': '测试-勿用-idem-approve-' + randomUUID() });
const approvalBody = (action: 'APPROVE' | 'REJECT' | 'RESUBMIT', expectedVersion: number, comment?: string) => ({
  action, expectedVersion, ...(comment === undefined ? {} : { comment }),
});
const dataOf = <T>(body: Envelope): T => (body as { data: T }).data;
const errorOf = (body: Envelope) => (body as { error: { code: string; message: string } }).error;
let ctx: CheckoutInspectionContext;
let seed: CheckoutInspectionSeed;
beforeAll(async () => { ctx = await startCheckoutInspectionContext('approval'); });
afterAll(async () => { await ctx.dispose(); });
beforeEach(async () => { ctx.clock.reset(); seed = await ctx.seed(); });
const approve = async (token: string, version: number, expected: number, header = writeHeaders()) => {
  const res = await ctx.req('POST', approvalUrl(seed.lockedCheckoutId), { token, body: approvalBody('APPROVE', version, '测试-勿用-同意'), headers: header });
  expect(res.status).toBe(200);
  expect(dataOf<ApprovalPayload>(res.body).version).toBe(expected);
};
describe('四级审批链签批接口（真 PG 集成）', () => {
  it('AC-3：LEASING→BM→RM→FINANCE 顺序签批留痕并把退租单置为 APPROVED', async () => {
    const leasing = await ctx.createAndLogin(['LEASING'], [seed.projectId]);
    const business = await ctx.createAndLogin(['BUSINESS_MANAGER'], [seed.projectId]);
    const regional = await ctx.createAndLogin(['REGIONAL_MANAGER'], [seed.projectId]);
    const finance = await ctx.createAndLogin(['FINANCE'], [seed.projectId]);
    const steps = [
      { token: leasing, node: 1, version: 1 },
      { token: business, node: 2, version: 2 },
      { token: regional, node: 3, version: 3 },
      { token: finance, node: 4, version: 4 },
    ];
    for (const step of steps) {
      const res = await ctx.req('POST', approvalUrl(seed.lockedCheckoutId), {
        token: step.token, body: approvalBody('APPROVE', step.version - 1, '测试-勿用-同意-节点' + step.node), headers: writeHeaders(),
      });
      expect(res.status).toBe(200);
      const payload = dataOf<ApprovalPayload>(res.body);
      expect(payload).toEqual({
        checkoutId: seed.lockedCheckoutId, action: 'APPROVE', nodeOrder: step.node, nodeStatus: 'APPROVED',
        checkoutStatus: step.node === 4 ? 'APPROVED' : 'IN_APPROVAL',
        currentApprovalNode: step.node === 4 ? 4 : step.node + 1, version: step.version,
      });
    }
    const nodes = await ctx.prisma.checkoutApprovalNode.findMany({ where: { checkoutId: seed.lockedCheckoutId }, orderBy: { nodeOrder: 'asc' } });
    expect(nodes.map((node) => node.status)).toEqual(['APPROVED', 'APPROVED', 'APPROVED', 'APPROVED']);
    expect(nodes.map((node) => node.comment)).toEqual(['测试-勿用-同意-节点1', '测试-勿用-同意-节点2', '测试-勿用-同意-节点3', '测试-勿用-同意-节点4']);
    for (const node of nodes) {
      expect(node.version).toBe(1);
      expect(node.actedAt).not.toBeNull();
      expect(node.actorId).not.toBeNull();
      expect(node.actorNameMasked).toBe(maskName(node.actorId ?? ''));
    }
    const order = await ctx.prisma.checkoutOrder.findUniqueOrThrow({ where: { id: seed.lockedCheckoutId } });
    expect(order.status).toBe('APPROVED');
    expect(order.currentApprovalNode).toBe(4);
    expect(order.version).toBe(4);
    const logs = await ctx.prisma.checkoutApprovalLog.findMany({ where: { checkoutId: seed.lockedCheckoutId }, orderBy: { nodeOrder: 'asc' } });
    expect(logs.map((log) => log.nodeOrder)).toEqual([1, 2, 3, 4]);
    expect(logs.map((log) => log.action)).toEqual(['APPROVE', 'APPROVE', 'APPROVE', 'APPROVE']);
    for (const log of logs) {
      expect(log.comment).toBe('测试-勿用-同意-节点' + log.nodeOrder);
      expect(log.actorNameMasked).toBe(maskName(log.actorId));
    }
    const audits = await ctx.prisma.auditLog.findMany({ where: { actionCode: 'checkout:approve', resourceId: seed.lockedCheckoutId }, orderBy: { seqNo: 'asc' } });
    expect(audits.length).toBe(4);
    expect(audits[0].beforeSnapshot).toEqual({ status: 'IN_APPROVAL', currentApprovalNode: 1, nodeStatus: 'PENDING', version: 0 });
    expect(audits[0].afterSnapshot).toEqual({
      status: 'IN_APPROVAL', currentApprovalNode: 2, nodeOrder: 1, nodeStatus: 'APPROVED', resetNodeOrder: null, comment: '测试-勿用-同意-节点1',
    });
    expect(audits[3].afterSnapshot).toEqual({
      status: 'APPROVED', currentApprovalNode: 4, nodeOrder: 4, nodeStatus: 'APPROVED', resetNodeOrder: null, comment: '测试-勿用-同意-节点4',
    });
    expect(audits[0].amountBefore).toBeNull();
    expect(audits[0].amountAfter).toBeNull();
  });
  it('越权或乱序签批统一 403 APPROVAL_NOT_CURRENT_NODE 且不推进', async () => {
    const leasing = await ctx.createAndLogin(['LEASING'], [seed.projectId]);
    const business = await ctx.createAndLogin(['BUSINESS_MANAGER'], [seed.projectId]);
    const finance = await ctx.createAndLogin(['FINANCE'], [seed.projectId]);
    const businessAtNode1 = await ctx.req('POST', approvalUrl(seed.lockedCheckoutId), { token: business, body: approvalBody('APPROVE', 0), headers: writeHeaders() });
    expect(businessAtNode1.status).toBe(403);
    expect(errorOf(businessAtNode1.body).code).toBe('APPROVAL_NOT_CURRENT_NODE');
    const financeAtNode1 = await ctx.req('POST', approvalUrl(seed.lockedCheckoutId), { token: finance, body: approvalBody('APPROVE', 0), headers: writeHeaders() });
    expect(financeAtNode1.status).toBe(403);
    expect(errorOf(financeAtNode1.body).code).toBe('APPROVAL_NOT_CURRENT_NODE');
    await approve(leasing, 0, 1);
    const leasingAtNode2 = await ctx.req('POST', approvalUrl(seed.lockedCheckoutId), { token: leasing, body: approvalBody('APPROVE', 1), headers: writeHeaders() });
    expect(leasingAtNode2.status).toBe(403);
    expect(errorOf(leasingAtNode2.body).code).toBe('APPROVAL_NOT_CURRENT_NODE');
    const nodes = await ctx.prisma.checkoutApprovalNode.findMany({ where: { checkoutId: seed.lockedCheckoutId }, orderBy: { nodeOrder: 'asc' } });
    expect(nodes.map((node) => node.status)).toEqual(['APPROVED', 'PENDING', 'PENDING', 'PENDING']);
    const order = await ctx.prisma.checkoutOrder.findUniqueOrThrow({ where: { id: seed.lockedCheckoutId } });
    expect(order.version).toBe(1);
    expect(order.currentApprovalNode).toBe(2);
  });
  it('无原因驳回 400，有原因驳回回退上一节点留痕，重新提交后恢复审批链', async () => {
    const leasing = await ctx.createAndLogin(['LEASING'], [seed.projectId]);
    const business = await ctx.createAndLogin(['BUSINESS_MANAGER'], [seed.projectId]);
    await approve(leasing, 0, 1);
    const noReason = await ctx.req('POST', approvalUrl(seed.lockedCheckoutId), { token: business, body: approvalBody('REJECT', 1), headers: writeHeaders() });
    expect(noReason.status).toBe(400);
    expect(errorOf(noReason.body).code).toBe('APPROVAL_REASON_REQUIRED');
    const rejected = await ctx.req('POST', approvalUrl(seed.lockedCheckoutId), { token: business, body: approvalBody('REJECT', 1, '测试-勿用-材料不足'), headers: writeHeaders() });
    expect(rejected.status).toBe(200);
    expect(dataOf<ApprovalPayload>(rejected.body)).toEqual({
      checkoutId: seed.lockedCheckoutId, action: 'REJECT', nodeOrder: 2, nodeStatus: 'REJECTED',
      checkoutStatus: 'REJECTED', currentApprovalNode: 1, version: 2,
    });
    let nodes = await ctx.prisma.checkoutApprovalNode.findMany({ where: { checkoutId: seed.lockedCheckoutId }, orderBy: { nodeOrder: 'asc' } });
    expect(nodes.map((node) => node.status)).toEqual(['PENDING', 'REJECTED', 'PENDING', 'PENDING']);
    expect(nodes[0].actorId).toBeNull();
    expect(nodes[1].comment).toBe('测试-勿用-材料不足');
    const rejectAudit = await ctx.prisma.auditLog.findFirst({ where: { actionCode: 'checkout:reject', resourceId: seed.lockedCheckoutId } });
    expect(rejectAudit?.afterSnapshot).toEqual({
      status: 'REJECTED', currentApprovalNode: 1, nodeOrder: 2, nodeStatus: 'REJECTED', resetNodeOrder: 1, comment: '测试-勿用-材料不足',
    });
    const businessResubmit = await ctx.req('POST', approvalUrl(seed.lockedCheckoutId), { token: business, body: approvalBody('RESUBMIT', 2, '测试-勿用-重新提交'), headers: writeHeaders() });
    expect(businessResubmit.status).toBe(403);
    expect(errorOf(businessResubmit.body).code).toBe('APPROVAL_NOT_CURRENT_NODE');
    const noReasonResubmit = await ctx.req('POST', approvalUrl(seed.lockedCheckoutId), { token: leasing, body: approvalBody('RESUBMIT', 2), headers: writeHeaders() });
    expect(noReasonResubmit.status).toBe(400);
    expect(errorOf(noReasonResubmit.body).code).toBe('APPROVAL_REASON_REQUIRED');
    const resubmit = await ctx.req('POST', approvalUrl(seed.lockedCheckoutId), { token: leasing, body: approvalBody('RESUBMIT', 2, '测试-勿用-补正后重交'), headers: writeHeaders() });
    expect(resubmit.status).toBe(200);
    expect(dataOf<ApprovalPayload>(resubmit.body)).toEqual({
      checkoutId: seed.lockedCheckoutId, action: 'RESUBMIT', nodeOrder: 1, nodeStatus: null,
      checkoutStatus: 'IN_APPROVAL', currentApprovalNode: 1, version: 3,
    });
    nodes = await ctx.prisma.checkoutApprovalNode.findMany({ where: { checkoutId: seed.lockedCheckoutId }, orderBy: { nodeOrder: 'asc' } });
    expect(nodes.map((node) => node.status)).toEqual(['PENDING', 'PENDING', 'PENDING', 'PENDING']);
    await approve(leasing, 3, 4);
    await approve(business, 4, 5);
    const reopened = await ctx.prisma.checkoutOrder.findUniqueOrThrow({ where: { id: seed.lockedCheckoutId } });
    expect(reopened.status).toBe('IN_APPROVAL');
    expect(reopened.currentApprovalNode).toBe(3);
    expect(reopened.version).toBe(5);
    const resubmitAudit = await ctx.prisma.auditLog.findFirst({ where: { actionCode: 'checkout:resubmit', resourceId: seed.lockedCheckoutId } });
    expect(resubmitAudit?.beforeSnapshot).toEqual({ status: 'REJECTED', currentApprovalNode: 1, nodeStatus: 'PENDING', version: 2 });
  });
  it('重复签批已签节点 409 APPROVAL_ALREADY_SIGNED', async () => {
    const leasing = await ctx.createAndLogin(['LEASING'], [seed.projectId]);
    await ctx.prisma.checkoutApprovalNode.updateMany({ where: { checkoutId: seed.lockedCheckoutId, nodeOrder: 1 }, data: { status: 'APPROVED' } });
    const res = await ctx.req('POST', approvalUrl(seed.lockedCheckoutId), { token: leasing, body: approvalBody('APPROVE', 0), headers: writeHeaders() });
    expect(res.status).toBe(409);
    expect(errorOf(res.body).code).toBe('APPROVAL_ALREADY_SIGNED');
    const order = await ctx.prisma.checkoutOrder.findUniqueOrThrow({ where: { id: seed.lockedCheckoutId } });
    expect(order.version).toBe(0);
  });
  it('幂等重放、同键异载荷、版本冲突与跨项目 403 同构', async () => {
    const leasing = await ctx.createAndLogin(['LEASING'], [seed.projectId]);
    const business = await ctx.createAndLogin(['BUSINESS_MANAGER'], [seed.projectId]);
    const headers = writeHeaders();
    const first = await ctx.req('POST', approvalUrl(seed.lockedCheckoutId), { token: leasing, body: approvalBody('APPROVE', 0, '测试-勿用-同意'), headers });
    expect(first.status).toBe(200);
    const replay = await ctx.req('POST', approvalUrl(seed.lockedCheckoutId), { token: leasing, body: approvalBody('APPROVE', 0, '测试-勿用-同意'), headers });
    expect(replay.status).toBe(200);
    expect(dataOf<ApprovalPayload>(replay.body)).toEqual(dataOf<ApprovalPayload>(first.body));
    expect(await ctx.prisma.checkoutApprovalLog.count({ where: { checkoutId: seed.lockedCheckoutId } })).toBe(1);
    const conflict = await ctx.req('POST', approvalUrl(seed.lockedCheckoutId), { token: leasing, body: approvalBody('APPROVE', 0, '测试-勿用-异载荷'), headers });
    expect(conflict.status).toBe(409);
    expect(errorOf(conflict.body).code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    const stale = await ctx.req('POST', approvalUrl(seed.lockedCheckoutId), { token: business, body: approvalBody('APPROVE', 0), headers: writeHeaders() });
    expect(stale.status).toBe(409);
    expect(errorOf(stale.body).code).toBe('VERSION_CONFLICT');
    const missingKey = await ctx.req('POST', approvalUrl(seed.lockedCheckoutId), { token: business, body: approvalBody('APPROVE', 1) });
    expect(missingKey.status).toBe(400);
    expect(errorOf(missingKey.body).code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const cross = await ctx.req('POST', approvalUrl(seed.crossProjectCheckoutId), { token: leasing, body: approvalBody('APPROVE', 0), headers: writeHeaders() });
    const missing = await ctx.req('POST', approvalUrl(randomUUID()), { token: leasing, body: approvalBody('APPROVE', 0), headers: writeHeaders() });
    expect(cross.status).toBe(403);
    expect(missing.status).toBe(403);
    expect(errorOf(cross.body)).toEqual(errorOf(missing.body));
    const onApplied = await ctx.req('POST', approvalUrl(seed.checkoutId), { token: leasing, body: approvalBody('APPROVE', 0), headers: writeHeaders() });
    expect(onApplied.status).toBe(409);
    expect(errorOf(onApplied.body).code).toBe('CONFLICT');
    const anonymous = await ctx.req('POST', approvalUrl(seed.lockedCheckoutId), { body: approvalBody('APPROVE', 2), headers: writeHeaders() });
    expect(anonymous.status).toBe(401);
    expect((anonymous.body as { data?: unknown }).data).toBeUndefined();
  });
});