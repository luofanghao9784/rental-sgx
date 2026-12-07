'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, Banknote, ShieldAlert } from 'lucide-react';
import { BillStatePill } from '@/components/prototype/bill-state';
import {
  EmptyState,
  Field,
  Money,
  PageHeader,
  SectionCard,
  StatusPill,
} from '@/components/prototype/ui';
import { waiveBill } from '@/prototype/contract-actions';
import { OVERDUE_TERMINABLE_AFTER_DAYS } from '@/prototype/rules';
import { ROLES, roleName } from '@/prototype/role';
import { billView, maskedTenant } from '@/prototype/selectors';
import { usePrototypeState } from '@/prototype/store';

/** 减免记录里的角色是字符串，列表里查不到就原样显示，不抛错。 */
function operatorLabel(key: string): string {
  return ROLES.find((item) => item.key === key)?.name ?? key;
}

export default function BillDetailPage() {
  const params = useParams<{ billId: string }>();
  const billId = decodeURIComponent(params.billId);
  const { dataset, today, role } = usePrototypeState();
  const [waiveAmount, setWaiveAmount] = useState('');
  const [waiveReason, setWaiveReason] = useState('');

  const bill = dataset.bills.find((item) => item.id === billId);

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
        <EmptyState title={`没有编号为 ${billId} 的账单`} description="从账单管理列表重新进入。" />
      </div>
    );
  }

  const view = billView(bill, today);
  const tenant = dataset.tenants.find((item) => item.id === bill.tenantId);
  const masked = tenant ? maskedTenant(tenant) : null;
  const collections = dataset.collections.filter((item) => item.billId === bill.id);
  const settled = view.debt === '0.00';
  const canWaive = role === 'FINANCE' && !settled;

  const submitWaive = () => {
    const result = waiveBill({ billId: bill.id, amount: waiveAmount, reason: waiveReason });
    if (result.ok) {
      setWaiveAmount('');
      setWaiveReason('');
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={`账单 ${bill.id}`}
        subtitle={`合同 ${bill.contractId} · 房间 ${bill.roomId} · 第 ${bill.periodNo} 期 ${bill.periodStart} ~ ${bill.periodEnd}`}
        badges={
          <>
            <BillStatePill state={view.state} testId="bill-state" />
            <StatusPill tone="info">原型演示</StatusPill>
          </>
        }
        actions={
          <>
            {settled ? null : (
              <Link
                href={`/bills/${bill.id}/collect`}
                className="mw-btn mw-btn-primary"
                data-testid="bill-go-collect"
              >
                <Banknote className="h-3.5 w-3.5" />
                去收款
              </Link>
            )}
            <Link href="/bills" className="mw-btn mw-btn-outline">
              <ArrowLeft className="h-3.5 w-3.5" />
              返回账单管理
            </Link>
          </>
        }
      />

      <SectionCard title="账单概要" testId="bill-basic">
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="承租人（档案标识）">{tenant ? tenant.label : bill.tenantId}</Field>
          <Field label="姓名（脱敏）">{masked ? masked.name : '—'}</Field>
          <Field label="证件号（脱敏）">{masked ? masked.idCard : '—'}</Field>
          <Field label="到期交费日">{bill.dueDate}</Field>
          <Field label="逾期天数">
            <span data-testid="bill-overdue-days">{view.overdueDays} 天</span>
          </Field>
          <Field label="应收">
            <Money value={view.receivable} testId="bill-receivable" />
          </Field>
          <Field label="已收">
            <Money value={view.received} testId="bill-received" />
          </Field>
          <Field label="已减免">
            <Money value={view.waived} testId="bill-waived" />
          </Field>
          <Field label="欠款">
            <Money value={view.debt} testId="bill-debt" />
          </Field>
          <Field label="发票">{bill.invoiceIssued ? '已开具' : bill.needInvoice ? '待开具' : '不需要'}</Field>
        </dl>

        {view.overdueDays > 0 ? (
          <div
            data-testid="bill-terminable"
            className={`mt-3 flex items-center gap-2 text-[12.5px] ${
              view.terminable ? 'text-[#a92a2a]' : 'text-[#4f5368]'
            }`}
          >
            <ShieldAlert className="h-4 w-4" />
            {view.terminable
              ? `逾期已满 ${OVERDUE_TERMINABLE_AFTER_DAYS} 天，可解约（本轮只展示标记，不做解约写操作）。`
              : `逾期未满 ${OVERDUE_TERMINABLE_AFTER_DAYS} 天，暂不可解约。`}
          </div>
        ) : null}
      </SectionCard>

      <SectionCard title="账单明细" testId="bill-items-card">
        <div className="overflow-x-auto">
          <table className="mw-table" data-testid="bill-items-table">
            <thead>
              <tr>
                <th>明细</th>
                <th>科目</th>
                <th>金额</th>
              </tr>
            </thead>
            <tbody>
              {view.items.map((item) => (
                <tr
                  key={item.id}
                  data-testid={item.kind === 'LATE_FEE' ? 'bill-late-fee-item' : `bill-item-${item.id}`}
                >
                  <td className="text-[#191b2e]">{item.label}</td>
                  <td className="text-[#4f5368]">{item.kind === 'LATE_FEE' ? '逾期违约金' : '房租'}</td>
                  <td className="text-right">
                    <Money value={item.amount} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex items-center justify-end gap-3 border-t border-[#e8eef5] pt-3 text-[12.5px] text-[#4f5368]">
          应收合计 <Money value={view.receivable} className="text-[15px]" />
        </div>
      </SectionCard>

      <SectionCard title="减免记录" testId="bill-waivers-card">
        {bill.waivers.length === 0 ? (
          <p className="mb-3 text-[12px] text-[#8b8fa3]">该账单还没有减免记录。</p>
        ) : (
          <div className="mb-3 overflow-x-auto">
            <table className="mw-table" data-testid="bill-waivers-table">
              <thead>
                <tr>
                  <th>减免单号</th>
                  <th>金额</th>
                  <th>原因</th>
                  <th>谁减的</th>
                  <th>角色</th>
                  <th>日期</th>
                </tr>
              </thead>
              <tbody>
                {bill.waivers.map((waiver) => (
                  <tr key={waiver.id} data-testid={`bill-waiver-row-${waiver.id}`}>
                    <td className="font-medium text-[#191b2e]">{waiver.id}</td>
                    <td className="text-right">
                      <Money value={waiver.amount} />
                    </td>
                    <td className="text-[#4f5368]">{waiver.reason}</td>
                    <td className="text-[#191b2e]" data-testid={`bill-waiver-operator-${waiver.id}`}>
                      {waiver.operator}
                    </td>
                    <td className="text-[#4f5368]">{operatorLabel(waiver.operatorRole)}</td>
                    <td className="tabular-nums text-[#4f5368]">{waiver.at}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex flex-col gap-2 border-t border-[#e8eef5] pt-3">
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[#8b8fa3]">减免金额</span>
              <input
                value={waiveAmount}
                onChange={(event) => setWaiveAmount(event.target.value)}
                placeholder="例如 120.00"
                aria-label="减免金额"
                data-testid="bill-waive-amount"
                className="mw-input w-[160px] tabular-nums"
              />
            </label>
            <label className="flex flex-1 flex-col gap-1">
              <span className="text-[11.5px] text-[#8b8fa3]">减免原因（必填）</span>
              <input
                value={waiveReason}
                onChange={(event) => setWaiveReason(event.target.value)}
                placeholder="测试-勿用·减免原因"
                aria-label="减免原因"
                data-testid="bill-waive-reason"
                className="mw-input w-full"
              />
            </label>
            <button
              type="button"
              disabled={!canWaive}
              onClick={submitWaive}
              data-testid="bill-waive-submit"
              className="mw-btn mw-btn-primary disabled:cursor-not-allowed disabled:opacity-50"
            >
              登记减免
            </button>
          </div>
          {settled ? (
            <span className="text-[12px] text-[#8b8fa3]" data-testid="bill-waive-settled">
              账单已结清，无需减免。
            </span>
          ) : role === 'FINANCE' ? null : (
            <span className="text-[12px] text-[#a92a2a]" data-testid="bill-waive-locked">
              收款与减免由财务执行，当前角色是「{roleName(role)}」，到 /login 切换。
            </span>
          )}
        </div>
      </SectionCard>

      <SectionCard title="收款记录" testId="bill-collections-card">
        {collections.length === 0 ? (
          <p className="text-[12px] text-[#8b8fa3]">该账单还没有收款记录。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="mw-table" data-testid="bill-collections-table">
              <thead>
                <tr>
                  <th>收款单号</th>
                  <th>金额</th>
                  <th>方式</th>
                  <th>收款人</th>
                  <th>日期</th>
                  <th>幂等键</th>
                </tr>
              </thead>
              <tbody>
                {collections.map((item) => (
                  <tr key={item.id} data-testid={`bill-collection-row-${item.id}`}>
                    <td className="font-medium text-[#191b2e]">{item.id}</td>
                    <td className="text-right">
                      <Money value={item.amount} />
                    </td>
                    <td className="text-[#4f5368]">{item.method}</td>
                    <td className="text-[#4f5368]">{item.operator}</td>
                    <td className="tabular-nums text-[#4f5368]">{item.at}</td>
                    <td className="tabular-nums text-[#8b8fa3]">{item.idempotencyKey}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>
    </div>
  );
}
