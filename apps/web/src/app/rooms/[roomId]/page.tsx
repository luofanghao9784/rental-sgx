'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, CheckCircle2, Lock, Wifi } from 'lucide-react';
import { AuditTimeline, type AuditTimelineEntry } from '@/components/audit-timeline';
import { isPrototypeMode } from '@/components/auth-provider';
import { RoomPricingPanel } from '@/components/property/room-pricing-panel';
import { RoomStatusPill } from '@/components/prototype/room-status';
import {
  EmptyState,
  Field,
  Money,
  PageHeader,
  PendingBadge,
  SectionCard,
  StatusPill,
} from '@/components/prototype/ui';
import type { RoomPricingDetail } from '@/lib/property-pricing-client';
import { EXAMPLE_AREA, EXAMPLE_MONTHLY_RENT, EXAMPLE_UNIT_PRICE, FURNISHING_LIST_NAME } from '@/prototype/dataset';
import { formatArea, formatMoney, formatUnitPrice } from '@/prototype/format';
import {
  configureAllFurnishing,
  issueDoorLock,
  priceRoom,
  registerBroadband,
  suggestedRent,
  toggleFurnitureItem,
} from '@/prototype/room-actions';
import { maskedTenant, roomView } from '@/prototype/selectors';
import { usePrototypeState } from '@/prototype/store';

export default function RoomDetailPage() {
  const params = useParams<{ roomId: string }>();
  const roomId = decodeURIComponent(params.roomId ?? '');
  const prototype = isPrototypeMode();
  const { dataset } = usePrototypeState();
  const room = dataset.rooms.find((item) => item.id === roomId);
  const suggestion = room ? suggestedRent(room) : null;

  const [rentInput, setRentInput] = useState(suggestion ?? '');
  const [showMissingOnly, setShowMissingOnly] = useState(false);
  const [auditLogsByRoom, setAuditLogsByRoom] = useState<Record<string, AuditTimelineEntry[]>>({});

  // 换房间时把定价输入框重置成新房间的建议值。
  useEffect(() => {
    setRentInput(suggestion ?? '');
  }, [roomId, suggestion]);

  const pricingDetail = useMemo<RoomPricingDetail | null>(() => {
    if (!room) return null;
    const isLocked = room.status === 'OCCUPIED';
    return {
      roomId: room.id,
      areaSqm: room.area,
      areaPending: true,
      isFurnishedDecoration: true,
      readiness: room.furnishingCompleted,
      unitPrice: room.exampleUnitPrice ?? null,
      monthlyRent: room.monthlyRent,
      pricingStatus: isLocked ? 'LOCKED_BY_CONTRACT' : room.monthlyRent ? 'PRICED' : 'UNPRICED',
      effectivePolicy: {
        unitPriceMin: '16.00',
        unitPriceMax: '18.00',
        publicUnitPrice: null,
        assessedRent: null,
        refinedRentCapRatio: '0.8000',
        sourceScope: 'PROJECT',
        keySources: { unitPriceMin: 'PROJECT', unitPriceMax: 'PROJECT', refinedRentCapRatio: 'PROJECT' },
      },
      pendingCollectionFields: ['publicUnitPrice', 'assessedRent'],
      version: room.monthlyRent ? 1 : null,
    };
  }, [room]);

  const auditEntries = useMemo<AuditTimelineEntry[]>(() => {
    if (!room) return [];
    const base: AuditTimelineEntry[] = [
      {
        id: `audit-create-${room.id}`,
        occurredAt: '2026-12-08T01:00:00Z',
        actorName: '测试-勿用-租赁专员',
        actionCode: 'room:create',
        actionLabel: '房间建档初始化',
        resourceType: 'ROOM',
        resourceId: room.id,
        outcome: 'SUCCESS',
        afterSummary: `${room.layout} · ${room.area} ㎡`,
        reason: '测试-勿用·15/16栋基线建档',
      },
    ];
    return [...(auditLogsByRoom[room.id] ?? []), ...base];
  }, [auditLogsByRoom, room]);

  if (!room) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader title="房间详情" />
        <EmptyState
          title={`没有找到房间 ${roomId}`}
          description="房间号格式为「楼栋-楼层-序号」，例如 15-01-04。"
          action={
            <Link href="/rooms/list" className="mw-btn mw-btn-outline">
              返回房源档案
            </Link>
          }
        />
      </div>
    );
  }

  const view = roomView(room);
  const contract = room.contractId
    ? dataset.contracts.find((item) => item.id === room.contractId) ?? null
    : null;
  const tenant = room.tenantId ? dataset.tenants.find((item) => item.id === room.tenantId) ?? null : null;
  const masked = tenant ? maskedTenant(tenant) : null;
  const locked = room.status === 'OCCUPIED';
  const visibleFurnishing = showMissingOnly
    ? room.furnishing.filter((item) => !item.configured)
    : room.furnishing;
  const configuredCount = room.furnishing.length - view.missingFurnishing;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={`房间 ${room.id}`}
        subtitle={`${room.buildingName} · ${room.floor} 层 · ${room.layout}`}
        badges={<RoomStatusPill status={room.status} testId="room-detail-status" />}
        actions={
          <Link href="/rooms/list" className="mw-btn mw-btn-outline">
            <ArrowLeft className="h-3.5 w-3.5" />
            返回房源档案
          </Link>
        }
      />

      <SectionCard title="基本信息">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="房间号">
            <span className="tabular-nums">{room.id}</span>
            <PendingBadge label="编号规则待确认" />
          </Field>
          <Field label="户型">{room.layout}</Field>
          <Field label="单间面积" pending>
            {formatArea(room.area)}
          </Field>
          <Field label="月租">
            {room.monthlyRent ? <Money value={room.monthlyRent} testId="room-detail-rent" /> : '未定价'}
          </Field>
          <Field label="公示单价" pending>
            —
          </Field>
          <Field label="评估租金" pending>
            —
          </Field>
          <Field label="算例单价" pending pendingLabel="待确认">
            {room.exampleUnitPrice ? formatUnitPrice(room.exampleUnitPrice) : '—'}
          </Field>
          <Field label="电费余额">
            <Money value={room.electricityBalance} testId="room-detail-electricity" />
            {view.electricityLow ? <StatusPill tone="warning">低于 20 元，需提醒三次</StatusPill> : null}
            {view.powerCut ? <StatusPill tone="danger">余额用完，已断电</StatusPill> : null}
          </Field>
        </div>
      </SectionCard>

      <SectionCard
        title="家具家电清单"
        extra={
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill tone="warning">样稿</StatusPill>
            <span className="text-[12px] text-mw-ink3" data-testid="furnishing-progress">
              已配 {configuredCount} / {room.furnishing.length} 项
            </span>
            <button
              type="button"
              onClick={() => setShowMissingOnly((previous) => !previous)}
              className="mw-btn mw-btn-outline"
            >
              {showMissingOnly ? '显示全部' : '只看未配'}
            </button>
            <button
              type="button"
              disabled={locked || view.missingFurnishing === 0}
              onClick={() => configureAllFurnishing(room.id)}
              data-testid="furnishing-complete-all"
              className="mw-btn mw-btn-primary"
            >
              一键全部配完
            </button>
          </div>
        }
      >
        <p className="mb-3 text-[12.5px] text-mw-ink2">
          清单来源：<span className="font-medium text-mw-ink">{FURNISHING_LIST_NAME}</span>
          。该清单目前只有样稿，品牌型号为拍板项未给，逐项标「待采集」。
        </p>
        {locked ? (
          <p className="mb-3 text-[12.5px] text-mw-dangerInk" data-testid="furnishing-locked">
            房间已在租，家具家电清单已随交接单固化，不可修改。
          </p>
        ) : null}
        <div className="overflow-x-auto">
          <table className="mw-table" data-testid="furnishing-table">
            <thead>
              <tr>
                <th>已配</th>
                <th>名称</th>
                <th>类别</th>
                <th>数量</th>
                <th>品牌型号</th>
                <th>备注</th>
              </tr>
            </thead>
            <tbody>
              {visibleFurnishing.map((item) => (
                <tr key={item.id} data-testid={`furnishing-row-${item.id}`}>
                  <td>
                    <input
                      type="checkbox"
                      checked={item.configured}
                      disabled={locked}
                      aria-label={`${item.name} 是否已配`}
                      data-testid={`furnishing-check-${item.id}`}
                      onChange={() => toggleFurnitureItem(room.id, item.id)}
                      className="h-4 w-4 accent-mw-cobalt"
                    />
                  </td>
                  <td className="text-mw-ink">{item.name}</td>
                  <td className="text-mw-ink2">{item.category}</td>
                  <td className="tabular-nums text-mw-ink2">{item.quantity}</td>
                  <td className="text-mw-ink2">
                    <span className="inline-flex items-center gap-1.5">
                      {item.brandModel ?? '—'}
                      <PendingBadge label="待采集" plain />
                    </span>
                  </td>
                  <td className="text-mw-ink2">{item.note ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {visibleFurnishing.length === 0 ? (
          <p className="mt-3 text-[12.5px] text-mw-ink3">没有未配置的家具家电。</p>
        ) : null}
      </SectionCard>

      <div className="grid gap-4 lg:grid-cols-2">
        <SectionCard title="宽带与门锁">
          <div className="flex flex-col gap-3">
            <div className="mw-well flex items-center justify-between gap-3 p-3">
              <div className="flex flex-col gap-0.5">
                <span className="flex items-center gap-1.5 text-[13.5px] font-medium text-mw-ink">
                  <Wifi className="h-3.5 w-3.5 text-mw-ink3" />
                  宽带
                </span>
                <span className="text-[12.5px] text-mw-ink2" data-testid="room-broadband">
                  {room.broadband.registered
                    ? `${room.broadband.account}（${room.broadband.registeredAt} 登记）`
                    : '未登记'}
                </span>
              </div>
              <button
                type="button"
                disabled={room.broadband.registered}
                onClick={() => registerBroadband(room.id)}
                data-testid="room-register-broadband"
                className="mw-btn mw-btn-outline"
              >
                登记宽带
              </button>
            </div>
            <div className="mw-well flex items-center justify-between gap-3 p-3">
              <div className="flex flex-col gap-0.5">
                <span className="flex items-center gap-1.5 text-[13.5px] font-medium text-mw-ink">
                  <Lock className="h-3.5 w-3.5 text-mw-ink3" />
                  门锁
                </span>
                <span className="text-[12.5px] text-mw-ink2" data-testid="room-doorlock">
                  {room.doorLock.enabled
                    ? `${room.doorLock.password}（${room.doorLock.issuedAt} 下发）`
                    : '未下发'}
                </span>
              </div>
              <button
                type="button"
                disabled={room.doorLock.enabled}
                onClick={() => issueDoorLock(room.id)}
                data-testid="room-issue-doorlock"
                className="mw-btn mw-btn-outline"
              >
                下发门锁密码
              </button>
            </div>
          </div>
        </SectionCard>

        {!prototype && pricingDetail ? (
          <RoomPricingPanel initialDetail={pricingDetail} />
        ) : (
          <SectionCard title="定价与招租">
          {locked ? (
            <div className="flex flex-col gap-2 text-[13px] text-mw-ink2">
              <p>房间已在租，租金已由合同锁定，不可修改。</p>
              {contract ? (
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                  <dt className="text-mw-ink3">合同号</dt>
                  <dd className="text-mw-ink">{contract.id}</dd>
                  <dt className="text-mw-ink3">合同期</dt>
                  <dd className="tabular-nums text-mw-ink">
                    {contract.startDate} 至 {contract.endDate}
                  </dd>
                  <dt className="text-mw-ink3">合同月租</dt>
                  <dd className="tabular-nums text-mw-ink">¥{formatMoney(contract.monthlyRent)}</dd>
                  <dt className="text-mw-ink3">备案</dt>
                  <dd className="text-mw-ink">{contract.filingStatus}</dd>
                </dl>
              ) : null}
              {tenant && masked ? (
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                  <dt className="text-mw-ink3">租客档案</dt>
                  <dd className="text-mw-ink">{tenant.label}</dd>
                  <dt className="text-mw-ink3">姓名（脱敏）</dt>
                  <dd className="text-mw-ink">{masked.name}</dd>
                  <dt className="text-mw-ink3">证件号（脱敏）</dt>
                  <dd className="tabular-nums text-mw-ink">{masked.idCard}</dd>
                  <dt className="text-mw-ink3">手机号（脱敏）</dt>
                  <dd className="tabular-nums text-mw-ink">{masked.phone}</dd>
                </dl>
              ) : null}
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1">
                <span className="text-[12px] text-mw-ink3">
                  月租（元/月）
                  {suggestion ? ` · 建议 ${suggestion}（${room.area} ㎡ × ${room.exampleUnitPrice} 元/㎡）` : ''}
                </span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={rentInput}
                  onChange={(event) => setRentInput(event.target.value)}
                  placeholder="例如 1200.00"
                  aria-label="月租"
                  data-testid="room-rent-input"
                  className="mw-input w-[200px] tabular-nums"
                />
              </label>
              {room.area === EXAMPLE_AREA ? (
                <button
                  type="button"
                  onClick={() => setRentInput(EXAMPLE_MONTHLY_RENT)}
                  data-testid="room-rent-example"
                  className="mw-btn mw-btn-outline w-fit"
                >
                  按算例口径填入 {EXAMPLE_MONTHLY_RENT}（{EXAMPLE_AREA} ㎡ × {EXAMPLE_UNIT_PRICE} 元/㎡）
                </button>
              ) : null}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!room.furnishingCompleted}
                  onClick={() => priceRoom(room.id, rentInput)}
                  data-testid="room-price-submit"
                  title={room.furnishingCompleted ? undefined : view.blockReason ?? undefined}
                  className="mw-btn mw-btn-primary"
                >
                  确认定价并置为可租
                </button>
                {view.canList ? (
                  <Link
                    href={`/contracts/new?roomId=${room.id}`}
                    data-testid="room-go-sign"
                    className="mw-btn mw-btn-outline"
                  >
                    去签约
                  </Link>
                ) : (
                  <span
                    aria-disabled="true"
                    title={view.blockReason ?? undefined}
                    data-testid="room-go-sign-disabled"
                    className="mw-btn mw-btn-outline cursor-not-allowed opacity-55"
                  >
                    去签约
                  </span>
                )}
              </div>
              {view.blockReason ? (
                <p className="text-[12.5px] text-mw-dangerInk" data-testid="room-block-reason">
                  {view.blockReason}
                </p>
              ) : (
                <p className="flex items-center gap-1.5 text-[12.5px] text-mw-successInk" data-testid="room-can-list">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  房间已配完并定价，可招租。
                </p>
              )}
            </div>
          )}
          </SectionCard>
        )}
      </div>

      {prototype && pricingDetail ? (
        <RoomPricingPanel
          initialDetail={pricingDetail}
          prototypeMode
          onPrototypeSubmit={(monthlyRent, unitPrice, reason) => {
            const prevRent = room.monthlyRent ?? '0.00';
            priceRoom(room.id, monthlyRent);
            setAuditLogsByRoom((prev) => ({
              ...prev,
              [room.id]: [
                {
                  id: `audit-pricing-${room.id}-${(prev[room.id]?.length ?? 0) + 1}`,
                  occurredAt: '2026-12-08T08:30:00Z',
                  actorName: '测试-勿用-租赁负责人',
                  actionCode: 'pricing:room_rent_update',
                  actionLabel: '房间租金定价提交',
                  resourceType: 'ROOM',
                  resourceId: room.id,
                  outcome: 'SUCCESS',
                  beforeSummary: prevRent === '0.00' ? '未定价' : `${prevRent} 元/月`,
                  afterSummary: `${unitPrice} 元/㎡/月 → ${monthlyRent} 元/月`,
                  amountBefore: prevRent,
                  amountAfter: monthlyRent,
                  reason,
                },
                ...(prev[room.id] ?? []),
              ],
            }));
          }}
        />
      ) : null}

      <SectionCard title="操作审计时间轴（P-03）" testId="room-audit-section">
        <AuditTimeline entries={auditEntries} />
      </SectionCard>
    </div>
  );
}
