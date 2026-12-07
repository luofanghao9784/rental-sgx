'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, Banknote, FileCheck2 } from 'lucide-react';
import { BillStatePill, ContractStatusPill, FilingPill } from '@/components/prototype/bill-state';
import {
  EmptyState,
  Field,
  Money,
  PageHeader,
  PendingBadge,
  SectionCard,
  StatusPill,
} from '@/components/prototype/ui';
import { collectSigning, registerFiling } from '@/prototype/contract-actions';
import { formatRate } from '@/prototype/format';
import { roleName } from '@/prototype/role';
import { contractView, maskedTenant } from '@/prototype/selectors';
import { usePrototypeState } from '@/prototype/store';

export default function ContractDetailPage() {
  const params = useParams<{ contractId: string }>();
  const contractId = decodeURIComponent(params.contractId);
  const { dataset, today, role } = usePrototypeState();
  const [filingNo, setFilingNo] = useState('');

  const contract = dataset.contracts.find((item) => item.id === contractId);

  if (!contract) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader
          title="合同不存在"
          badges={<StatusPill tone="danger">未找到</StatusPill>}
          actions={
            <Link href="/contracts" className="mw-btn mw-btn-outline">
              <ArrowLeft className="h-3.5 w-3.5" />
              返回合同管理
            </Link>
          }
        />
        <EmptyState title={`没有编号为 ${contractId} 的合同`} description="从合同管理列表重新进入。" />
      </div>
    );
  }

  const view = contractView(dataset, contract, today);
  const tenant = dataset.tenants.find((item) => item.id === contract.tenantId);
  const masked = tenant ? maskedTenant(tenant) : null;
  const collections = dataset.collections.filter((item) => item.contractId === contract.id);
  const signingCollected = collections.some((item) => item.id === `${contract.id}-COL-SIGN`);
  const canCollect = role === 'FINANCE' && !signingCollected;

  const submitFiling = () => {
    const result = registerFiling(contract.id, filingNo);
    if (result.ok) setFilingNo('');
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={`合同 ${contract.id}`}
        subtitle={`房间 ${contract.roomId} · ${contract.startDate} ~ ${contract.endDate} · 季付 4 期`}
        badges={
          <>
            <ContractStatusPill status={contract.status} testId="contract-status" />
            <FilingPill status={contract.filingStatus} testId="contract-filing-status" />
            <StatusPill tone="info">原型演示</StatusPill>
          </>
        }
        actions={
          <Link href="/contracts" className="mw-btn mw-btn-outline">
            <ArrowLeft className="h-3.5 w-3.5" />
            返回合同管理
          </Link>
        }
      />

      <SectionCard title="基本信息" testId="contract-basic">
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="房间">
            <Link
              href={`/rooms/${contract.roomId}`}
              className="text-[#245ce5] hover:text-[#1949c7]"
              data-testid="contract-room-link"
            >
              {contract.roomId}
            </Link>
          </Field>
          <Field label="承租人（档案标识）">{tenant ? tenant.label : contract.tenantId}</Field>
          <Field label="姓名（脱敏）">{masked ? masked.name : '—'}</Field>
          <Field label="证件号（脱敏）">{masked ? masked.idCard : '—'}</Field>
          <Field label="签约日">{contract.signDate}</Field>
          <Field label="起止">{contract.startDate} ~ {contract.endDate}</Field>
          <Field label="月租">
            <Money value={contract.monthlyRent} />
          </Field>
          <Field label="押金 / 已收押金">
            <Money value={contract.deposit} /> / <Money value={contract.depositPaid} testId="contract-deposit-paid" />
          </Field>
          <Field label="定金 / 抵扣方向">
            <Money value={contract.earnestMoney} /> /{' '}
            {contract.earnestApplied === 'RENT' ? '抵房租' : '抵押金'}
          </Field>
          <Field label="付款方式">{contract.paymentCycle}，提前 {contract.payAheadDays} 天交租</Field>
          <Field label="逾期日费率">{formatRate(contract.overdueDailyRate)} / 天</Field>
          <Field label="续租提醒日">{view.renewReminderDate}</Field>
          <Field label="距到期">{view.daysToEnd} 天</Field>
        </dl>
      </SectionCard>

      <SectionCard
        title="签约当天收款"
        extra={<PendingBadge label="押金定金口径待确认" />}
        testId="contract-signing-card"
      >
        <p className="mb-3 text-[12px] text-[#4f5368]">
          实收 = 第一期房租 + 押金 − 定金。收款是独立一步，只允许财务执行，且带幂等键，重复提交会被拦截。
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!canCollect}
            onClick={() => collectSigning(contract.id)}
            data-testid="contract-collect-signing"
            className="mw-btn mw-btn-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Banknote className="h-3.5 w-3.5" />
            登记签约收款
          </button>
          {signingCollected ? (
            <span className="text-[12px] text-[#1b7a45]" data-testid="contract-collect-done">
              签约收款已入账，无需重复操作。
            </span>
          ) : role === 'FINANCE' ? null : (
            <span className="text-[12px] text-[#a92a2a]" data-testid="contract-collect-locked">
              收款与减免由财务执行，当前角色是「{roleName(role)}」，到 /login 切换。
            </span>
          )}
        </div>
      </SectionCard>

      <SectionCard title="账期与账单" testId="contract-bills-card">
        <div className="overflow-x-auto">
          <table className="mw-table" data-testid="contract-bills-table">
            <thead>
              <tr>
                <th>期次</th>
                <th>账期</th>
                <th>到期交费日</th>
                <th>应收</th>
                <th>已收</th>
                <th>已减免</th>
                <th>欠款</th>
                <th>逾期天数</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {view.bills.map((bill) => (
                <tr key={bill.bill.id} data-testid={`contract-bill-row-${bill.bill.id}`}>
                  <td className="font-medium text-[#191b2e]">第 {bill.bill.periodNo} 期</td>
                  <td className="tabular-nums text-[#4f5368]">
                    {bill.bill.periodStart} ~ {bill.bill.periodEnd}
                  </td>
                  <td className="tabular-nums text-[#4f5368]">{bill.bill.dueDate}</td>
                  <td className="text-right">
                    <Money value={bill.receivable} />
                  </td>
                  <td className="text-right">
                    <Money value={bill.received} />
                  </td>
                  <td className="text-right">
                    <Money value={bill.waived} />
                  </td>
                  <td className="text-right">
                    <Money value={bill.debt} testId={`contract-bill-debt-${bill.bill.id}`} />
                  </td>
                  <td className="tabular-nums text-[#4f5368]">{bill.overdueDays} 天</td>
                  <td>
                    <BillStatePill state={bill.state} testId={`contract-bill-state-${bill.bill.id}`} />
                  </td>
                  <td>
                    <Link
                      href={`/bills/${bill.bill.id}`}
                      className="text-[12px] font-medium text-[#245ce5] hover:text-[#1949c7]"
                    >
                      账单详情
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-end gap-4 border-t border-[#e8eef5] pt-3 text-[12.5px] text-[#4f5368]">
          <span>
            应收合计 <Money value={view.totalReceivable} />
          </span>
          <span>
            已收合计 <Money value={view.totalReceived} />
          </span>
          <span>
            欠款合计 <Money value={view.totalDebt} testId="contract-total-debt" />
          </span>
        </div>
      </SectionCard>

      <SectionCard title="备案" testId="contract-filing-card">
        {contract.filingStatus === '已录入' ? (
          <p className="text-[12.5px] text-[#1b7a45]" data-testid="contract-filing-done">
            备案已录入：{contract.filingNo}
          </p>
        ) : (
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1">
              <span className="text-[11.5px] text-[#8b8fa3]">备案号</span>
              <input
                value={filingNo}
                onChange={(event) => setFilingNo(event.target.value)}
                placeholder="测试-勿用·备案号-XX"
                aria-label="备案号"
                data-testid="contract-filing-no"
                className="mw-input w-[240px]"
              />
            </label>
            <button
              type="button"
              onClick={submitFiling}
              data-testid="contract-filing-submit"
              className="mw-btn mw-btn-primary"
            >
              <FileCheck2 className="h-3.5 w-3.5" />
              录入备案
            </button>
          </div>
        )}
      </SectionCard>

      <SectionCard title="收款记录" testId="contract-collections-card">
        {collections.length === 0 ? (
          <p className="text-[12px] text-[#8b8fa3]">该合同还没有收款记录。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="mw-table" data-testid="contract-collections-table">
              <thead>
                <tr>
                  <th>收款单号</th>
                  <th>关联账单</th>
                  <th>金额</th>
                  <th>方式</th>
                  <th>收款人</th>
                  <th>日期</th>
                  <th>幂等键</th>
                </tr>
              </thead>
              <tbody>
                {collections.map((item) => (
                  <tr key={item.id} data-testid={`contract-collection-row-${item.id}`}>
                    <td className="font-medium text-[#191b2e]">{item.id}</td>
                    <td className="text-[#4f5368]">{item.billId ?? '—'}</td>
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
