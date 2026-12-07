'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { Search } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import { BillStatePill } from '@/components/prototype/bill-state';
import { EmptyState, Money, PageHeader, StatusPill } from '@/components/prototype/ui';
import { QftPagination } from '@/components/qft-pagination';
import { formatCount } from '@/prototype/format';
import type { BillState } from '@/prototype/rules';
import { billViews } from '@/prototype/selectors';
import { usePrototypeState } from '@/prototype/store';

const STATE_OPTIONS = [
  { value: 'ALL', label: '全部状态' },
  { value: 'OVERDUE', label: '已逾期' },
  { value: 'UNPAID', label: '未收' },
  { value: 'PARTIAL', label: '部分已收' },
  { value: 'PAID', label: '已结清' },
];

export default function BillListPage() {
  const { dataset, today } = usePrototypeState();
  const [keyword, setKeyword] = useState('');
  const [state, setState] = useState<BillState | 'ALL'>('ALL');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const views = useMemo(() => billViews(dataset.bills, today), [dataset.bills, today]);

  const filtered = useMemo(() => {
    const text = keyword.trim();
    return views.filter((view) => {
      if (state !== 'ALL' && view.state !== state) return false;
      if (
        text &&
        !view.bill.id.includes(text) &&
        !view.bill.contractId.includes(text) &&
        !view.bill.roomId.includes(text)
      ) {
        return false;
      }
      return true;
    });
  }, [views, state, keyword]);

  const pageRows = useMemo(
    () => filtered.slice((page - 1) * pageSize, page * pageSize),
    [filtered, page, pageSize],
  );

  const tenantLabel = (tenantId: string) =>
    dataset.tenants.find((item) => item.id === tenantId)?.label ?? tenantId;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="账单管理"
        subtitle="违约金以新增明细行的形式落在账单上，不改已有行金额；房租结清后不再计逾期。"
        badges={<StatusPill tone="info">原型演示</StatusPill>}
      />

      <div className="mw-card flex flex-col">
        <div className="flex flex-wrap items-center gap-2 border-b border-[#e8eef5] p-3">
          <label className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#8b8fa3]" />
            <input
              type="search"
              value={keyword}
              onChange={(event) => {
                setKeyword(event.target.value);
                setPage(1);
              }}
              placeholder="搜账单号、合同号或房间号"
              aria-label="搜账单号、合同号或房间号"
              data-testid="bill-filter-keyword"
              className="mw-input w-[240px] pl-8"
            />
          </label>
          <MwSelect
            aria-label="账单状态筛选"
            size="sm"
            className="w-[132px]"
            value={state}
            options={STATE_OPTIONS}
            onChange={(event) => {
              setState(event.target.value as BillState | 'ALL');
              setPage(1);
            }}
          />
          <span className="ml-auto text-[12px] text-[#8b8fa3]" data-testid="bill-filter-total">
            命中 {formatCount(filtered.length)} 张
          </span>
        </div>

        {pageRows.length === 0 ? (
          <div className="p-4">
            <EmptyState title="没有符合条件的账单" description="调整筛选条件后重试。" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="mw-table" data-testid="bill-table">
              <thead>
                <tr>
                  <th>账单号</th>
                  <th>合同</th>
                  <th>房间</th>
                  <th>承租人（档案标识）</th>
                  <th>期次</th>
                  <th>到期交费日</th>
                  <th>应收</th>
                  <th>已收</th>
                  <th>已减免</th>
                  <th>欠款</th>
                  <th>逾期</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((view) => (
                  <tr key={view.bill.id} data-testid={`bill-row-${view.bill.id}`}>
                    <td className="font-medium text-[#191b2e]">{view.bill.id}</td>
                    <td>
                      <Link
                        href={`/contracts/${view.bill.contractId}`}
                        className="text-[12px] font-medium text-[#245ce5] hover:text-[#1949c7]"
                      >
                        {view.bill.contractId}
                      </Link>
                    </td>
                    <td className="text-[#4f5368]">{view.bill.roomId}</td>
                    <td className="text-[#4f5368]">{tenantLabel(view.bill.tenantId)}</td>
                    <td className="tabular-nums text-[#4f5368]">第 {view.bill.periodNo} 期</td>
                    <td className="tabular-nums text-[#4f5368]">{view.bill.dueDate}</td>
                    <td className="text-right">
                      <Money value={view.receivable} />
                    </td>
                    <td className="text-right">
                      <Money value={view.received} />
                    </td>
                    <td className="text-right">
                      <Money value={view.waived} />
                    </td>
                    <td className="text-right">
                      <Money value={view.debt} />
                    </td>
                    <td className="tabular-nums text-[#4f5368]">{view.overdueDays} 天</td>
                    <td>
                      <BillStatePill state={view.state} testId={`bill-state-${view.bill.id}`} />
                    </td>
                    <td>
                      <Link
                        href={`/bills/${view.bill.id}`}
                        className="text-[12px] font-medium text-[#245ce5] hover:text-[#1949c7]"
                      >
                        查看
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <QftPagination
          page={page}
          pageSize={pageSize}
          total={filtered.length}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
        />
      </div>
    </div>
  );
}
