'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowRight, Building2 } from 'lucide-react';
import { isPrototypeMode } from '@/components/auth-provider';
import { HandoverLedgerPanel } from '@/components/property/handover-ledger-panel';
import { PageHeader, PendingBadge, SectionCard, StatCard, StatusPill } from '@/components/prototype/ui';
import { projectOccupancySummary } from '@/lib/property-pricing-client';
import { formatArea, formatCount, formatMoney } from '@/prototype/format';
import { occupancyStats } from '@/prototype/rules';
import { usePrototypeState } from '@/prototype/store';

/** 需求基线 §0.3 的拍板项，原型按默认值做并显式标注。 */
const PENDING_ITEMS = [
  { key: 'P-1', label: '房间编号规则', value: '楼栋-楼层-序号（例：15-01-01）' },
  { key: 'P-2', label: '单间面积', value: '两室一厅 65.00 ㎡ / 三室一厅 90.00 ㎡（占位，不要求加总等于建筑面积）' },
  { key: 'P-3', label: '公示单价与评估租金', value: '未给，页面留占位' },
  { key: 'P-4', label: '供电局电价', value: '未给，页面留占位' },
  { key: 'P-5', label: '算例单价', value: '16.00 元/㎡/月（算例房间用，待确认）' },
  { key: 'P-6', label: '「家庭」口径', value: '同一户口本户主页（占位）' },
];

export default function ProjectsPage() {
  const { dataset } = usePrototypeState();
  const { project, buildings, rooms } = dataset;
  const stats = occupancyStats(rooms);
  const occupancy = projectOccupancySummary({
    totalRooms: stats.total,
    readyRooms: stats.cleared,
    occupiedRooms: stats.occupied,
    availableRooms: stats.available,
    unclearedRooms: stats.uncleared,
    occupancyTarget: null,
  });

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="项目与楼栋"
        subtitle={`${project.name} · ${project.city} · 全部数据为「测试-勿用」假数据`}
        badges={<StatusPill tone="info">原型演示</StatusPill>}
        actions={
          <>
            <Link href="/rooms" className="mw-btn mw-btn-outline">
              房态总览
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
            <Link href="/rooms/list" className="mw-btn mw-btn-outline">
              房源档案
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </>
        }
      />

      <SectionCard title="项目口径">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            label="委托协议建筑面积"
            value={formatArea(project.contractedArea)}
            hint="独立字段，不等于房间面积之和"
            testId="project-area"
          />
          <StatCard
            label="首批单价区间"
            value={`${formatMoney(project.firstBatchPriceLow)} ~ ${formatMoney(project.firstBatchPriceHigh)}`}
            hint="元/㎡/月，首批 16–18"
          />
          <StatCard
            label="移交日"
            value={project.handoverDate}
            hint="需求基线 §0.1"
          />
          <StatCard label="供电局电价" value="—" hint="拍板项 P-4 未给" pending />
        </div>
      </SectionCard>

      <HandoverLedgerPanel
        projectId={project.id}
        initialLedger={{
          projectId: project.id,
          contractedAreaSqm: project.contractedArea,
          cumulativeHandoverAreaSqm: project.contractedArea,
          version: 0,
          batches: [
            {
              id: 'batch-01',
              batchNo: '测试-勿用·批次-01',
              handoverDate: project.handoverDate,
              areaSqm: project.contractedArea,
              cumulativeAreaSqm: project.contractedArea,
            },
          ],
        }}
        occupancy={occupancy}
        prototypeMode={isPrototypeMode()}
      />

      <SectionCard title="楼栋" extra={<span className="text-[12px] text-mw-ink3">建档楼栋 {project.buildingCount} 栋</span>}>
        <div className="grid gap-3 lg:grid-cols-3">
          {buildings.map((building) => {
            const buildingRooms = rooms.filter((room) => room.buildingId === building.id);
            const buildingStats = occupancyStats(buildingRooms);
            return (
              <div
                key={building.id}
                data-testid={`building-${building.id}`}
                className={`mw-well flex flex-col gap-2 p-3.5 ${building.archived ? 'opacity-70' : ''}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-[14px] font-semibold text-mw-ink">
                    <Building2 className="h-4 w-4 text-mw-ink3" />
                    {building.name}
                  </span>
                  {building.archived ? (
                    <StatusPill tone="neutral">不建档</StatusPill>
                  ) : (
                    <StatusPill tone="info">已建档</StatusPill>
                  )}
                </div>
                {building.archived ? (
                  <p className="text-[12.5px] text-mw-ink2">
                    E2 栋 240 套本轮不建档，只在项目页提示，不进入房态总览与房源档案。
                  </p>
                ) : (
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[12.5px]">
                    <dt className="text-mw-ink3">楼层</dt>
                    <dd className="tabular-nums text-mw-ink">{building.floors} 层</dd>
                    <dt className="text-mw-ink3">每层房间</dt>
                    <dd className="tabular-nums text-mw-ink">{building.roomsPerFloor} 间</dd>
                    <dt className="text-mw-ink3">房间合计</dt>
                    <dd className="tabular-nums text-mw-ink">{formatCount(buildingStats.total)} 间</dd>
                    <dt className="text-mw-ink3">在租 / 可租 / 未配完</dt>
                    <dd className="tabular-nums text-mw-ink">
                      {buildingStats.occupied} / {buildingStats.available} / {buildingStats.uncleared}
                    </dd>
                  </dl>
                )}
              </div>
            );
          })}
        </div>
      </SectionCard>

      <SectionCard title="户型与房间口径">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            label="房间总数"
            value={formatCount(stats.total)}
            hint="2 栋 × 28 层 × 8 间"
            testId="project-total"
          />
          <StatCard label="每层户型" value="6 两室 + 2 三室" hint="序号 01–06 两室一厅，07–08 三室一厅" />
          <StatCard label="单间面积" value="65.00 / 90.00 ㎡" hint="拍板项 P-2，占位值" pending />
          <StatCard label="已配完 / 未配完" value={`${stats.cleared} / ${stats.uncleared}`} hint="已配完 = 可租 + 在租" />
        </div>
      </SectionCard>

      <SectionCard title="拍板项" extra={<PendingBadge label="待确认" />}>
        <table className="mw-table">
          <thead>
            <tr>
              <th>编号</th>
              <th>事项</th>
              <th>原型取值</th>
            </tr>
          </thead>
          <tbody>
            {PENDING_ITEMS.map((item) => (
              <tr key={item.key}>
                <td className="tabular-nums text-mw-ink2">{item.key}</td>
                <td className="text-mw-ink">{item.label}</td>
                <td className="text-mw-ink2">{item.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </SectionCard>
    </div>
  );
}
