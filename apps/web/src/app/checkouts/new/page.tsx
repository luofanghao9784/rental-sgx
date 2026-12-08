'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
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
import {
  HOUSE_ISSUE_REASONS,
  createCheckout,
  noticeWarning,
  type CheckoutDraft,
} from '@/prototype/checkout-actions';
import { diffDays } from '@/prototype/date';
import { usePrototypeState } from '@/prototype/store';
import type { CheckoutReason } from '@/prototype/types';

/** 流程 E 主演示合同：15-01-03，2025-12-10 签约，2026-12-09 到期，四期全部已收。 */
const EXAMPLE_CONTRACT_ID = 'C-C';

const REASON_OPTIONS = [
  { value: '合同到期', label: '合同到期' },
  { value: '提前退租', label: '提前退租' },
  { value: '换房', label: '换房' },
  { value: '房屋问题', label: '房屋问题' },
];

export default function CheckoutNewPage() {
  const router = useRouter();
  const { dataset, today } = usePrototypeState();

  const eligibleContracts = useMemo(
    () =>
      dataset.contracts.filter(
        (contract) =>
          contract.status !== 'TERMINATED' &&
          !dataset.checkouts.some((checkout) => checkout.contractId === contract.id),
      ),
    [dataset.contracts, dataset.checkouts],
  );

  const [draft, setDraft] = useState<CheckoutDraft>(() => {
    const first = eligibleContracts[0];
    return {
      contractId: first?.id ?? '',
      reason: '合同到期',
      expectedDate: first?.endDate ?? today,
      refundAccount: '测试-勿用·退款账户-庚',
      houseIssueReason: '',
    };
  });

  const patch = (next: Partial<CheckoutDraft>) =>
    setDraft((previous) => ({ ...previous, ...next }));

  const contract = dataset.contracts.find((item) => item.id === draft.contractId) ?? null;
  const daysToEnd = contract ? diffDays(today, contract.endDate) : 0;
  const warning = contract ? noticeWarning(daysToEnd) : null;
  const needsHouseIssue = HOUSE_ISSUE_REASONS.includes(draft.reason);

  /** 填入需求基线 §3.4 / §3.5 的算例：合同 C-C、合同到期、押金 1000 元。 */
  const fillExample = () => {
    const example =
      eligibleContracts.find((item) => item.id === EXAMPLE_CONTRACT_ID) ?? eligibleContracts[0];
    if (!example) return;
    setDraft({
      contractId: example.id,
      reason: '合同到期',
      expectedDate: example.endDate,
      refundAccount: '测试-勿用·退款账户-庚',
      houseIssueReason: '',
    });
  };

  const submit = () => {
    const result = createCheckout(draft);
    if (result.ok && result.id) router.push(`/checkouts/${result.id}`);
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="发起退租"
        subtitle="退租需提前 30 天申请；退租单生成后进入「待验房」，验房完成后才进入四级审批。"
        badges={<StatusPill tone="info">原型演示</StatusPill>}
        actions={
          <>
            <button
              type="button"
              onClick={fillExample}
              data-testid="checkout-fill-example"
              className="mw-btn mw-btn-outline"
            >
              <Sparkles className="h-3.5 w-3.5" />
              填入算例数据
            </button>
            <Link href="/checkouts" className="mw-btn mw-btn-outline">
              <ArrowLeft className="h-3.5 w-3.5" />
              返回退租管理
            </Link>
          </>
        }
      />

      {eligibleContracts.length === 0 ? (
        <EmptyState
          title="没有可发起退租的合同"
          description="所有在租合同都已经有退租单，或者已被终止。"
        />
      ) : (
        <>
          <SectionCard title="退租要素" testId="checkout-new-form">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="合同（仅在租且无退租单）">
                <MwSelect
                  aria-label="退租合同"
                  value={draft.contractId}
                  options={eligibleContracts.map((item) => ({
                    value: item.id,
                    label: `${item.id} · ${item.roomId} · 到期 ${item.endDate}`,
                  }))}
                  onChange={(event) => {
                    const next = dataset.contracts.find(
                      (item) => item.id === event.target.value,
                    );
                    patch({
                      contractId: event.target.value,
                      expectedDate: next?.endDate ?? draft.expectedDate,
                    });
                  }}
                  className="w-full"
                />
              </Field>
              <Field label="退租原因">
                <MwSelect
                  aria-label="退租原因"
                  value={draft.reason}
                  options={REASON_OPTIONS}
                  onChange={(event) => patch({ reason: event.target.value as CheckoutReason })}
                  className="w-full"
                />
              </Field>
              <Field label="预计退租日">
                <input
                  type="date"
                  value={draft.expectedDate}
                  onChange={(event) => patch({ expectedDate: event.target.value })}
                  aria-label="预计退租日"
                  data-testid="checkout-new-expected"
                  className="mw-input w-full tabular-nums"
                />
              </Field>
              <Field label="退款账户">
                <input
                  value={draft.refundAccount}
                  onChange={(event) => patch({ refundAccount: event.target.value })}
                  placeholder="测试-勿用·退款账户-XX"
                  aria-label="退款账户"
                  data-testid="checkout-new-account"
                  className="mw-input w-full"
                />
              </Field>
            </div>

            {needsHouseIssue ? (
              <div className="mt-3">
                <Field label="房屋问题原因（换房 / 房屋问题必填）">
                  <input
                    value={draft.houseIssueReason}
                    onChange={(event) => patch({ houseIssueReason: event.target.value })}
                    placeholder="测试-勿用·房屋问题：……"
                    aria-label="房屋问题原因"
                    data-testid="checkout-new-house-issue"
                    className="mw-input w-full"
                  />
                </Field>
              </div>
            ) : null}

            {warning ? (
              <p
                data-testid="checkout-new-notice-warning"
                className="mt-3 rounded-[8px] border border-mw-warningBorder bg-mw-warningBg px-3 py-2 text-[13px] text-mw-warningInk"
              >
                {warning}
              </p>
            ) : null}
          </SectionCard>

          {contract ? (
            <SectionCard
              title="合同概况"
              extra={<PendingBadge label="押金定金口径待确认" />}
              testId="checkout-new-contract"
            >
              <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="房间">{contract.roomId}</Field>
                <Field label="起止">
                  {contract.startDate} ~ {contract.endDate}
                </Field>
                <Field label="月租">
                  <Money value={contract.monthlyRent} />
                </Field>
                <Field label="押金 / 已收押金">
                  <Money value={contract.deposit} /> / <Money value={contract.depositPaid} />
                </Field>
              </dl>
              <p className="mt-3 text-[12.5px] text-mw-ink2">
                验房后按「押金 − 欠费 − 逾期违约金 − 损坏赔付 − 清洁费 + 电费余额」结算；退款截止 = 验房日 + 7 天。
              </p>
            </SectionCard>
          ) : null}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={submit}
              disabled={!contract}
              data-testid="checkout-submit"
              className="mw-btn mw-btn-primary disabled:cursor-not-allowed disabled:opacity-50"
            >
              发起退租
            </button>
            <span className="text-[12.5px] text-mw-ink3">
              退租单生成后状态为「待验房」，审批链四个节点全部待签。
            </span>
          </div>
        </>
      )}
    </div>
  );
}
