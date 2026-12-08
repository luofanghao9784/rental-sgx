'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, Banknote, ClipboardCheck, Sparkles } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import {
  ApprovalNodePill,
  CheckoutStatusPill,
} from '@/components/prototype/checkout-state';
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
  confirmRefund,
  submitInspection,
  type InspectionDraft,
} from '@/prototype/checkout-actions';
import { formatMoney } from '@/prototype/format';
import { roleName } from '@/prototype/role';
import { sumAmounts } from '@/prototype/rules';
import { checkoutView, maskedTenant } from '@/prototype/selectors';
import { usePrototypeState } from '@/prototype/store';

const NO_DAMAGE = '__NONE__';

export default function CheckoutDetailPage() {
  const params = useParams<{ checkoutId: string }>();
  const checkoutId = decodeURIComponent(params.checkoutId);
  const { dataset, today, role } = usePrototypeState();

  const checkout = dataset.checkouts.find((item) => item.id === checkoutId);
  const room = checkout ? dataset.rooms.find((item) => item.id === checkout.roomId) ?? null : null;

  const [draft, setDraft] = useState<InspectionDraft>(() => ({
    checkoutId,
    inspectionDate: checkout?.expectedDate ?? today,
    damagedItem: '餐桌',
    damageAmount: '200.00',
    notClean: true,
    electricityBalance: room?.electricityBalance ?? '0.00',
    conclusion: '测试-勿用·验房：餐桌损坏，退房不干净',
  }));

  if (!checkout) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader
          title="退租单不存在"
          badges={<StatusPill tone="danger">未找到</StatusPill>}
          actions={
            <Link href="/checkouts" className="mw-btn mw-btn-outline">
              <ArrowLeft className="h-3.5 w-3.5" />
              返回退租管理
            </Link>
          }
        />
        <EmptyState title={`没有编号为 ${checkoutId} 的退租单`} description="从退租管理列表重新进入。" />
      </div>
    );
  }

  const view = checkoutView(dataset, checkout, today, role);
  const tenant = dataset.tenants.find((item) => item.id === checkout.tenantId);
  const masked = tenant ? maskedTenant(tenant) : null;
  const canInspect = checkout.status === 'PENDING_INSPECTION' && role === 'LEASING';
  const inspection = checkout.inspection;

  /** 填入需求基线 §3.4 / §3.5 的算例：验房 12-09、损坏 200.00、清洁费 375.00、电费余额 85.50。 */
  const fillExample = () => {
    setDraft({
      checkoutId: checkout.id,
      inspectionDate: checkout.expectedDate,
      damagedItem: '餐桌',
      damageAmount: '200.00',
      notClean: true,
      electricityBalance: room?.electricityBalance ?? '85.50',
      conclusion: '测试-勿用·验房：餐桌损坏，退房不干净',
    });
  };

  const submitInspectionForm = () => {
    submitInspection({
      ...draft,
      checkoutId: checkout.id,
      damagedItem: draft.damagedItem === NO_DAMAGE ? '' : draft.damagedItem,
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={`退租单 ${checkout.id}`}
        subtitle={`合同 ${checkout.contractId} · 房间 ${checkout.roomId} · 原因「${checkout.reason}」`}
        badges={
          <>
            <CheckoutStatusPill status={checkout.status} testId="checkout-status" />
            {checkout.amountPendingConfirm ? <PendingBadge label="金额待确认（Q-08）" /> : null}
            <StatusPill tone="info">原型演示</StatusPill>
          </>
        }
        actions={
          <>
            <Link href={`/checkouts/${checkout.id}/approval`} className="mw-btn mw-btn-outline">
              <ClipboardCheck className="h-3.5 w-3.5" />
              审批页
            </Link>
            <Link href="/checkouts" className="mw-btn mw-btn-outline">
              <ArrowLeft className="h-3.5 w-3.5" />
              返回退租管理
            </Link>
          </>
        }
      />

      <SectionCard title="基本信息" testId="checkout-basic">
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="合同">
            <Link
              href={`/contracts/${checkout.contractId}`}
              className="text-mw-cobalt hover:text-mw-cobaltHover"
            >
              {checkout.contractId}
            </Link>
          </Field>
          <Field label="房间">
            <Link href={`/rooms/${checkout.roomId}`} className="text-mw-cobalt hover:text-mw-cobaltHover">
              {checkout.roomId}
            </Link>
          </Field>
          <Field label="承租人（档案标识）">{tenant ? tenant.label : checkout.tenantId}</Field>
          <Field label="姓名（脱敏）">{masked ? masked.name : '—'}</Field>
          <Field label="退租原因">{checkout.reason}</Field>
          <Field label="申请日 / 预计退租日">
            {checkout.applyDate} / {checkout.expectedDate}
          </Field>
          <Field label="退款账户">{checkout.refundAccount}</Field>
          <Field label="房屋问题原因">{checkout.houseIssueReason ?? '—'}</Field>
        </dl>
      </SectionCard>

      <SectionCard
        title="验房"
        extra={
          checkout.status === 'PENDING_INSPECTION' ? (
            <button
              type="button"
              onClick={fillExample}
              data-testid="checkout-inspection-fill-example"
              className="mw-btn mw-btn-outline"
            >
              <Sparkles className="h-3.5 w-3.5" />
              填入算例数据
            </button>
          ) : (
            <StatusPill tone="success">验房人 {inspection?.inspector}</StatusPill>
          )
        }
        testId="checkout-inspection-card"
      >
        {checkout.status === 'PENDING_INSPECTION' ? (
          <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="验房日（默认取预计退租日）">
                <input
                  type="date"
                  value={draft.inspectionDate}
                  onChange={(event) =>
                    setDraft((previous) => ({ ...previous, inspectionDate: event.target.value }))
                  }
                  aria-label="验房日"
                  data-testid="checkout-inspection-date"
                  className="mw-input w-full tabular-nums"
                />
              </Field>
              <Field label="损坏项（家具家电清单）">
                <MwSelect
                  aria-label="损坏项"
                  value={draft.damagedItem}
                  options={[
                    { value: NO_DAMAGE, label: '无损坏' },
                    ...(room?.furnishing ?? []).map((item) => ({
                      value: item.name,
                      label: `${item.name}（${item.category} × ${item.quantity}）`,
                    })),
                  ]}
                  onChange={(event) =>
                    setDraft((previous) => ({ ...previous, damagedItem: event.target.value }))
                  }
                  className="w-full"
                />
              </Field>
              <Field label="损坏赔付金额">
                <input
                  value={draft.damageAmount}
                  onChange={(event) =>
                    setDraft((previous) => ({ ...previous, damageAmount: event.target.value }))
                  }
                  aria-label="损坏赔付金额"
                  data-testid="checkout-inspection-damage"
                  className="mw-input w-full tabular-nums"
                />
              </Field>
              <Field label="电费余额">
                <input
                  value={draft.electricityBalance}
                  onChange={(event) =>
                    setDraft((previous) => ({
                      ...previous,
                      electricityBalance: event.target.value,
                    }))
                  }
                  aria-label="电费余额"
                  data-testid="checkout-inspection-electricity"
                  className="mw-input w-full tabular-nums"
                />
              </Field>
              <Field label="是否未保洁（清洁费 5 元/㎡）">
                <label className="flex items-center gap-2 text-[13.5px]">
                  <input
                    type="checkbox"
                    checked={draft.notClean}
                    onChange={(event) =>
                      setDraft((previous) => ({ ...previous, notClean: event.target.checked }))
                    }
                    data-testid="checkout-inspection-notclean"
                  />
                  未保洁，收清洁费
                </label>
              </Field>
            </div>
            <div className="mt-3">
              <Field label="验房结论">
                <input
                  value={draft.conclusion}
                  onChange={(event) =>
                    setDraft((previous) => ({ ...previous, conclusion: event.target.value }))
                  }
                  aria-label="验房结论"
                  data-testid="checkout-inspection-conclusion"
                  className="mw-input w-full"
                />
              </Field>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!canInspect}
                onClick={submitInspectionForm}
                data-testid="checkout-inspection-submit"
                className="mw-btn mw-btn-primary disabled:cursor-not-allowed disabled:opacity-50"
              >
                提交验房
              </button>
              {canInspect ? null : (
                <span className="text-[12.5px] text-mw-dangerInk" data-testid="checkout-inspection-locked">
                  验房由租赁负责人执行，当前角色是「{roleName(role)}」，到 /login 切换。
                </span>
              )}
            </div>
          </>
        ) : (
          <>
            <p className="mb-3 text-[12.5px] text-mw-ink2">
              验房日 {inspection?.at} · 结论：{inspection?.conclusion}
            </p>
            <div className="overflow-x-auto">
              <table className="mw-table" data-testid="checkout-inspection-table">
                <thead>
                  <tr>
                    <th>名称</th>
                    <th>类别</th>
                    <th>数量</th>
                    <th>状态</th>
                    <th>赔付金额</th>
                  </tr>
                </thead>
                <tbody>
                  {(inspection?.items ?? []).map((item) => (
                    <tr key={item.name} data-testid={`checkout-inspection-item-${item.name}`}>
                      <td className="font-medium text-mw-ink">{item.name}</td>
                      <td className="text-mw-ink2">{item.category}</td>
                      <td className="tabular-nums text-mw-ink2">{item.quantity}</td>
                      <td>
                        <StatusPill tone={item.status === '损坏' ? 'danger' : 'success'}>
                          {item.status}
                        </StatusPill>
                      </td>
                      <td className="text-right">
                        <Money value={item.damageAmount} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-end gap-4 border-t border-mw-line pt-3 text-[13px] text-mw-ink2">
              <span>
                清洁费 <Money value={view.cleaning} testId="checkout-cleaning" />
              </span>
              <span>
                电费余额 <Money value={view.electricityBalance} testId="checkout-electricity" />
              </span>
            </div>
          </>
        )}
      </SectionCard>

      <SectionCard
        title="结算"
        extra={<PendingBadge label="押金定金口径待确认" />}
        testId="checkout-settlement-card"
      >
        {view.settlement ? (
          <>
            <dl className="mb-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="押金">
                <Money value={view.deposit} testId="checkout-deposit" />
              </Field>
              <Field label="欠费">
                <Money value={view.arrears} testId="checkout-arrears" />
              </Field>
              <Field label="逾期违约金">
                <Money value={view.lateFee} testId="checkout-late-fee" />
              </Field>
              <Field label="损坏赔付">
                <Money value={view.damage} testId="checkout-damage" />
              </Field>
            </dl>
            <ul className="flex flex-col gap-1.5 text-[13px] text-mw-ink2">
              {view.settlement.lines.map((line) => (
                <li key={line.kind} className="flex items-center justify-between gap-3">
                  <span>{line.label}</span>
                  <Money value={line.amount} />
                </li>
              ))}
              <li className="flex items-center justify-between gap-3">
                <span>电费余额（加回）</span>
                <Money value={view.settlement.electricityBalance} />
              </li>
            </ul>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-mw-line pt-3">
              <span className="text-[13.5px] font-medium text-mw-ink">
                应退 = 押金 − 扣款合计 + 电费余额
              </span>
              <Money
                value={view.settlement.refundable}
                className="text-[17px]"
                testId="checkout-refundable"
              />
            </div>
            {view.settlement.topUp !== '0.00' ? (
              <p className="mt-2 text-[12.5px] text-mw-dangerInk" data-testid="checkout-top-up">
                扣款超过押金，转成应补 {formatMoney(view.settlement.topUp)} 元，补足截止{' '}
                {view.settlement.topUpDeadline}。
              </p>
            ) : null}
            <p className="mt-2 text-[12.5px] text-mw-ink2">
              退款截止 = 验房日 + 7 天 = {view.settlement.refundDeadline}。
            </p>
          </>
        ) : (
          <EmptyState title="尚未验房" description="验房完成后这里会给出结算明细与退款截止日。" />
        )}
      </SectionCard>

      <SectionCard title="四级审批" testId="checkout-approvals-card">
        <div className="overflow-x-auto">
          <table className="mw-table" data-testid="checkout-approvals-table">
            <thead>
              <tr>
                <th>节点</th>
                <th>名称</th>
                <th>负责角色</th>
                <th>状态</th>
                <th>签字人</th>
                <th>日期</th>
                <th>意见</th>
              </tr>
            </thead>
            <tbody>
              {view.approvals.map((node) => (
                <tr key={node.node} data-testid={`checkout-approval-node-${node.node}`}>
                  <td className="font-medium text-mw-ink">{node.node}</td>
                  <td className="text-mw-ink2">{node.name}</td>
                  <td className="text-mw-ink2">{roleName(node.role)}</td>
                  <td>
                    <ApprovalNodePill
                      node={node}
                      testId={`checkout-approval-pill-${node.node}`}
                    />
                  </td>
                  <td className="text-mw-ink2">{node.actor ?? '—'}</td>
                  <td className="tabular-nums text-mw-ink2">{node.at ?? '—'}</td>
                  <td className="text-mw-ink2">{node.opinion ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-[12.5px] text-mw-ink2">
          当前节点：{view.currentNode ? view.currentNode.name : '全部通过'}。
        </p>
      </SectionCard>

      <SectionCard title="退款" testId="checkout-refund-card">
        {checkout.refund ? (
          <p className="text-[13px] text-mw-successInk" data-testid="checkout-refund-done">
            已退款 <Money value={checkout.refund.amount} /> · {checkout.refund.at} ·{' '}
            {checkout.refund.operator} · 账户 {checkout.refund.account}
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!view.canRefund || role !== 'FINANCE'}
              onClick={() => confirmRefund(checkout.id)}
              data-testid="checkout-refund-submit"
              className="mw-btn mw-btn-primary disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Banknote className="h-3.5 w-3.5" />
              确认退款
            </button>
            {view.refundBlockedReason ? (
              <span className="text-[12.5px] text-mw-dangerInk" data-testid="checkout-refund-blocked">
                {view.refundBlockedReason}
              </span>
            ) : role === 'FINANCE' ? (
              <span className="text-[12.5px] text-mw-successInk">审批已全部通过，可退款。</span>
            ) : (
              <span className="text-[12.5px] text-mw-dangerInk" data-testid="checkout-refund-locked">
                退款由财务执行，当前角色是「{roleName(role)}」，到 /login 切换。
              </span>
            )}
          </div>
        )}
      </SectionCard>

      {checkout.exchange ? (
        <SectionCard title="换房信息" testId="checkout-exchange-card">
          <dl className="mb-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="目标房间">{checkout.exchange.targetRoomId}</Field>
            <Field label="换房服务费">
              <Money value={checkout.exchange.serviceFee} testId="checkout-exchange-fee" />
            </Field>
            <Field label="余额转用合计">
              <Money value={sumAmounts(checkout.exchange.carryOver)} testId="checkout-exchange-carry" />
            </Field>
            <Field label="实际收款合计">
              <Money
                value={sumAmounts(checkout.exchange.actualReceipts)}
                testId="checkout-exchange-receipts"
              />
            </Field>
          </dl>
          <p className="mb-2 text-[12.5px] text-mw-ink2">
            换房服务费恒为 0.00；余额转用与实际收款分两块记账，换房单不做退款。
          </p>
          <ul className="flex flex-col gap-1.5 text-[13px] text-mw-ink2">
            {checkout.exchange.carryOver.map((line) => (
              <li key={line.label} className="flex items-center justify-between gap-3">
                <span>余额转用 · {line.label}</span>
                <Money value={line.amount} />
              </li>
            ))}
          </ul>
        </SectionCard>
      ) : null}
    </div>
  );
}
