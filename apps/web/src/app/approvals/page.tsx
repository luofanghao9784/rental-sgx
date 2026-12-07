'use client';

import React, { useMemo } from 'react';
import Link from 'next/link';
import { ClipboardCheck } from 'lucide-react';
import {
  ApprovalNodePill,
  CheckoutStatusPill,
} from '@/components/prototype/checkout-state';
import { EmptyState, Money, PageHeader, StatCard, StatusPill } from '@/components/prototype/ui';
import { roleName } from '@/prototype/role';
import { checkoutView } from '@/prototype/selectors';
import { usePrototypeState } from '@/prototype/store';

export default function ApprovalCenterPage() {
  const { dataset, today, role } = usePrototypeState();

  const rows = useMemo(
    () =>
      dataset.checkouts.map((checkout) => ({
        checkout,
        view: checkoutView(dataset, checkout, today, role),
      })),
    [dataset, today, role],
  );

  const mine = rows.filter((row) => row.view.canAct);
  const pending = rows.filter((row) => row.checkout.status === 'PENDING_APPROVAL');

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="审批中心"
        subtitle="退租四级审批：租赁负责人验房 → 业务经理 → 分管 / 区域经理 → 财务核对退款；只有当前节点的角色能签。"
        badges={<StatusPill tone="info">原型演示</StatusPill>}
        actions={
          <Link href="/checkouts" className="mw-btn mw-btn-outline">
            <ClipboardCheck className="h-3.5 w-3.5" />
            退租管理
          </Link>
        }
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard
          label="当前角色"
          value={roleName(role)}
          hint="到 /login 切换角色后刷新待签列表"
          testId="approval-role"
        />
        <StatCard
          label="待我审批"
          value={mine.length}
          hint="当前节点正好由当前角色负责"
          testId="approval-mine-count"
        />
        <StatCard
          label="审批中退租单"
          value={pending.length}
          hint="审批没走完不可退款"
          testId="approval-pending-count"
        />
      </div>

      <div className="mw-card flex flex-col">
        <div className="border-b border-[#e8eef5] p-3">
          <h2 className="text-[14px] font-semibold text-[#191b2e]">退租审批列表</h2>
        </div>

        {rows.length === 0 ? (
          <div className="p-4">
            <EmptyState title="还没有退租单" description="先到「发起退租」创建一张退租单。" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="mw-table" data-testid="approval-table">
              <thead>
                <tr>
                  <th>退租单号</th>
                  <th>合同</th>
                  <th>房间</th>
                  <th>退租原因</th>
                  <th>状态</th>
                  <th>当前节点</th>
                  <th>应退金额</th>
                  <th>是否可签</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ checkout, view }) => (
                  <tr key={checkout.id} data-testid={`approval-row-${checkout.id}`}>
                    <td className="font-medium text-[#191b2e]">{checkout.id}</td>
                    <td className="text-[#4f5368]">{checkout.contractId}</td>
                    <td className="text-[#4f5368]">{checkout.roomId}</td>
                    <td className="text-[#4f5368]">{checkout.reason}</td>
                    <td>
                      <CheckoutStatusPill
                        status={checkout.status}
                        testId={`approval-row-status-${checkout.id}`}
                      />
                    </td>
                    <td>
                      {view.currentNode ? (
                        <ApprovalNodePill
                          node={view.currentNode}
                          testId={`approval-row-node-${checkout.id}`}
                        />
                      ) : (
                        <span className="text-[12px] text-[#8b8fa3]">全部通过</span>
                      )}
                    </td>
                    <td className="text-right">
                      <Money
                        value={view.settlement?.refundable ?? '0.00'}
                        testId={`approval-row-refundable-${checkout.id}`}
                      />
                    </td>
                    <td>
                      {view.canAct ? (
                        <StatusPill tone="success" testId={`approval-row-canact-${checkout.id}`}>
                          可签
                        </StatusPill>
                      ) : (
                        <span className="text-[12px] text-[#8b8fa3]">—</span>
                      )}
                    </td>
                    <td>
                      <Link
                        href={`/checkouts/${checkout.id}/approval`}
                        className="text-[12px] font-medium text-[#245ce5] hover:text-[#1949c7]"
                      >
                        去审批
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
