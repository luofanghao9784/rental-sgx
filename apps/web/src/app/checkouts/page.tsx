'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { FilePlus2, Search } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import {
  ApprovalNodePill,
  CheckoutStatusPill,
} from '@/components/prototype/checkout-state';
import { EmptyState, PageHeader, StatusPill } from '@/components/prototype/ui';
import { QftPagination } from '@/components/qft-pagination';
import { formatCount } from '@/prototype/format';
import { currentNode } from '@/prototype/role';
import { usePrototypeState } from '@/prototype/store';
import type { CheckoutStatus } from '@/prototype/types';

const STATUS_OPTIONS = [
  { value: 'ALL', label: '全部状态' },
  { value: 'PENDING_INSPECTION', label: '待验房' },
  { value: 'PENDING_APPROVAL', label: '审批中' },
  { value: 'PENDING_REFUND', label: '待退款' },
  { value: 'REFUNDED', label: '已退款' },
];

export default function CheckoutListPage() {
  const { dataset } = usePrototypeState();
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState<CheckoutStatus | 'ALL'>('ALL');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const filtered = useMemo(() => {
    const text = keyword.trim();
    return dataset.checkouts.filter((checkout) => {
      if (status !== 'ALL' && checkout.status !== status) return false;
      if (text && !checkout.id.includes(text) && !checkout.contractId.includes(text)) return false;
      return true;
    });
  }, [dataset.checkouts, keyword, status]);

  const pageRows = useMemo(
    () => filtered.slice((page - 1) * pageSize, page * pageSize),
    [filtered, page, pageSize],
  );

  const tenantLabel = (tenantId: string) =>
    dataset.tenants.find((item) => item.id === tenantId)?.label ?? tenantId;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="退租管理"
        subtitle="退租 → 验房 → 结算 → 四级审批 → 退款；审批没走完不可退款。"
        badges={<StatusPill tone="info">原型演示</StatusPill>}
        actions={
          <Link href="/checkouts/new" className="mw-btn mw-btn-primary" data-testid="checkout-go-new">
            <FilePlus2 className="h-3.5 w-3.5" />
            发起退租
          </Link>
        }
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
              placeholder="搜退租单号或合同编号"
              aria-label="搜退租单号或合同编号"
              data-testid="checkout-filter-keyword"
              className="mw-input w-[220px] pl-8"
            />
          </label>
          <MwSelect
            aria-label="退租单状态筛选"
            size="sm"
            className="w-[132px]"
            value={status}
            options={STATUS_OPTIONS}
            onChange={(event) => {
              setStatus(event.target.value as CheckoutStatus | 'ALL');
              setPage(1);
            }}
          />
          <span className="ml-auto text-[12px] text-[#8b8fa3]" data-testid="checkout-filter-total">
            命中 {formatCount(filtered.length)} 单
          </span>
        </div>

        {pageRows.length === 0 ? (
          <div className="p-4">
            <EmptyState title="没有符合条件的退租单" description="调整筛选条件后重试。" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="mw-table" data-testid="checkout-table">
              <thead>
                <tr>
                  <th>退租单号</th>
                  <th>合同</th>
                  <th>房间</th>
                  <th>承租人（档案标识）</th>
                  <th>退租原因</th>
                  <th>申请日</th>
                  <th>预计退租日</th>
                  <th>状态</th>
                  <th>当前节点</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((checkout) => {
                  const node = currentNode(checkout.approvals);
                  return (
                    <tr key={checkout.id} data-testid={`checkout-row-${checkout.id}`}>
                      <td className="font-medium text-[#191b2e]">{checkout.id}</td>
                      <td>
                        <Link
                          href={`/contracts/${checkout.contractId}`}
                          className="text-[12px] font-medium text-[#245ce5] hover:text-[#1949c7]"
                        >
                          {checkout.contractId}
                        </Link>
                      </td>
                      <td className="text-[#4f5368]">{checkout.roomId}</td>
                      <td className="text-[#4f5368]">{tenantLabel(checkout.tenantId)}</td>
                      <td className="text-[#4f5368]">{checkout.reason}</td>
                      <td className="tabular-nums text-[#4f5368]">{checkout.applyDate}</td>
                      <td className="tabular-nums text-[#4f5368]">{checkout.expectedDate}</td>
                      <td>
                        <CheckoutStatusPill
                          status={checkout.status}
                          testId={`checkout-status-${checkout.id}`}
                        />
                      </td>
                      <td>
                        {node ? (
                          <ApprovalNodePill node={node} testId={`checkout-node-${checkout.id}`} />
                        ) : (
                          <span className="text-[12px] text-[#8b8fa3]">—</span>
                        )}
                      </td>
                      <td>
                        <Link
                          href={`/checkouts/${checkout.id}`}
                          className="text-[12px] font-medium text-[#245ce5] hover:text-[#1949c7]"
                        >
                          查看
                        </Link>
                      </td>
                    </tr>
                  );
                })}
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
