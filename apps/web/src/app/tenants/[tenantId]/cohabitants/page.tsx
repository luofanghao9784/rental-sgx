'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, Plus, Sparkles, Trash2 } from 'lucide-react';
import {
  EmptyState,
  PageHeader,
  SectionCard,
  StatusPill,
} from '@/components/prototype/ui';
import { addCohabitant, removeCohabitant, type CohabitantDraft } from '@/prototype/tenant-actions';
import { cohabitantsOf, maskedContact } from '@/prototype/selectors';
import { usePrototypeState } from '@/prototype/store';

const EMPTY: CohabitantDraft = { name: '', idCard: '', phone: '', relation: '' };

export default function TenantCohabitantsPage() {
  const params = useParams<{ tenantId: string }>();
  const tenantId = decodeURIComponent(params.tenantId);
  const { dataset } = usePrototypeState();
  const [draft, setDraft] = useState<CohabitantDraft>(EMPTY);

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

  const rows = cohabitantsOf(dataset, tenant.id);

  /** 填入一份全库唯一的演示同住人。 */
  const fillDemo = () => {
    setDraft({
      name: '测试-勿用·同住人新增',
      idCard: '520102199305127776',
      phone: '13800007776',
      relation: '父母',
    });
  };

  /** 填入承租人本人的证件号，用来演示「与承租人重复」拦截。 */
  const fillTenantIdCard = () => {
    setDraft({
      name: '测试-勿用·同住人重复演示',
      idCard: tenant.idCard,
      phone: '13800007775',
      relation: '父母',
    });
  };

  // 成功与拦截原因都由 action 写进全局提示条，页面不重复渲染一份。
  const submit = () => {
    const result = addCohabitant(tenant.id, draft);
    if (result.ok) setDraft(EMPTY);
  };

  const remove = (cohabitantId: string) => {
    removeCohabitant(tenant.id, cohabitantId);
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={`${tenant.label} · 同住人`}
        subtitle="证件号在「承租人 + 同住人」全库唯一；与承租人本人或其他同住人重复都会被拦截。"
        badges={<StatusPill tone="info">原型演示</StatusPill>}
        actions={
          <Link href={`/tenants/${tenant.id}`} className="mw-btn mw-btn-outline">
            <ArrowLeft className="h-3.5 w-3.5" />
            返回租客详情
          </Link>
        }
      />

      <SectionCard title={`已有同住人（${rows.length}）`} testId="cohabitant-list-card">
        {rows.length === 0 ? (
          <EmptyState title="还没有同住人" description="在下方表单添加。" />
        ) : (
          <div className="overflow-x-auto">
            <table className="mw-table" data-testid="cohabitant-table">
              <thead>
                <tr>
                  <th>编号</th>
                  <th>姓名（脱敏）</th>
                  <th>证件号（脱敏）</th>
                  <th>手机号（脱敏）</th>
                  <th>与承租人关系</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((item) => {
                  const person = maskedContact(item);
                  return (
                    <tr key={item.id} data-testid={`cohabitant-row-${item.id}`}>
                      <td className="font-medium text-[#191b2e]">{item.id}</td>
                      <td className="text-[#191b2e]">{person.name}</td>
                      <td className="tabular-nums text-[#4f5368]">{person.idCard}</td>
                      <td className="tabular-nums text-[#4f5368]">{person.phone}</td>
                      <td className="text-[#4f5368]">{item.relation}</td>
                      <td>
                        <button
                          type="button"
                          onClick={() => remove(item.id)}
                          data-testid={`cohabitant-remove-${item.id}`}
                          className="mw-btn mw-btn-outline"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          移除
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <SectionCard
        title="新增同住人"
        extra={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={fillDemo}
              data-testid="cohabitant-fill-demo"
              className="mw-btn mw-btn-outline"
            >
              <Sparkles className="h-3.5 w-3.5" />
              填入演示数据
            </button>
            <button
              type="button"
              onClick={fillTenantIdCard}
              data-testid="cohabitant-fill-duplicate"
              className="mw-btn mw-btn-outline"
            >
              填入承租人证件号
            </button>
          </div>
        }
        testId="cohabitant-form-card"
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex flex-col gap-1">
            <span className="text-[11.5px] text-[#8b8fa3]">姓名</span>
            <input
              value={draft.name}
              onChange={(event) => setDraft((previous) => ({ ...previous, name: event.target.value }))}
              aria-label="同住人姓名"
              data-testid="cohabitant-name"
              className="mw-input w-full"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11.5px] text-[#8b8fa3]">证件号（18 位）</span>
            <input
              value={draft.idCard}
              onChange={(event) => setDraft((previous) => ({ ...previous, idCard: event.target.value }))}
              aria-label="同住人证件号"
              data-testid="cohabitant-idcard"
              className="mw-input w-full tabular-nums"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11.5px] text-[#8b8fa3]">手机号（11 位）</span>
            <input
              value={draft.phone}
              onChange={(event) => setDraft((previous) => ({ ...previous, phone: event.target.value }))}
              aria-label="同住人手机号"
              data-testid="cohabitant-phone"
              className="mw-input w-full tabular-nums"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[11.5px] text-[#8b8fa3]">与承租人关系</span>
            <input
              value={draft.relation}
              onChange={(event) => setDraft((previous) => ({ ...previous, relation: event.target.value }))}
              aria-label="与承租人关系"
              data-testid="cohabitant-relation"
              className="mw-input w-full"
            />
          </label>
        </div>
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={submit}
            data-testid="cohabitant-submit"
            className="mw-btn mw-btn-primary"
          >
            <Plus className="h-3.5 w-3.5" />
            添加同住人
          </button>
          <span className="text-[12px] text-[#8b8fa3]">重复证件号会被直接拦截，不会落库。</span>
        </div>
      </SectionCard>
    </div>
  );
}
