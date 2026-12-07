'use client';

import React, { Suspense, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Sparkles } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import {
  EmptyState,
  Field,
  Money,
  PageHeader,
  PendingBadge,
  SectionCard,
  StatusPill,
} from '@/components/prototype/ui';
import { createContract, previewContract, type ContractDraft } from '@/prototype/contract-actions';
import { roomBlockReason } from '@/prototype/rules';
import { usePrototypeState } from '@/prototype/store';
import type { EarnestApplied } from '@/prototype/types';

/** 需求基线 §3.1 算例签约日：3/10 签约 → 第二期 6/10–9/9、5/26 前交。 */
const EXAMPLE_SIGN_DATE = '2026-03-10';
/** 算例房间：75.00 ㎡ × 16.00 元/㎡ = 月租 1200.00。 */
const EXAMPLE_ROOM_ID = '15-01-05';

const EARNEST_OPTIONS = [
  { value: 'RENT', label: '定金抵扣房租' },
  { value: 'DEPOSIT', label: '定金抵押金' },
];

function ContractNewForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { dataset } = usePrototypeState();

  const signableRooms = useMemo(
    () => dataset.rooms.filter((room) => roomBlockReason(room) === null),
    [dataset.rooms],
  );
  const leasedTenantIds = useMemo(
    () =>
      new Set(
        dataset.contracts
          .filter((contract) => contract.status !== 'TERMINATED')
          .map((contract) => contract.tenantId),
      ),
    [dataset.contracts],
  );
  const signableTenants = useMemo(
    () =>
      dataset.tenants.filter(
        (tenant) => tenant.stage === 'APPROVED' && !leasedTenantIds.has(tenant.id),
      ),
    [dataset.tenants, leasedTenantIds],
  );

  const requestedRoomId = searchParams.get('roomId') ?? '';
  const requestedRoom = dataset.rooms.find((room) => room.id === requestedRoomId) ?? null;
  const requestedBlocked = requestedRoom ? roomBlockReason(requestedRoom) : null;

  const [draft, setDraft] = useState<ContractDraft>(() => ({
    roomId: requestedRoom && requestedBlocked === null ? requestedRoom.id : '',
    tenantId: signableTenants[0]?.id ?? '',
    signDate: EXAMPLE_SIGN_DATE,
    earnestApplied: 'RENT',
  }));

  const patch = (next: Partial<ContractDraft>) =>
    setDraft((previous) => ({ ...previous, ...next }));

  // previewContract 是纯读 store 的推导，组件订阅了同一个 store，渲染时直接算即可。
  const preview = previewContract(draft);

  /** 填入需求基线 §3.1 的算例：15-01-05、月租 1200、3/10 签约、定金抵房租。 */
  const fillExample = () => {
    setDraft({
      roomId: EXAMPLE_ROOM_ID,
      tenantId: signableTenants[0]?.id ?? '',
      signDate: EXAMPLE_SIGN_DATE,
      earnestApplied: 'RENT',
    });
  };

  const submit = () => {
    const result = createContract(draft);
    if (result.ok && result.id) router.push(`/contracts/${result.id}`);
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="新签合同"
        subtitle="季付、租期 1 年 4 期；签约只生成合同与四期账单，签约当天收款是独立一步。"
        badges={<StatusPill tone="info">原型演示</StatusPill>}
        actions={
          <>
            <button
              type="button"
              onClick={fillExample}
              data-testid="contract-fill-example"
              className="mw-btn mw-btn-outline"
            >
              <Sparkles className="h-3.5 w-3.5" />
              填入算例数据
            </button>
            <Link href="/contracts" className="mw-btn mw-btn-outline">
              <ArrowLeft className="h-3.5 w-3.5" />
              返回合同管理
            </Link>
          </>
        }
      />

      {requestedRoom && requestedBlocked ? (
        <div
          data-testid="contract-new-blocked"
          className="rounded-[10px] border border-[#f5c6c6] bg-[#fdeeee] px-3 py-2 text-[12.5px] text-[#a92a2a]"
        >
          房间 {requestedRoom.id} 不可签约：{requestedBlocked}
        </div>
      ) : null}

      <SectionCard title="签约要素" testId="contract-new-form">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="房间（仅可租）">
            <MwSelect
              aria-label="签约房间"
              value={draft.roomId}
              options={signableRooms.map((room) => ({
                value: room.id,
                label: `${room.id} · ${room.layout} · ${room.area} ㎡ · 月租 ${room.monthlyRent}`,
              }))}
              onChange={(event) => patch({ roomId: event.target.value })}
              className="w-full"
            />
          </Field>
          <Field label="承租人（仅终审通过且名下无在租合同）">
            <MwSelect
              aria-label="签约承租人"
              value={draft.tenantId}
              options={signableTenants.map((tenant) => ({
                value: tenant.id,
                label: `${tenant.label} · ${tenant.id}`,
              }))}
              onChange={(event) => patch({ tenantId: event.target.value })}
              className="w-full"
            />
          </Field>
          <Field label="签约日">
            <input
              type="date"
              value={draft.signDate}
              onChange={(event) => patch({ signDate: event.target.value })}
              aria-label="签约日"
              data-testid="contract-new-signdate"
              className="mw-input w-full tabular-nums"
            />
          </Field>
          <Field label="定金抵扣方向">
            <MwSelect
              aria-label="定金抵扣方向"
              value={draft.earnestApplied}
              options={EARNEST_OPTIONS}
              onChange={(event) => patch({ earnestApplied: event.target.value as EarnestApplied })}
              className="w-full"
            />
          </Field>
        </div>
        <p className="mt-3 text-[12px] text-[#4f5368]">
          签约日默认取算例日期 {EXAMPLE_SIGN_DATE}，用来复现「3/10 签约、第二期 6/10–9/9、5/26 前交」。
        </p>
      </SectionCard>

      {preview ? (
        <>
          <SectionCard
            title="账期预览"
            extra={<StatusPill tone="neutral">合同到期日 {preview.endDate}</StatusPill>}
            testId="contract-preview-card"
          >
            <div className="overflow-x-auto">
              <table className="mw-table" data-testid="contract-preview-periods">
                <thead>
                  <tr>
                    <th>期次</th>
                    <th>账期起</th>
                    <th>账期止</th>
                    <th>到期交费日</th>
                    <th>应缴</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.periods.map((period) => (
                    <tr key={period.periodNo} data-testid={`contract-preview-period-${period.periodNo}`}>
                      <td className="font-medium text-[#191b2e]">第 {period.periodNo} 期</td>
                      <td className="tabular-nums text-[#4f5368]">{period.start}</td>
                      <td className="tabular-nums text-[#4f5368]">{period.end}</td>
                      <td className="tabular-nums text-[#4f5368]">{period.dueDate}</td>
                      <td className="text-right">
                        <Money value={period.amount} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-[12px] text-[#4f5368]">
              第 1 期到期交费日 = 签约当天；其余各期为账期起 − 15 天。月租 {preview.monthlyRent} 元 × 3 个月 = 每期{' '}
              {preview.periods[0].amount} 元。
            </p>
          </SectionCard>

          <SectionCard
            title="签约当天收款预览"
            extra={<PendingBadge label="押金定金口径待确认" />}
            testId="contract-preview-cash-card"
          >
            <ul className="flex flex-col gap-1.5 text-[12.5px] text-[#4f5368]">
              {preview.signingLines.map((line) => (
                <li key={line.label} className="flex items-center justify-between gap-3">
                  <span>{line.label}</span>
                  <Money value={line.amount} />
                </li>
              ))}
            </ul>
            <div className="mt-3 flex items-center justify-between border-t border-[#e8eef5] pt-3">
              <span className="text-[13px] font-medium text-[#191b2e]">签约当天实收</span>
              <Money value={preview.cashAmount} className="text-[16px]" testId="contract-preview-cash" />
            </div>
          </SectionCard>
        </>
      ) : (
        <EmptyState
          title="先选一个可租房间"
          description="房间必须家具家电配完且已定价，账期与签约当天收款明细才会算出来。"
        />
      )}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={submit}
          disabled={!preview}
          data-testid="contract-submit"
          className="mw-btn mw-btn-primary disabled:cursor-not-allowed disabled:opacity-50"
        >
          确认签约
        </button>
        <span className="text-[12px] text-[#8b8fa3]">
          签约后房间转在租、备案状态为「待录入」，四期账单同时生成（全部未收）。
        </span>
      </div>
    </div>
  );
}

export default function ContractNewPage() {
  return (
    <Suspense fallback={null}>
      <ContractNewForm />
    </Suspense>
  );
}
