'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Plus, Sparkles, Trash2 } from 'lucide-react';
import { PageHeader, PendingBadge, SectionCard, StatusPill } from '@/components/prototype/ui';
import {
  addCohabitant,
  createTenant,
  validateCohabitantDraft,
  validateTenantDraft,
  type CohabitantDraft,
  type TenantDraft,
} from '@/prototype/tenant-actions';
import { usePrototypeState } from '@/prototype/store';

const EMPTY_COHABITANT: CohabitantDraft = { name: '', idCard: '', phone: '', relation: '' };

function emptyDraft(): TenantDraft {
  return {
    label: '',
    name: '',
    idCard: '',
    phone: '',
    gender: '男',
    age: 30,
    education: '本科',
    householdAddress: '',
    employer: '',
    contactAddress: '',
    householdId: '',
    emergencyContact: { name: '', phone: '', relation: '' },
  };
}

export default function TenantNewPage() {
  const router = useRouter();
  const { dataset } = usePrototypeState();
  const [draft, setDraft] = useState<TenantDraft>(emptyDraft);
  const [cohabitants, setCohabitants] = useState<CohabitantDraft[]>([]);
  const [error, setError] = useState<string | null>(null);

  const patch = (next: Partial<TenantDraft>) => setDraft((previous) => ({ ...previous, ...next }));

  /** 填入一份可通过校验的演示数据，证件号与手机号都是全库唯一的。 */
  const fillDemo = () => {
    setDraft({
      label: '测试-勿用·租客新登记',
      name: '测试-勿用·新客',
      idCard: '520102199405127777',
      phone: '13800007777',
      gender: '女',
      age: 32,
      education: '本科',
      householdAddress: '测试-勿用·户籍地-新',
      employer: '测试-勿用·单位-新',
      contactAddress: '测试-勿用·联系地址-新',
      householdId: '测试-勿用·户口本-新',
      emergencyContact: {
        name: '测试-勿用·紧急联系人-新',
        phone: '13800007778',
        relation: '直系亲属',
      },
    });
    setCohabitants([
      {
        name: '测试-勿用·新客同住人1',
        idCard: '520102199705127778',
        phone: '13800007779',
        relation: '配偶',
      },
    ]);
    setError(null);
  };

  /** 填入一份会被证件号唯一性拦截的数据，用来演示拦截。 */
  const fillDuplicate = () => {
    const existing = dataset.tenants[0];
    fillDemo();
    setDraft((previous) => ({ ...previous, idCard: existing ? existing.idCard : previous.idCard }));
  };

  const submit = () => {
    // 先做只读预检：租客和同住人一起提交，任何一条被拦截都不落库，
    // 避免出现「租客建好了、同住人被拒」的半成品。
    const tenantProblem = validateTenantDraft(dataset, draft);
    if (tenantProblem) {
      setError(tenantProblem);
      return;
    }
    for (const item of cohabitants) {
      const problem = validateCohabitantDraft(dataset, item, draft.idCard);
      if (problem) {
        setError(`同住人「${item.name || '未填姓名'}」：${problem}`);
        return;
      }
    }

    const result = createTenant(draft);
    if (!result.ok || !result.id) {
      setError(result.message);
      return;
    }
    const tenantId = result.id;
    for (const item of cohabitants) {
      const added = addCohabitant(tenantId, item);
      if (!added.ok) {
        setError(added.message);
        return;
      }
    }
    router.push(`/tenants/${tenantId}`);
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="租客登记"
        subtitle="登记后进入「待初审」；证件号在承租人与同住人全库唯一，重复会被拦截。"
        badges={<StatusPill tone="info">原型演示</StatusPill>}
        actions={
          <>
            <button
              type="button"
              onClick={fillDemo}
              data-testid="tenant-fill-demo"
              className="mw-btn mw-btn-outline"
            >
              <Sparkles className="h-3.5 w-3.5" />
              填入演示数据
            </button>
            <button
              type="button"
              onClick={fillDuplicate}
              data-testid="tenant-fill-duplicate"
              className="mw-btn mw-btn-outline"
            >
              填入重复证件号
            </button>
            <Link href="/tenants" className="mw-btn mw-btn-outline">
              <ArrowLeft className="h-3.5 w-3.5" />
              返回租客档案
            </Link>
          </>
        }
      />

      {error ? (
        <div
          data-testid="tenant-new-error"
          className="rounded-[8px] border border-mw-dangerBorder bg-mw-dangerBg px-3 py-2 text-[12.5px] text-mw-dangerInk"
        >
          {error}
        </div>
      ) : null}

      <SectionCard title="承租人信息">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="档案标识">
            <input
              value={draft.label}
              onChange={(event) => patch({ label: event.target.value })}
              placeholder="测试-勿用·租客XX"
              aria-label="档案标识"
              data-testid="tenant-label"
              className="mw-input w-full"
            />
          </Field>
          <Field label="姓名">
            <input
              value={draft.name}
              onChange={(event) => patch({ name: event.target.value })}
              aria-label="姓名"
              data-testid="tenant-name"
              className="mw-input w-full"
            />
          </Field>
          <Field label="证件号（18 位）">
            <input
              value={draft.idCard}
              onChange={(event) => patch({ idCard: event.target.value })}
              aria-label="证件号"
              data-testid="tenant-idcard"
              className="mw-input w-full tabular-nums"
            />
          </Field>
          <Field label="手机号（11 位）">
            <input
              value={draft.phone}
              onChange={(event) => patch({ phone: event.target.value })}
              aria-label="手机号"
              data-testid="tenant-phone"
              className="mw-input w-full tabular-nums"
            />
          </Field>
          <Field label="性别">
            <select
              value={draft.gender}
              onChange={(event) => patch({ gender: event.target.value as '男' | '女' })}
              aria-label="性别"
              className="mw-input w-full"
            >
              <option value="男">男</option>
              <option value="女">女</option>
            </select>
          </Field>
          <Field label="年龄">
            <input
              type="number"
              value={draft.age}
              onChange={(event) => patch({ age: Number(event.target.value) })}
              aria-label="年龄"
              data-testid="tenant-age"
              className="mw-input w-full tabular-nums"
            />
          </Field>
          <Field label="学历">
            <input
              value={draft.education}
              onChange={(event) => patch({ education: event.target.value })}
              aria-label="学历"
              className="mw-input w-full"
            />
          </Field>
          <Field label="家庭（户口本户主页）" pending pendingLabel="口径待确认">
            <input
              value={draft.householdId}
              onChange={(event) => patch({ householdId: event.target.value })}
              placeholder="测试-勿用·户口本-XX"
              aria-label="家庭"
              data-testid="tenant-household"
              className="mw-input w-full"
            />
          </Field>
          <Field label="户籍地址">
            <input
              value={draft.householdAddress}
              onChange={(event) => patch({ householdAddress: event.target.value })}
              aria-label="户籍地址"
              className="mw-input w-full"
            />
          </Field>
          <Field label="工作单位">
            <input
              value={draft.employer}
              onChange={(event) => patch({ employer: event.target.value })}
              aria-label="工作单位"
              className="mw-input w-full"
            />
          </Field>
          <Field label="联系地址">
            <input
              value={draft.contactAddress}
              onChange={(event) => patch({ contactAddress: event.target.value })}
              aria-label="联系地址"
              className="mw-input w-full"
            />
          </Field>
          <Field label="紧急联系人姓名">
            <input
              value={draft.emergencyContact.name}
              onChange={(event) =>
                patch({ emergencyContact: { ...draft.emergencyContact, name: event.target.value } })
              }
              aria-label="紧急联系人姓名"
              data-testid="tenant-emergency-name"
              className="mw-input w-full"
            />
          </Field>
          <Field label="紧急联系人手机号">
            <input
              value={draft.emergencyContact.phone}
              onChange={(event) =>
                patch({ emergencyContact: { ...draft.emergencyContact, phone: event.target.value } })
              }
              aria-label="紧急联系人手机号"
              data-testid="tenant-emergency-phone"
              className="mw-input w-full tabular-nums"
            />
          </Field>
          <Field label="紧急联系人关系">
            <input
              value={draft.emergencyContact.relation}
              onChange={(event) =>
                patch({ emergencyContact: { ...draft.emergencyContact, relation: event.target.value } })
              }
              aria-label="紧急联系人关系"
              data-testid="tenant-emergency-relation"
              className="mw-input w-full"
            />
          </Field>
        </div>
      </SectionCard>

      <SectionCard
        title="同住人"
        extra={
          <button
            type="button"
            onClick={() => setCohabitants((previous) => [...previous, { ...EMPTY_COHABITANT }])}
            data-testid="tenant-add-cohabitant-row"
            className="mw-btn mw-btn-outline"
          >
            <Plus className="h-3.5 w-3.5" />
            加一行
          </button>
        }
      >
        {cohabitants.length === 0 ? (
          <p className="text-[12px] text-mw-ink3">
            可以先不填同住人，登记后在「同住人」页补。证件号与承租人或其他同住人重复会被拦截。
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {cohabitants.map((item, index) => (
              <div key={index} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
                <input
                  value={item.name}
                  onChange={(event) =>
                    setCohabitants((previous) =>
                      previous.map((row, i) => (i === index ? { ...row, name: event.target.value } : row)),
                    )
                  }
                  placeholder="姓名"
                  aria-label={`同住人 ${index + 1} 姓名`}
                  data-testid={`cohabitant-name-${index}`}
                  className="mw-input w-full"
                />
                <input
                  value={item.idCard}
                  onChange={(event) =>
                    setCohabitants((previous) =>
                      previous.map((row, i) => (i === index ? { ...row, idCard: event.target.value } : row)),
                    )
                  }
                  placeholder="证件号（18 位）"
                  aria-label={`同住人 ${index + 1} 证件号`}
                  data-testid={`cohabitant-idcard-${index}`}
                  className="mw-input w-full tabular-nums"
                />
                <input
                  value={item.phone}
                  onChange={(event) =>
                    setCohabitants((previous) =>
                      previous.map((row, i) => (i === index ? { ...row, phone: event.target.value } : row)),
                    )
                  }
                  placeholder="手机号（11 位）"
                  aria-label={`同住人 ${index + 1} 手机号`}
                  data-testid={`cohabitant-phone-${index}`}
                  className="mw-input w-full tabular-nums"
                />
                <input
                  value={item.relation}
                  onChange={(event) =>
                    setCohabitants((previous) =>
                      previous.map((row, i) => (i === index ? { ...row, relation: event.target.value } : row)),
                    )
                  }
                  placeholder="与承租人关系"
                  aria-label={`同住人 ${index + 1} 关系`}
                  data-testid={`cohabitant-relation-${index}`}
                  className="mw-input w-full"
                />
                <button
                  type="button"
                  onClick={() => setCohabitants((previous) => previous.filter((_, i) => i !== index))}
                  aria-label={`删除同住人 ${index + 1}`}
                  className="mw-btn mw-btn-outline w-fit"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除
                </button>
              </div>
            ))}
          </div>
        )}
      </SectionCard>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={submit}
          data-testid="tenant-submit"
          className="mw-btn mw-btn-primary"
        >
          提交登记
        </button>
        <span className="text-[12px] text-mw-ink3">
          提交后进入「待初审」，由租赁负责人做现场初审。
        </span>
      </div>
    </div>
  );
}

function Field({
  label,
  children,
  pending = false,
  pendingLabel = '待采集',
}: {
  label: string;
  children: React.ReactNode;
  pending?: boolean;
  pendingLabel?: string;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="flex items-center gap-1.5 text-[11.5px] text-mw-ink3">
        {label}
        {pending ? <PendingBadge label={pendingLabel} /> : null}
      </span>
      {children}
    </label>
  );
}
