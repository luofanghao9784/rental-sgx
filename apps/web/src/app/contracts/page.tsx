'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { FilePlus2, Search } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import { ContractStatusPill, FilingPill } from '@/components/prototype/bill-state';
import { EmptyState, PageHeader, StatusPill } from '@/components/prototype/ui';
import { QftPagination } from '@/components/qft-pagination';
import { formatCount, formatMoney } from '@/prototype/format';
import { usePrototypeState } from '@/prototype/store';
import type { ContractStatus } from '@/prototype/types';

const FILING_OPTIONS = [
  { value: 'ALL', label: '全部备案状态' },
  { value: '待录入', label: '备案待录入' },
  { value: '已录入', label: '备案已录入' },
];

const STATUS_OPTIONS = [
  { value: 'ALL', label: '全部合同状态' },
  { value: 'PENDING_FILING', label: '待备案' },
  { value: 'ACTIVE', label: '在租' },
  { value: 'EXCHANGING', label: '换房中' },
  { value: 'TERMINATED', label: '已终止' },
];

export default function ContractListPage() {
  const { dataset } = usePrototypeState();
  const [keyword, setKeyword] = useState('');
  const [filing, setFiling] = useState<'ALL' | '待录入' | '已录入'>('ALL');
  const [status, setStatus] = useState<ContractStatus | 'ALL'>('ALL');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const filtered = useMemo(() => {
    const text = keyword.trim();
    return dataset.contracts.filter((contract) => {
      if (filing !== 'ALL' && contract.filingStatus !== filing) return false;
      if (status !== 'ALL' && contract.status !== status) return false;
      if (text && !contract.id.includes(text) && !contract.roomId.includes(text)) return false;
      return true;
    });
  }, [dataset.contracts, filing, status, keyword]);

  const pageRows = useMemo(
    () => filtered.slice((page - 1) * pageSize, page * pageSize),
    [filtered, page, pageSize],
  );

  const tenantLabel = (tenantId: string) =>
    dataset.tenants.find((item) => item.id === tenantId)?.label ?? tenantId;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="合同管理"
        subtitle="季付、租期 1 年 4 期；签约后备案状态为「待录入」，签约当天收款是独立一步。"
        badges={<StatusPill tone="info">原型演示</StatusPill>}
        actions={
          <Link href="/contracts/new" className="mw-btn mw-btn-primary" data-testid="contract-go-new">
            <FilePlus2 className="h-3.5 w-3.5" />
            新签合同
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
              placeholder="搜合同编号或房间号"
              aria-label="搜合同编号或房间号"
              data-testid="contract-filter-keyword"
              className="mw-input w-[220px] pl-8"
            />
          </label>
          <MwSelect
            aria-label="备案状态筛选"
            size="sm"
            className="w-[140px]"
            value={filing}
            options={FILING_OPTIONS}
            onChange={(event) => {
              setFiling(event.target.value as 'ALL' | '待录入' | '已录入');
              setPage(1);
            }}
          />
          <MwSelect
            aria-label="合同状态筛选"
            size="sm"
            className="w-[132px]"
            value={status}
            options={STATUS_OPTIONS}
            onChange={(event) => {
              setStatus(event.target.value as ContractStatus | 'ALL');
              setPage(1);
            }}
          />
          <span className="ml-auto text-[12px] text-[#8b8fa3]" data-testid="contract-filter-total">
            命中 {formatCount(filtered.length)} 份
          </span>
        </div>

        {pageRows.length === 0 ? (
          <div className="p-4">
            <EmptyState title="没有符合条件的合同" description="调整筛选条件后重试。" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="mw-table" data-testid="contract-table">
              <thead>
                <tr>
                  <th>合同编号</th>
                  <th>房间</th>
                  <th>承租人（档案标识）</th>
                  <th>签约日</th>
                  <th>起止</th>
                  <th>月租</th>
                  <th>押金</th>
                  <th>备案</th>
                  <th>合同状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((contract) => (
                  <tr key={contract.id} data-testid={`contract-row-${contract.id}`}>
                    <td className="font-medium text-[#191b2e]">{contract.id}</td>
                    <td>
                      <Link
                        href={`/rooms/${contract.roomId}`}
                        className="text-[12px] font-medium text-[#245ce5] hover:text-[#1949c7]"
                      >
                        {contract.roomId}
                      </Link>
                    </td>
                    <td className="text-[#4f5368]">{tenantLabel(contract.tenantId)}</td>
                    <td className="tabular-nums text-[#4f5368]">{contract.signDate}</td>
                    <td className="tabular-nums text-[#4f5368]">
                      {contract.startDate} ~ {contract.endDate}
                    </td>
                    <td className="tabular-nums text-[#4f5368]">{formatMoney(contract.monthlyRent)}</td>
                    <td className="tabular-nums text-[#4f5368]">{formatMoney(contract.deposit)}</td>
                    <td>
                      <FilingPill status={contract.filingStatus} />
                    </td>
                    <td>
                      <ContractStatusPill status={contract.status} />
                    </td>
                    <td>
                      <Link
                        href={`/contracts/${contract.id}`}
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
