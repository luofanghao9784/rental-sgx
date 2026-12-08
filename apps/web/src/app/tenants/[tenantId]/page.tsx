'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, ShieldAlert, ShieldCheck, Users } from 'lucide-react';
import { TenantStagePill } from '@/components/prototype/tenant-stage';
import {
  EmptyState,
  Field,
  PageHeader,
  PendingBadge,
  SectionCard,
  StatusPill,
} from '@/components/prototype/ui';
import { reviewFinal, reviewInitial } from '@/prototype/tenant-actions';
import { ROLES, roleName } from '@/prototype/role';
import { cohabitantsOf, householdLeases, maskedContact, maskedTenant } from '@/prototype/selectors';
import { usePrototypeState } from '@/prototype/store';
import type { ReviewRecord, TenantStage } from '@/prototype/types';

const STAGE_HINT: Record<TenantStage, string> = {
  PENDING_INITIAL: '等待租赁负责人做现场初审。',
  PENDING_FINAL: '初审已通过，等待业务经理做住建终审。',
  APPROVED: '终审已通过，可以签约。',
  REJECTED: '审核未通过，材料需补正后重新登记。',
};

/** 审核记录里的角色是字符串，列表里查不到就原样显示，不抛错。 */
function reviewerLabel(key: string): string {
  return ROLES.find((item) => item.key === key)?.name ?? key;
}

function ReviewBlock({
  title,
  record,
  testId,
}: {
  title: string;
  record: ReviewRecord | null;
  testId: string;
}) {
  return (
    <div data-testid={testId} className="rounded-[8px] border border-mw-border bg-mw-surfaceSubtle p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[13.5px] font-medium text-mw-ink">{title}</span>
        {record ? (
          <StatusPill tone={record.conclusion === '通过' ? 'success' : 'danger'}>
            {record.conclusion}
          </StatusPill>
        ) : (
          <StatusPill tone="neutral">未开始</StatusPill>
        )}
      </div>
      {record ? (
        <dl className="grid gap-2 sm:grid-cols-3">
          <Field label="审核人">{record.reviewer}</Field>
          <Field label="审核角色">{reviewerLabel(record.reviewerRole)}</Field>
          <Field label="审核日期">{record.at}</Field>
          <div className="sm:col-span-3">
            <Field label="审核意见">{record.opinion}</Field>
          </div>
        </dl>
      ) : (
        <p className="text-[12.5px] text-mw-ink3">暂无记录。</p>
      )}
    </div>
  );
}

export default function TenantDetailPage() {
  const params = useParams<{ tenantId: string }>();
  const tenantId = decodeURIComponent(params.tenantId);
  const { dataset, role } = usePrototypeState();
  const [opinion, setOpinion] = useState('');

  const tenant = dataset.tenants.find((item) => item.id === tenantId);

  if (!tenant) {
    return (
      <div className="flex flex-col gap-4">
        <PageHeader
          title="租客不存在"
          badges={<StatusPill tone="danger">未找到</StatusPill>}
          actions={
            <Link href="/tenants" className="mw-btn mw-btn-outline">
              <ArrowLeft className="h-3.5 w-3.5" />
              返回租客档案
            </Link>
          }
        />
        <EmptyState title={`没有编号为 ${tenantId} 的租客`} description="从租客档案列表重新进入。" />
      </div>
    );
  }

  const masked = maskedTenant(tenant);
  const emergency = maskedContact(tenant.emergencyContact);
  const cohabitants = cohabitantsOf(dataset, tenant.id);
  const leases = householdLeases(dataset, tenant.householdId);
  const contracts = dataset.contracts.filter((item) => item.tenantId === tenant.id);

  const canInitial = tenant.stage === 'PENDING_INITIAL' && role === 'LEASING';
  const canFinal = tenant.stage === 'PENDING_FINAL' && role === 'BUSINESS_MANAGER';

  const review = (
    conclusion: '通过' | '不通过',
    stage: 'PENDING_INITIAL' | 'PENDING_FINAL',
  ) => {
    // 拦截原因统一由 action 写进全局提示条，页面不重复渲染一份。
    const result =
      stage === 'PENDING_INITIAL'
        ? reviewInitial(tenant.id, conclusion, opinion)
        : reviewFinal(tenant.id, conclusion, opinion);
    if (result.ok) setOpinion('');
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={tenant.label}
        subtitle={`编号 ${tenant.id} · ${STAGE_HINT[tenant.stage]}`}
        badges={
          <>
            <TenantStagePill stage={tenant.stage} testId="tenant-stage" />
            <StatusPill tone="info">原型演示</StatusPill>
          </>
        }
        actions={
          <>
            <Link href={`/tenants/${tenant.id}/cohabitants`} className="mw-btn mw-btn-outline">
              <Users className="h-3.5 w-3.5" />
              同住人（{cohabitants.length}）
            </Link>
            <Link href="/tenants" className="mw-btn mw-btn-outline">
              <ArrowLeft className="h-3.5 w-3.5" />
              返回租客档案
            </Link>
          </>
        }
      />

      <SectionCard title="基本信息" testId="tenant-basic">
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="姓名（脱敏）">{masked.name}</Field>
          <Field label="证件号（脱敏）">{masked.idCard}</Field>
          <Field label="手机号（脱敏）">{masked.phone}</Field>
          <Field label="性别">{tenant.gender}</Field>
          <Field label="年龄">{tenant.age} 岁</Field>
          <Field label="学历">{tenant.education}</Field>
          <Field label="家庭（户口本户主页）" pending pendingLabel="口径待确认">
            {tenant.householdId}
          </Field>
          <Field label="登记日">{tenant.createdAt}</Field>
          <Field label="户籍地址">{tenant.householdAddress}</Field>
          <Field label="工作单位">{tenant.employer}</Field>
          <Field label="联系地址">{tenant.contactAddress}</Field>
          <Field label="紧急联系人（脱敏）">
            {emergency.name} · {emergency.phone}
          </Field>
        </dl>
      </SectionCard>

      <SectionCard
        title="一家庭一间"
        extra={<PendingBadge label="口径待确认" />}
        testId="tenant-household-card"
      >
        <p className="mb-2 text-[12.5px] text-mw-ink2">
          「家庭」占位为同一户口本户主页。同一户主页下已有在租合同时，终审不得通过。
        </p>
        {leases.length === 0 ? (
          <div className="flex items-center gap-2 text-[13px] text-mw-successInk" data-testid="tenant-household-clear">
            <ShieldCheck className="h-4 w-4" />
            家庭「{tenant.householdId}」名下没有在租房间，终审可通过。
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <div
              className="flex items-center gap-2 text-[13px] text-mw-dangerInk"
              data-testid="tenant-household-blocked"
            >
              <ShieldAlert className="h-4 w-4" />
              家庭「{tenant.householdId}」名下已有 {leases.length} 份在租合同，终审不可通过。
            </div>
            <ul className="flex flex-col gap-1 text-[12.5px] text-mw-ink2">
              {leases.map((lease) => (
                <li key={lease.contractId} data-testid={`tenant-household-lease-${lease.contractId}`}>
                  房间 {lease.roomId} · 合同 {lease.contractId} · 承租人 {lease.tenantLabel} · {lease.startDate} ~{' '}
                  {lease.endDate}
                </li>
              ))}
            </ul>
          </div>
        )}
      </SectionCard>

      <SectionCard title="审核" testId="tenant-review-card">
        <div className="mb-3 grid gap-3 lg:grid-cols-2">
          <ReviewBlock title="现场初审（租赁负责人）" record={tenant.initialReview} testId="tenant-initial-review" />
          <ReviewBlock title="住建终审（业务经理）" record={tenant.finalReview} testId="tenant-final-review" />
        </div>

        <div className="flex flex-col gap-2 border-t border-mw-line pt-3">
          <label className="flex flex-col gap-1">
            <span className="text-[12px] text-mw-ink3">审核意见（可留空，默认按结论填）</span>
            <textarea
              value={opinion}
              onChange={(event) => setOpinion(event.target.value)}
              rows={2}
              aria-label="审核意见"
              data-testid="tenant-review-opinion"
              className="mw-input w-full"
            />
          </label>

          <div className="flex flex-wrap items-center gap-2">
            {tenant.stage === 'PENDING_INITIAL' ? (
              <>
                <button
                  type="button"
                  disabled={!canInitial}
                  onClick={() => review('通过', 'PENDING_INITIAL')}
                  data-testid="tenant-initial-pass"
                  className="mw-btn mw-btn-primary disabled:cursor-not-allowed disabled:opacity-50"
                >
                  初审通过
                </button>
                <button
                  type="button"
                  disabled={!canInitial}
                  onClick={() => review('不通过', 'PENDING_INITIAL')}
                  data-testid="tenant-initial-reject"
                  className="mw-btn mw-btn-outline disabled:cursor-not-allowed disabled:opacity-50"
                >
                  初审不通过
                </button>
                {canInitial ? null : (
                  <span className="text-[12.5px] text-mw-dangerInk" data-testid="tenant-initial-locked">
                    现场初审由租赁负责人执行，当前角色是「{roleName(role)}」，到 /login 切换。
                  </span>
                )}
              </>
            ) : null}

            {tenant.stage === 'PENDING_FINAL' ? (
              <>
                <button
                  type="button"
                  disabled={!canFinal}
                  onClick={() => review('通过', 'PENDING_FINAL')}
                  data-testid="tenant-final-pass"
                  className="mw-btn mw-btn-primary disabled:cursor-not-allowed disabled:opacity-50"
                >
                  终审通过
                </button>
                <button
                  type="button"
                  disabled={!canFinal}
                  onClick={() => review('不通过', 'PENDING_FINAL')}
                  data-testid="tenant-final-reject"
                  className="mw-btn mw-btn-outline disabled:cursor-not-allowed disabled:opacity-50"
                >
                  终审不通过
                </button>
                {canFinal ? null : (
                  <span className="text-[12.5px] text-mw-dangerInk" data-testid="tenant-final-locked">
                    住建终审由业务经理执行，当前角色是「{roleName(role)}」，到 /login 切换。
                  </span>
                )}
              </>
            ) : null}

            {tenant.stage === 'APPROVED' || tenant.stage === 'REJECTED' ? (
              <span className="text-[12.5px] text-mw-ink3" data-testid="tenant-review-closed">
                审核已结束，无需再操作。
              </span>
            ) : null}
          </div>
        </div>
      </SectionCard>

      <SectionCard title="同住人" testId="tenant-cohabitants-card">
        {cohabitants.length === 0 ? (
          <p className="text-[12.5px] text-mw-ink3">
            暂无同住人。<Link href={`/tenants/${tenant.id}/cohabitants`} className="text-mw-cobalt">去添加</Link>。
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5 text-[13px] text-mw-ink2">
            {cohabitants.map((item) => {
              const person = maskedContact(item);
              return (
                <li key={item.id} data-testid={`tenant-cohabitant-${item.id}`}>
                  {person.name} · {person.idCard} · {person.phone} · 关系：{item.relation}
                </li>
              );
            })}
          </ul>
        )}
      </SectionCard>

      <SectionCard title="关联合同与房间" testId="tenant-contracts-card">
        {contracts.length === 0 ? (
          <p className="text-[12.5px] text-mw-ink3">该租客名下还没有合同。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="mw-table">
              <thead>
                <tr>
                  <th>合同编号</th>
                  <th>房间</th>
                  <th>起止</th>
                  <th>月租</th>
                  <th>押金</th>
                  <th>备案</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {contracts.map((contract) => (
                  <tr key={contract.id} data-testid={`tenant-contract-${contract.id}`}>
                    <td className="font-medium text-mw-ink">{contract.id}</td>
                    <td>
                      <Link
                        href={`/rooms/${contract.roomId}`}
                        className="text-[12.5px] font-medium text-mw-cobalt hover:text-mw-cobaltHover"
                      >
                        {contract.roomId}
                      </Link>
                    </td>
                    <td className="tabular-nums text-mw-ink2">
                      {contract.startDate} ~ {contract.endDate}
                    </td>
                    <td className="tabular-nums text-mw-ink2">{contract.monthlyRent}</td>
                    <td className="tabular-nums text-mw-ink2">{contract.deposit}</td>
                    <td className="text-mw-ink2">{contract.filingStatus}</td>
                    <td className="text-mw-ink2">{contract.status}</td>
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
