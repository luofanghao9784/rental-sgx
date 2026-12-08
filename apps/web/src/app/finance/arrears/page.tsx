'use client';

import React, { useMemo } from 'react';
import Link from 'next/link';
import { AlertTriangle, Banknote, ReceiptText, ShieldAlert } from 'lucide-react';
import { EmptyState, Money, PageHeader, StatCard, StatusPill } from '@/components/prototype/ui';
import { formatCount } from '@/prototype/format';
import { OVERDUE_TERMINABLE_AFTER_DAYS, sumAmounts } from '@/prototype/rules';
import { billViews } from '@/prototype/selectors';
import { usePrototypeState } from '@/prototype/store';

export default function ArrearsPage() {
  const { dataset, today } = usePrototypeState();

  const overdue = useMemo(
    () =>
      billViews(dataset.bills, today)
        .filter((view) => view.state === 'OVERDUE')
        .sort((left, right) => right.overdueDays - left.overdueDays),
    [dataset.bills, today],
  );

  const debtTotal = sumAmounts(overdue.map((view) => ({ amount: view.debt })));
  const lateFeeTotal = sumAmounts(overdue.map((view) => ({ amount: view.lateFeeAmount })));
  const terminableCount = overdue.filter((view) => view.terminable).length;

  const tenantLabel = (tenantId: string) =>
    dataset.tenants.find((item) => item.id === tenantId)?.label ?? tenantId;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="逾期催收"
        subtitle={`违约金每天按月租的 2% 计，逾期满 ${OVERDUE_TERMINABLE_AFTER_DAYS} 天可解约；减免必须写原因并留下「谁减的」。`}
        badges={<StatusPill tone="info">原型演示</StatusPill>}
      />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="逾期账单"
          value={formatCount(overdue.length)}
          hint="按逾期天数倒序"
          testId="arrears-total"
          icon={<ReceiptText className="h-4 w-4" />}
        />
        <StatCard
          label="逾期欠款合计"
          value={<Money value={debtTotal} />}
          hint="应收 − 已收 − 已减免"
          testId="arrears-debt"
          icon={<Banknote className="h-4 w-4" />}
        />
        <StatCard
          label="违约金合计"
          value={<Money value={lateFeeTotal} />}
          hint="月租 × 2% × 逾期天数"
          testId="arrears-late-fee"
          icon={<AlertTriangle className="h-4 w-4" />}
        />
        <StatCard
          label="可解约账单"
          value={formatCount(terminableCount)}
          hint={`逾期满 ${OVERDUE_TERMINABLE_AFTER_DAYS} 天`}
          testId="arrears-terminable"
          icon={<ShieldAlert className="h-4 w-4" />}
        />
      </div>

      <div className="mw-card flex flex-col">
        {overdue.length === 0 ? (
          <div className="p-4">
            <EmptyState title="当前没有逾期账单" description="调整基准今天可以复现不同账期下的逾期情况。" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="mw-table" data-testid="arrears-table">
              <thead>
                <tr>
                  <th>账单号</th>
                  <th>合同</th>
                  <th>房间</th>
                  <th>承租人（档案标识）</th>
                  <th>到期交费日</th>
                  <th>逾期天数</th>
                  <th>违约金</th>
                  <th>欠款</th>
                  <th>可解约</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {overdue.map((view) => (
                  <tr key={view.bill.id} data-testid={`arrears-row-${view.bill.id}`}>
                    <td className="font-medium text-mw-ink">{view.bill.id}</td>
                    <td>
                      <Link
                        href={`/contracts/${view.bill.contractId}`}
                        className="text-[12.5px] font-medium text-mw-cobalt hover:text-mw-cobaltHover"
                      >
                        {view.bill.contractId}
                      </Link>
                    </td>
                    <td className="text-mw-ink2">{view.bill.roomId}</td>
                    <td className="text-mw-ink2">{tenantLabel(view.bill.tenantId)}</td>
                    <td className="tabular-nums text-mw-ink2">{view.bill.dueDate}</td>
                    <td className="tabular-nums text-mw-dangerInk" data-testid={`arrears-days-${view.bill.id}`}>
                      {view.overdueDays} 天
                    </td>
                    <td className="text-right">
                      <Money value={view.lateFeeAmount} testId={`arrears-fee-${view.bill.id}`} />
                    </td>
                    <td className="text-right">
                      <Money value={view.debt} />
                    </td>
                    <td>
                      {view.terminable ? (
                        <StatusPill tone="danger" testId={`arrears-terminable-${view.bill.id}`}>
                          <ShieldAlert className="h-3 w-3" />
                          可解约
                        </StatusPill>
                      ) : (
                        <StatusPill tone="neutral">未满 {OVERDUE_TERMINABLE_AFTER_DAYS} 天</StatusPill>
                      )}
                    </td>
                    <td>
                      <div className="flex items-center gap-2">
                        <Link
                          href={`/bills/${view.bill.id}/collect`}
                          className="inline-flex items-center gap-1 text-[12.5px] font-medium text-mw-cobalt hover:text-mw-cobaltHover"
                        >
                          <Banknote className="h-3.5 w-3.5" />
                          收款
                        </Link>
                        <Link
                          href={`/bills/${view.bill.id}`}
                          className="text-[12.5px] font-medium text-mw-cobalt hover:text-mw-cobaltHover"
                        >
                          详情
                        </Link>
                      </div>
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
