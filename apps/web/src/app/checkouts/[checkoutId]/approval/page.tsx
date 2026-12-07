'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, CheckCircle2 } from 'lucide-react';
import {
  ApprovalNodePill,
  CheckoutStatusPill,
} from '@/components/prototype/checkout-state';
import {
  EmptyState,
  Field,
  Money,
  PageHeader,
  SectionCard,
  StatusPill,
} from '@/components/prototype/ui';
import { approveCheckout } from '@/prototype/checkout-actions';
import { roleName } from '@/prototype/role';
import { checkoutView } from '@/prototype/selectors';
import { usePrototypeState } from '@/prototype/store';

export default function CheckoutApprovalPage() {
  const params = useParams<{ checkoutId: string }>();
  const checkoutId = decodeURIComponent(params.checkoutId);
  const { dataset, today, role } = usePrototypeState();
  const [opinion, setOpinion] = useState('测试-勿用·同意');

  const checkout = dataset.checkouts.find((item) => item.id === checkoutId);

  if (!checkout) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader
          title="退租单不存在"
          badges={<StatusPill tone="danger">未找到</StatusPill>}
          actions={
            <Link href="/approvals" className="mw-btn mw-btn-outline">
              <ArrowLeft className="h-3.5 w-3.5" />
              返回审批中心
            </Link>
          }
        />
        <EmptyState title={`没有编号为 ${checkoutId} 的退租单`} description="从审批中心重新进入。" />
      </div>
    );
  }

  const view = checkoutView(dataset, checkout, today, role);
  const node = view.currentNode;
  const canAct = view.canAct && checkout.status === 'PENDING_APPROVAL';

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={`审批 · ${checkout.id}`}
        subtitle={`合同 ${checkout.contractId} · 房间 ${checkout.roomId} · 原因「${checkout.reason}」`}
        badges={
          <>
            <CheckoutStatusPill status={checkout.status} testId="approval-status" />
            <StatusPill tone="info">原型演示</StatusPill>
          </>
        }
        actions={
          <>
            <Link href={`/checkouts/${checkout.id}`} className="mw-btn mw-btn-outline">
              <ArrowLeft className="h-3.5 w-3.5" />
              退租单详情
            </Link>
            <Link href="/approvals" className="mw-btn mw-btn-outline">
              <ArrowLeft className="h-3.5 w-3.5" />
              返回审批中心
            </Link>
          </>
        }
      />

      <SectionCard title="当前节点" testId="approval-current-card">
        {node ? (
          <dl className="mb-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="节点序号">{node.node}</Field>
            <Field label="节点名称">
              <span data-testid="approval-current-name">{node.name}</span>
            </Field>
            <Field label="负责角色">{roleName(node.role)}</Field>
            <Field label="应退金额">
              <Money value={view.settlement?.refundable ?? '0.00'} testId="approval-refundable" />
            </Field>
          </dl>
        ) : (
          <p className="text-[12.5px] text-[#1b7a45]" data-testid="approval-all-done">
            四级审批已全部通过。
          </p>
        )}

        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-[11.5px] text-[#8b8fa3]">审批意见</span>
            <input
              value={opinion}
              onChange={(event) => setOpinion(event.target.value)}
              aria-label="审批意见"
              data-testid="approval-opinion"
              className="mw-input w-[240px]"
            />
          </label>
          <button
            type="button"
            disabled={!canAct}
            onClick={() => approveCheckout(checkout.id, opinion)}
            data-testid="approval-submit"
            className="mw-btn mw-btn-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            通过当前节点
          </button>
          {canAct ? null : (
            <span className="text-[12px] text-[#a92a2a]" data-testid="approval-locked">
              {node
                ? `当前节点「${node.name}」由${roleName(node.role)}执行，当前角色是「${roleName(role)}」，到 /login 切换。`
                : '没有待签节点。'}
            </span>
          )}
        </div>
      </SectionCard>

      <SectionCard title="审批链" testId="approval-chain-card">
        <div className="overflow-x-auto">
          <table className="mw-table" data-testid="approval-chain-table">
            <thead>
              <tr>
                <th>节点</th>
                <th>名称</th>
                <th>负责角色</th>
                <th>状态</th>
                <th>签字人</th>
                <th>日期</th>
                <th>意见</th>
              </tr>
            </thead>
            <tbody>
              {view.approvals.map((item) => (
                <tr key={item.node} data-testid={`approval-chain-node-${item.node}`}>
                  <td className="font-medium text-[#191b2e]">{item.node}</td>
                  <td className="text-[#4f5368]">{item.name}</td>
                  <td className="text-[#4f5368]">{roleName(item.role)}</td>
                  <td>
                    <ApprovalNodePill node={item} testId={`approval-chain-pill-${item.node}`} />
                  </td>
                  <td className="text-[#4f5368]">{item.actor ?? '—'}</td>
                  <td className="tabular-nums text-[#4f5368]">{item.at ?? '—'}</td>
                  <td className="text-[#4f5368]">{item.opinion ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-[12px] text-[#4f5368]">
          审批没走完不可退款：{view.refundBlockedReason ?? '审批已完成，可由财务核对退款。'}
        </p>
      </SectionCard>
    </div>
  );
}
