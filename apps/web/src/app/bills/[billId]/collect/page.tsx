'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, Banknote } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import { Field, Money, PageHeader, SectionCard, StatusPill } from '@/components/prototype/ui';
import { collectBill } from '@/prototype/contract-actions';
import { roleName } from '@/prototype/role';
import { billView } from '@/prototype/selectors';
import { usePrototypeState } from '@/prototype/store';

const METHOD_OPTIONS = [
  { value: '银行转账', label: '银行转账' },
  { value: '微信', label: '微信' },
  { value: '支付宝', label: '支付宝' },
  { value: '现金', label: '现金' },
];

export default function BillCollectPage() {
  const params = useParams<{ billId: string }>();
  const router = useRouter();
  const billId = decodeURIComponent(params.billId);
  const { dataset, today, role } = usePrototypeState();

  const bill = dataset.bills.find((item) => item.id === billId);
  const [amount, setAmount] = useState(() => (bill ? billView(bill, today).debt : ''));
  const [method, setMethod] = useState('银行转账');
  const [key, setKey] = useState(() => `idem-collect-${billId}-${dataset.collections.length + 1}`);

  if (!bill) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader
          title="账单不存在"
          badges={<StatusPill tone="danger">未找到</StatusPill>}
          actions={
            <Link href="/bills" className="mw-btn mw-btn-outline">
              <ArrowLeft className="h-3.5 w-3.5" />
              返回账单管理
            </Link>
          }
        />
      </div>
    );
  }

  const view = billView(bill, today);
  const settled = view.debt === '0.00';
  const canCollect = role === 'FINANCE' && !settled;

  const submit = () => {
    const result = collectBill({ billId: bill.id, amount, method, idempotencyKey: key });
    if (result.ok) router.push(`/bills/${bill.id}`);
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={`账单收款 ${bill.id}`}
        subtitle={`合同 ${bill.contractId} · 房间 ${bill.roomId} · 第 ${bill.periodNo} 期`}
        badges={<StatusPill tone="info">原型演示</StatusPill>}
        actions={
          <Link href={`/bills/${bill.id}`} className="mw-btn mw-btn-outline">
            <ArrowLeft className="h-3.5 w-3.5" />
            返回账单详情
          </Link>
        }
      />

      <SectionCard title="当前欠款" testId="collect-summary">
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="应收">
            <Money value={view.receivable} />
          </Field>
          <Field label="已收">
            <Money value={view.received} />
          </Field>
          <Field label="已减免">
            <Money value={view.waived} />
          </Field>
          <Field label="欠款">
            <Money value={view.debt} testId="collect-debt" />
          </Field>
        </dl>
      </SectionCard>

      <SectionCard title="收款要素" testId="collect-form">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="收款金额（不得超过欠款）">
            <input
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              aria-label="收款金额"
              data-testid="collect-amount"
              className="mw-input w-full tabular-nums"
            />
          </Field>
          <Field label="收款方式">
            <MwSelect
              aria-label="收款方式"
              value={method}
              options={METHOD_OPTIONS}
              onChange={(event) => setMethod(event.target.value)}
              className="w-full"
            />
          </Field>
          <Field label="幂等键（≥16 位，重复提交会被拦截）">
            <input
              value={key}
              onChange={(event) => setKey(event.target.value)}
              aria-label="幂等键"
              data-testid="collect-key"
              className="mw-input w-full tabular-nums"
            />
          </Field>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!canCollect}
            onClick={submit}
            data-testid="collect-submit"
            className="mw-btn mw-btn-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Banknote className="h-3.5 w-3.5" />
            确认收款
          </button>
          {settled ? (
            <span className="text-[12.5px] text-mw-ink3" data-testid="collect-settled">
              账单已结清，无需收款。
            </span>
          ) : role === 'FINANCE' ? null : (
            <span className="text-[12.5px] text-mw-dangerInk" data-testid="collect-locked">
              收款与减免由财务执行，当前角色是「{roleName(role)}」，到 /login 切换。
            </span>
          )}
        </div>
      </SectionCard>
    </div>
  );
}
