'use client';

import { useRouter } from 'next/navigation';
import { ArrowRight, CheckCircle2, Lock } from 'lucide-react';
import { ROLES, type RoleKey } from '@/prototype/role';
import { DEFAULT_TODAY, setRole, usePrototypeState } from '@/prototype/store';

const HIGHLIGHTS = [
  '房源整备、招租、签约、在租、退租全流程闭环',
  '合同、账单、收款、催缴、结算统一口径',
  '角色与数据权限隔离，关键操作全程留痕',
];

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
    <div className="mw-login">
      <aside className="mw-login-brand">
        <div className="mw-login-grid" aria-hidden="true" />
        <div
          className="mw-login-orb"
          aria-hidden="true"
          style={{
            right: '-80px',
            top: '18%',
            width: '320px',
            height: '320px',
            background: 'radial-gradient(circle, rgba(64,128,255,0.35) 0%, transparent 68%)',
          }}
        />
        <div
          className="mw-login-orb"
          aria-hidden="true"
          style={{
            left: '-120px',
            bottom: '-120px',
            width: '380px',
            height: '380px',
            background: 'radial-gradient(circle, rgba(20,201,201,0.18) 0%, transparent 70%)',
          }}
        />

        <div className="relative flex items-center gap-3">
          <span className="mw-brand-mark mw-brand-mark-lg" aria-hidden="true" />
          <div className="flex flex-col leading-none">
            <span className="text-[15px] font-semibold tracking-tight">时光序保租房</span>
            <span className="mt-1 text-[11px] tracking-[0.08em] text-white/55">委托运营管理平台</span>
          </div>
        </div>

        <div className="relative mt-12 max-w-[480px] lg:mt-0">
          <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.06] px-3 py-1 text-[11px] font-medium tracking-wide text-white/70">
            <span className="h-1.5 w-1.5 rounded-full bg-mw-teal" />
            保租房委托运营 · 一体化工作台
          </span>
          <h1 className="mt-5 text-[26px] font-semibold leading-[1.24] tracking-[-0.02em] text-white sm:text-[30px] lg:text-[36px]">
            把每一间保租房，
            <br />
            运营成可被信任的资产
          </h1>
          <p className="mt-4 hidden max-w-[420px] text-[13px] leading-6 text-white/62 sm:block">
            从房源整备到退租结算，用统一的数据口径和清晰的责任链路，支撑租赁、物业、财务与管理团队的日常协作。
          </p>
          <ul className="mt-8 hidden flex-col gap-3 sm:flex">
            {HIGHLIGHTS.map((item) => (
              <li key={item} className="flex items-start gap-2.5 text-[12.5px] leading-5 text-white/72">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-mw-teal" />
                {item}
              </li>
            ))}
          </ul>
        </div>

        <div className="relative mt-10 hidden flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-white/42 sm:flex lg:mt-0">
          <span>原型环境</span>
          <span className="h-3 w-px bg-white/15" aria-hidden="true" />
          <span>全部数据为「测试-勿用」假数据</span>
          <span className="h-3 w-px bg-white/15" aria-hidden="true" />
          <span className="tabular-nums">基准今天 {DEFAULT_TODAY}</span>
        </div>
      </aside>

      <main className="mw-login-main">
        <div className="mx-auto w-full max-w-[560px]">
          <p className="text-[12px] font-medium tracking-[0.08em] text-mw-ink3">欢迎回来</p>
          <h2 className="mt-2 text-[24px] font-semibold leading-8 tracking-tight text-mw-ink">
            选择演示角色
          </h2>
          <p className="mt-2 text-[13px] leading-6 text-mw-ink2">
            原型阶段不做真实登录链路，点卡片直接进入。全部数据为「测试-勿用」假数据，基准今天固定为{' '}
            <span className="tabular-nums font-medium text-mw-ink">{DEFAULT_TODAY}</span>
            （当前：<span className="tabular-nums font-medium text-mw-ink">{today}</span>）。
          </p>

          <div className="mt-7 grid gap-3 sm:grid-cols-2">
            {ROLES.map((item) => {
              const active = item.key === role;
              if (!item.enabled) {
                return (
                  <div
                    key={item.key}
                    data-testid={`role-card-${item.key}`}
                    aria-disabled="true"
                    className="mw-role-card mw-role-card-disabled opacity-75"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[14px] font-semibold text-mw-ink2">{item.name}</span>
                      <span className="inline-flex items-center gap-1 rounded-[4px] border border-mw-border bg-mw-surface px-1.5 py-0.5 text-[10.5px] font-medium text-mw-ink3">
                        <Lock className="h-3 w-3" />
                        灰置
                      </span>
                    </div>
                    <p className="text-[12px] leading-5 text-mw-ink3">{item.description}</p>
                    <p className="text-[11px] leading-4 text-mw-ink3/80">{item.disabledReason}</p>
                  </div>
                );
              }
              return (
                <button
                  key={item.key}
                  type="button"
                  data-testid={`role-card-${item.key}`}
                  onClick={() => enter(item.key)}
                  className={`mw-role-card group ${active ? 'mw-role-card-active' : ''}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[14px] font-semibold text-mw-ink">{item.name}</span>
                    <span
                      className={`flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
                        active
                          ? 'bg-mw-cobalt text-white'
                          : 'bg-mw-surfaceMuted text-mw-ink3 group-hover:bg-mw-selectedBg group-hover:text-mw-cobalt'
                      }`}
                    >
                      <ArrowRight className="h-3.5 w-3.5" />
                    </span>
                  </div>
                  <p className="text-[12px] leading-5 text-mw-ink2">{item.description}</p>
                  <p className="mt-0.5 text-[11.5px] leading-4 text-mw-ink3">{item.person}</p>
                </button>
              );
            })}
          </div>

          <div className="mt-7 flex items-start gap-2 rounded-mw-md border border-mw-border bg-mw-surfaceSubtle px-3.5 py-3 text-[11.5px] leading-5 text-mw-ink3">
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              角色可在进入后通过右上角「当前角色」随时切换；灰置入口对应 M1 交付范围，本轮不提供内容。
            </span>
          </div>
        </div>
      </main>
    </div>
  );
}
