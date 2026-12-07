'use client';

import { useRouter } from 'next/navigation';
import { ArrowRight, Lock } from 'lucide-react';
import { ROLES, type RoleKey } from '@/prototype/role';
import { DEFAULT_TODAY, setRole, usePrototypeState } from '@/prototype/store';

/**
 * 需求基线 §2.0：原型阶段不做真实登录，用角色卡片一键进入。
 * 「委托方只读」本轮灰置。
 */
export default function LoginPage() {
  const router = useRouter();
  const { role, today } = usePrototypeState();

  function enter(next: RoleKey) {
    setRole(next);
    router.push('/dashboard');
  }

  return (
    <div className="mx-auto flex min-h-dvh max-w-4xl flex-col justify-center px-6 py-12">
      <header className="mb-8">
        <p className="text-[12px] font-medium tracking-wide text-[#8b8fa3]">时光序保租房 · 原型</p>
        <h1 className="mt-1 text-[26px] font-semibold tracking-tight text-[#191b2e]">
          选择演示角色
        </h1>
        <p className="mt-2 text-[13px] text-[#4f5368]">
          原型阶段不做真实登录链路，点卡片直接进入。全部数据为「测试-勿用」假数据，基准今天固定为{' '}
          <span className="tabular-nums font-medium text-[#191b2e]">{DEFAULT_TODAY}</span>
          （当前：<span className="tabular-nums font-medium text-[#191b2e]">{today}</span>）。
        </p>
      </header>

      <div className="grid gap-3 sm:grid-cols-2">
        {ROLES.map((item) => {
          const active = item.key === role;
          if (!item.enabled) {
            return (
              <div
                key={item.key}
                data-testid={`role-card-${item.key}`}
                aria-disabled="true"
                className="mw-card flex flex-col gap-2 border-dashed p-4 opacity-60"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[15px] font-semibold text-[#4f5368]">{item.name}</span>
                  <span className="inline-flex items-center gap-1 rounded-full border border-[#dce4ec] bg-[#f2f5fb] px-2 py-0.5 text-[11px] text-[#8b8fa3]">
                    <Lock className="h-3 w-3" />
                    灰置
                  </span>
                </div>
                <p className="text-[12.5px] text-[#8b8fa3]">{item.description}</p>
                <p className="text-[11.5px] text-[#8b8fa3]">{item.disabledReason}</p>
              </div>
            );
          }
          return (
            <button
              key={item.key}
              type="button"
              data-testid={`role-card-${item.key}`}
              onClick={() => enter(item.key)}
              className={`mw-card mw-card-interactive flex flex-col gap-2 p-4 text-left ${
                active ? 'ring-2 ring-[#245ce5]' : ''
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-[15px] font-semibold text-[#191b2e]">{item.name}</span>
                <ArrowRight className="h-4 w-4 text-[#245ce5]" />
              </div>
              <p className="text-[12.5px] text-[#4f5368]">{item.description}</p>
              <p className="text-[11.5px] text-[#8b8fa3]">{item.person}</p>
            </button>
          );
        })}
      </div>
    </div>
  );
}
