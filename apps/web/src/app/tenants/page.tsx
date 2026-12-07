'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { Search, UserPlus } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import { TenantStagePill } from '@/components/prototype/tenant-stage';
import { EmptyState, PageHeader, StatusPill } from '@/components/prototype/ui';
import { QftPagination } from '@/components/qft-pagination';
import { formatCount } from '@/prototype/format';
import { cohabitantsOf, householdLeases, maskedTenant } from '@/prototype/selectors';
import { usePrototypeState } from '@/prototype/store';
import type { TenantStage } from '@/prototype/types';

const STAGE_OPTIONS = [
  { value: 'ALL', label: '全部阶段' },
  { value: 'PENDING_INITIAL', label: '待初审' },
  { value: 'PENDING_FINAL', label: '待终审' },
  { value: 'APPROVED', label: '已通过' },
  { value: 'REJECTED', label: '已驳回' },
];

export default function TenantListPage() {
  const { dataset } = usePrototypeState();
  const [keyword, setKeyword] = useState('');
  const [stage, setStage] = useState<TenantStage | 'ALL'>('ALL');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const filtered = useMemo(() => {
    const text = keyword.trim();
    return dataset.tenants.filter((tenant) => {
      if (stage !== 'ALL' && tenant.stage !== stage) return false;
      if (text && !tenant.label.includes(text) && !tenant.id.includes(text)) return false;
      return true;
    });
  }, [dataset.tenants, stage, keyword]);

  const pageRows = useMemo(
    () => filtered.slice((page - 1) * pageSize, page * pageSize),
    [filtered, page, pageSize],
  );

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="租客档案"
        subtitle="列表主列用非个人信息的档案标识；姓名 / 证件号 / 手机号一律走统一脱敏工具输出。"
        badges={<StatusPill tone="info">原型演示</StatusPill>}
        actions={
          <Link href="/tenants/new" className="mw-btn mw-btn-primary" data-testid="tenant-go-new">
            <UserPlus className="h-3.5 w-3.5" />
            租客登记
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
              placeholder="搜档案标识或编号"
              aria-label="搜档案标识或编号"
              data-testid="tenant-filter-keyword"
              className="mw-input w-[220px] pl-8"
            />
          </label>
          <MwSelect
            aria-label="阶段筛选"
            size="sm"
            className="w-[132px]"
            value={stage}
            options={STAGE_OPTIONS}
            onChange={(event) => {
              setStage(event.target.value as TenantStage | 'ALL');
              setPage(1);
            }}
          />
          <span className="ml-auto text-[12px] text-[#8b8fa3]" data-testid="tenant-filter-total">
            命中 {formatCount(filtered.length)} 人
          </span>
        </div>

        {pageRows.length === 0 ? (
          <div className="p-4">
            <EmptyState title="没有符合条件的租客" description="调整筛选条件后重试。" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="mw-table" data-testid="tenant-table">
              <thead>
                <tr>
                  <th>档案标识</th>
                  <th>姓名（脱敏）</th>
                  <th>证件号（脱敏）</th>
                  <th>手机号（脱敏）</th>
                  <th>阶段</th>
                  <th>家庭（户口本户主页）</th>
                  <th>家庭在租房间</th>
                  <th>同住人</th>
                  <th>登记日</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((tenant) => {
                  const masked = maskedTenant(tenant);
                  const leases = householdLeases(dataset, tenant.householdId);
                  const cohabitants = cohabitantsOf(dataset, tenant.id);
                  return (
                    <tr key={tenant.id} data-testid={`tenant-row-${tenant.id}`}>
                      <td className="font-medium text-[#191b2e]">{tenant.label}</td>
                      <td className="text-[#191b2e]">{masked.name}</td>
                      <td className="tabular-nums text-[#4f5368]">{masked.idCard}</td>
                      <td className="tabular-nums text-[#4f5368]">{masked.phone}</td>
                      <td>
                        <TenantStagePill stage={tenant.stage} />
                      </td>
                      <td className="text-[#4f5368]">{tenant.householdId}</td>
                      <td>
                        {leases.length === 0 ? (
                          <span className="text-[#8b8fa3]">无</span>
                        ) : (
                          <StatusPill tone="info">
                            {leases.map((lease) => lease.roomId).join('、')}
                          </StatusPill>
                        )}
                      </td>
                      <td className="tabular-nums text-[#4f5368]">{cohabitants.length} 人</td>
                      <td className="tabular-nums text-[#4f5368]">{tenant.createdAt}</td>
                      <td>
                        <div className="flex items-center gap-2">
                          <Link
                            href={`/tenants/${tenant.id}`}
                            className="text-[12px] font-medium text-[#245ce5] hover:text-[#1949c7]"
                          >
                            查看
                          </Link>
                          <Link
                            href={`/tenants/${tenant.id}/cohabitants`}
                            className="text-[12px] font-medium text-[#245ce5] hover:text-[#1949c7]"
                          >
                            同住人
                          </Link>
                        </div>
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
