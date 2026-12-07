'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { Search } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import { RoomStatusPill } from '@/components/prototype/room-status';
import { EmptyState, PageHeader, PendingBadge, StatusPill } from '@/components/prototype/ui';
import { QftPagination } from '@/components/qft-pagination';
import { formatArea, formatCount, formatMoney } from '@/prototype/format';
import { roomView } from '@/prototype/selectors';
import { usePrototypeState } from '@/prototype/store';
import type { RoomStatus } from '@/prototype/types';

const STATUS_OPTIONS = [
  { value: 'ALL', label: '全部房态' },
  { value: 'UNCLEARED', label: '未配完' },
  { value: 'AVAILABLE', label: '可租' },
  { value: 'OCCUPIED', label: '在租' },
];

const LAYOUT_OPTIONS = [
  { value: 'ALL', label: '全部户型' },
  { value: '两室一厅', label: '两室一厅' },
  { value: '三室一厅', label: '三室一厅' },
];

export default function RoomListPage() {
  const { dataset } = usePrototypeState();
  const [keyword, setKeyword] = useState('');
  const [status, setStatus] = useState<RoomStatus | 'ALL'>('ALL');
  const [layout, setLayout] = useState('ALL');
  const [buildingId, setBuildingId] = useState('ALL');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const buildingOptions = useMemo(
    () => [
      { value: 'ALL', label: '全部楼栋' },
      ...dataset.buildings
        .filter((building) => !building.archived)
        .map((building) => ({ value: building.id, label: building.name })),
    ],
    [dataset.buildings],
  );

  const filtered = useMemo(() => {
    const text = keyword.trim();
    return dataset.rooms.filter((room) => {
      if (status !== 'ALL' && room.status !== status) return false;
      if (layout !== 'ALL' && room.layout !== layout) return false;
      if (buildingId !== 'ALL' && room.buildingId !== buildingId) return false;
      if (text && !room.id.includes(text)) return false;
      return true;
    });
  }, [dataset.rooms, status, layout, buildingId, keyword]);

  const pageRows = useMemo(
    () => filtered.slice((page - 1) * pageSize, page * pageSize),
    [filtered, page, pageSize],
  );

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="房源档案"
        subtitle="房间编号规则「楼栋-楼层-序号」为拍板项 P-1 的默认值，页面显式标注待确认。"
        badges={<PendingBadge label="编号规则待确认" />}
        actions={
          <Link href="/rooms" className="mw-btn mw-btn-outline">
            房态总览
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
              placeholder="搜房间号，如 15-01-04"
              aria-label="搜房间号"
              data-testid="room-filter-keyword"
              className="mw-input w-[200px] pl-8"
            />
          </label>
          <MwSelect
            aria-label="房态筛选"
            size="sm"
            className="w-[132px]"
            value={status}
            options={STATUS_OPTIONS}
            onChange={(event) => {
              setStatus(event.target.value as RoomStatus | 'ALL');
              setPage(1);
            }}
          />
          <MwSelect
            aria-label="户型筛选"
            size="sm"
            className="w-[132px]"
            value={layout}
            options={LAYOUT_OPTIONS}
            onChange={(event) => {
              setLayout(event.target.value);
              setPage(1);
            }}
          />
          <MwSelect
            aria-label="楼栋筛选"
            size="sm"
            className="w-[168px]"
            value={buildingId}
            options={buildingOptions}
            onChange={(event) => {
              setBuildingId(event.target.value);
              setPage(1);
            }}
          />
          <span className="ml-auto text-[12px] text-[#8b8fa3]" data-testid="room-filter-total">
            命中 {formatCount(filtered.length)} 间
          </span>
        </div>

        {pageRows.length === 0 ? (
          <div className="p-4">
            <EmptyState title="没有符合条件的房间" description="调整筛选条件后重试。" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="mw-table" data-testid="room-table">
              <thead>
                <tr>
                  <th>房间号</th>
                  <th>楼栋</th>
                  <th>楼层</th>
                  <th>户型</th>
                  <th>面积</th>
                  <th>月租</th>
                  <th>房态</th>
                  <th>家具家电</th>
                  <th>宽带</th>
                  <th>门锁</th>
                  <th>电费余额</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((room) => {
                  const view = roomView(room);
                  return (
                    <tr key={room.id} data-testid={`room-row-${room.id}`}>
                      <td className="tabular-nums font-medium text-[#191b2e]">{room.id}</td>
                      <td className="text-[#4f5368]">{room.buildingName}</td>
                      <td className="tabular-nums text-[#4f5368]">{room.floor} 层</td>
                      <td className="text-[#4f5368]">{room.layout}</td>
                      <td className="tabular-nums text-[#191b2e]">
                        {formatArea(room.area)}
                        {room.areaPending ? <PendingBadge label="待采集" /> : null}
                      </td>
                      <td className="tabular-nums text-[#191b2e]">
                        {room.monthlyRent ? `¥${formatMoney(room.monthlyRent)}` : '未定价'}
                      </td>
                      <td>
                        <RoomStatusPill status={room.status} />
                      </td>
                      <td>
                        {view.missingFurnishing > 0 ? (
                          <StatusPill tone="warning">还差 {view.missingFurnishing} 项</StatusPill>
                        ) : (
                          <StatusPill tone="success">已配完</StatusPill>
                        )}
                      </td>
                      <td className="text-[#4f5368]">{room.broadband.registered ? '已登记' : '未登记'}</td>
                      <td className="text-[#4f5368]">{room.doorLock.enabled ? '已下发' : '未下发'}</td>
                      <td className="tabular-nums text-[#191b2e]">¥{formatMoney(room.electricityBalance)}</td>
                      <td>
                        <Link
                          href={`/rooms/${room.id}`}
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
