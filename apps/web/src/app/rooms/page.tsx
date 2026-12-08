'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Building2, CheckCheck, DoorOpen, KeyRound, PackageOpen } from 'lucide-react';
import { ROOM_STATUS_LEGEND, ROOM_STATUS_META, RoomStatusPill } from '@/components/prototype/room-status';
import {
  Legend,
  PageHeader,
  SectionCard,
  StatCard,
  StatusPill,
} from '@/components/prototype/ui';
import { formatArea, formatCount, formatMoney } from '@/prototype/format';
import { occupancyStats } from '@/prototype/rules';
import { roomView } from '@/prototype/selectors';
import { usePrototypeState } from '@/prototype/store';

export default function RoomsOverviewPage() {
  const { dataset } = usePrototypeState();
  const activeBuildings = useMemo(
    () => dataset.buildings.filter((building) => !building.archived),
    [dataset.buildings],
  );
  const [buildingId, setBuildingId] = useState(activeBuildings[0]?.id ?? '');
  const [floor, setFloor] = useState(1);

  const currentBuilding = activeBuildings.find((building) => building.id === buildingId) ?? activeBuildings[0];
  const buildingRooms = useMemo(
    () => dataset.rooms.filter((room) => room.buildingId === currentBuilding?.id),
    [dataset.rooms, currentBuilding?.id],
  );
  const floorRooms = useMemo(
    () => buildingRooms.filter((room) => room.floor === floor),
    [buildingRooms, floor],
  );
  const stats = occupancyStats(buildingRooms);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="房态总览"
        subtitle="448 间 = 2 栋 × 28 层 × 8 间，每层 6 两室一厅 + 2 三室一厅。点色块或卡片进入房间详情。"
        badges={<StatusPill tone="info">原型演示</StatusPill>}
        actions={
          <Link href="/rooms/list" className="mw-btn mw-btn-outline">
            房源档案
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        }
      />

      <SectionCard title="本楼栋房态">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <StatCard
            label="房间总数"
            value={formatCount(stats.total)}
            testId="rooms-total"
            icon={<Building2 className="h-4 w-4" />}
          />
          <StatCard
            label="已配完"
            value={formatCount(stats.cleared)}
            hint="可租 + 在租"
            testId="rooms-cleared"
            icon={<CheckCheck className="h-4 w-4" />}
          />
          <StatCard
            label="在租"
            value={formatCount(stats.occupied)}
            testId="rooms-occupied"
            icon={<KeyRound className="h-4 w-4" />}
          />
          <StatCard
            label="可租"
            value={formatCount(stats.available)}
            testId="rooms-available"
            icon={<DoorOpen className="h-4 w-4" />}
          />
          <StatCard
            label="未配完"
            value={formatCount(stats.uncleared)}
            testId="rooms-uncleared"
            icon={<PackageOpen className="h-4 w-4" />}
            className="col-span-2 lg:col-span-1"
          />
        </div>
      </SectionCard>

      <SectionCard
        title="楼栋"
        extra={<Legend items={ROOM_STATUS_LEGEND} />}
      >
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {activeBuildings.map((building) => (
            <button
              key={building.id}
              type="button"
              onClick={() => {
                setBuildingId(building.id);
                setFloor(1);
              }}
              data-testid={`building-tab-${building.id}`}
              className={`mw-btn ${
                building.id === currentBuilding?.id ? 'mw-btn-primary' : 'mw-btn-outline'
              }`}
            >
              {building.name}
            </button>
          ))}
        </div>

        <div className="flex flex-col gap-1" data-testid="room-matrix">
          {Array.from({ length: currentBuilding?.floors ?? 0 }, (_, index) => index + 1).map((row) => (
            <div key={row} className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setFloor(row)}
                data-testid={`floor-${row}`}
                className={`h-8 w-12 shrink-0 rounded-[8px] text-[12px] tabular-nums transition-colors ${
                  row === floor
                    ? 'bg-mw-selectedBg font-semibold text-mw-selectedText'
                    : 'text-mw-ink3 hover:bg-mw-surfaceMuted hover:text-mw-ink'
                }`}
              >
                {row} 层
              </button>
              <div className="grid flex-1 grid-cols-8 gap-1">
                {buildingRooms
                  .filter((room) => room.floor === row)
                  .map((room) => {
                    const meta = ROOM_STATUS_META[room.status];
                    return (
                      <Link
                        key={room.id}
                        href={`/rooms/${room.id}`}
                        title={`${room.id} · ${meta.label}`}
                        data-testid={`cell-${room.id}`}
                        className={`flex h-8 items-center justify-center gap-2 rounded-[8px] border text-[12px] tabular-nums transition-transform hover:-translate-y-px ${meta.cell}`}
                      >
                        {room.unit}
                        <span className="h-1.5 w-1.5 rounded-full bg-current opacity-45" aria-hidden="true" />
                      </Link>
                    );
                  })}
              </div>
            </div>
          ))}
        </div>
      </SectionCard>

      <SectionCard
        title={`${currentBuilding?.name ?? ''} · ${floor} 层`}
        extra={<span className="text-[12px] text-mw-ink3">共 {floorRooms.length} 间</span>}
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {floorRooms.map((room) => {
            const view = roomView(room);
            return (
              <Link
                key={room.id}
                href={`/rooms/${room.id}`}
                data-testid={`room-card-${room.id}`}
                className="mw-card mw-room-card flex flex-col gap-2 p-3.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="tabular-nums text-[14.5px] font-semibold text-mw-ink">{room.id}</span>
                  <RoomStatusPill status={room.status} />
                </div>
                <dl className="grid grid-cols-2 gap-x-2 gap-y-1 text-[12.5px]">
                  <dt className="text-mw-ink3">户型</dt>
                  <dd className="text-mw-ink">{room.layout}</dd>
                  <dt className="text-mw-ink3">面积</dt>
                  <dd className="tabular-nums text-mw-ink">{formatArea(room.area)}</dd>
                  <dt className="text-mw-ink3">月租</dt>
                  <dd className="tabular-nums text-mw-ink">
                    {room.monthlyRent ? `¥${formatMoney(room.monthlyRent)}` : '未定价'}
                  </dd>
                  <dt className="text-mw-ink3">电费余额</dt>
                  <dd className="tabular-nums text-mw-ink">¥{formatMoney(room.electricityBalance)}</dd>
                </dl>
                {view.missingFurnishing > 0 ? (
                  <StatusPill tone="warning">家具家电还差 {view.missingFurnishing} 项</StatusPill>
                ) : null}
                {view.powerCut ? <StatusPill tone="danger">电费余额用完，已断电</StatusPill> : null}
              </Link>
            );
          })}
        </div>
      </SectionCard>
    </div>
  );
}
