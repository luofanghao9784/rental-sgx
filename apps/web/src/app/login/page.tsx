'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ArrowRight, Check, Eye, EyeOff, Lock, Moon, Sun } from 'lucide-react';
import { isPrototypeMode } from '@/components/auth-provider';
import { LoginForgotPasswordDialog } from '@/components/login-forgot-password-dialog';
import { resolvePostLoginPath } from '@/lib/change-password';
import {
  mapLoginError,
  persistLoginTheme, readStoredLoginTheme, resolveInitialLoginTheme,
  submitStaffLogin, validateLoginCredentials, validateSmsPhone,
  type LoginAuthMode, type LoginCardView, type LoginTheme,
} from '@/lib/login-page-state';
import { ROLES, roleName, type RoleKey } from '@/prototype/role';
import { setRole, usePrototypeState } from '@/prototype/store';

export default function LoginPage() {
  const router = useRouter();
  const { role, today } = usePrototypeState();
  const prototype = isPrototypeMode();
  const beamRef = useRef<HTMLDivElement | null>(null);
  const [theme, setTheme] = useState<LoginTheme>('day');
  const [view, setView] = useState<LoginCardView>('login');
  const [mode, setMode] = useState<LoginAuthMode>('password');
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [smsCode, setSmsCode] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [remember, setRemember] = useState(true);
  const [countdown, setCountdown] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [forgotOpen, setForgotOpen] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'error' | 'info'; text: string } | null>(null);
  const [selectedRole, setSelectedRole] = useState<RoleKey>(role);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    setTheme(resolveInitialLoginTheme(mq?.matches ?? false, window.localStorage));
    const onChange = (e: MediaQueryListEvent) => {
      if (readStoredLoginTheme(window.localStorage) === null) setTheme(e.matches ? 'night' : 'day');
    };
    mq?.addEventListener?.('change', onChange);
    return () => mq?.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    if (countdown <= 0) return;
    const id = window.setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => window.clearTimeout(id);
  }, [countdown]);

  function switchTheme(next: LoginTheme) {
    setTheme(next);
    persistLoginTheme(next, window.localStorage);
  }

  function handleSendCode() {
    const check = validateSmsPhone(account);
    if (!check.ok) { setNotice({ tone: 'error', text: check.message }); return; }
    setCountdown(60);
    setNotice({ tone: 'info', text: '短信验证码登录待后续开放，当前请使用账号密码登录。' });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    const check = validateLoginCredentials({ mode, account, password, smsCode });
    if (!check.ok) { setNotice({ tone: 'error', text: check.message }); return; }
    if (mode === 'sms') {
      setNotice({ tone: 'info', text: '短信验证码登录待后续开放，当前请使用账号密码登录。' });
      return;
    }
    if (prototype) {
      setNotice({ tone: 'info', text: '当前为原型演示环境，请点击下方「切换至原型演示角色」快速进入工作台。' });
      return;
    }
    setSubmitting(true);
    setNotice(null);
    try {
      const result = await submitStaffLogin({ username: account, password });
      // #402：首次登录（或管理员重置后）必须先完成强制改密。
      router.push(resolvePostLoginPath({ mustChangePassword: result.mustChangePassword }));
    } catch (err) {
      // P-01 §6.3：按错误码映射为固定中文提示，未知异常与网络异常分开兜底。
      setNotice({ tone: 'error', text: mapLoginError(err).text });
    } finally {
      setSubmitting(false);
    }
  }

  function enterRole(next: RoleKey) {
    setRole(next);
    router.push('/dashboard');
  }

  return (
    <div className="sgx-login" data-login-theme={theme}>
      <div className="sgx-login-canvas" aria-hidden="true" />

      <header className="relative z-10 flex flex-wrap items-center justify-between gap-4 px-6 pt-6 lg:px-14 lg:pt-7">
        <div className="flex items-center gap-3">
          <span className="mw-brand-mark !h-8 !w-8 !rounded-[9px]" aria-hidden="true" />
          <span className="text-[17px] font-semibold tracking-tight text-[var(--lg-ink)]">时光序保租房</span>
          <span className="hidden h-3.5 w-px bg-[var(--lg-line)] sm:inline-block" aria-hidden="true" />
          <span className="hidden text-[13.5px] text-[var(--lg-ink2)] sm:inline">委托运营管理平台</span>
        </div>

        <div className="flex items-center gap-4 text-[13px] text-[var(--lg-ink2)] tabular-nums">
          <span className="hidden md:inline">基准业务时区 Asia/Shanghai</span>
          <span className="hidden text-[var(--lg-ink3)] md:inline">·</span>
          <button
            type="button"
            onClick={() => setNotice({ tone: 'info', text: '仅限内部员工登录；忘记密码请联系项目管理员重置账号。' })}
            className="hidden cursor-pointer hover:text-[var(--lg-ink)] sm:inline"
          >
            帮助说明
          </button>
          <div className="relative inline-grid grid-cols-2 rounded-full border border-[var(--lg-line-soft)] bg-[var(--lg-toggle-bg)] p-[3px] backdrop-blur-md" role="group" aria-label="界面主题切换">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute left-[3px] top-[3px] h-[calc(100%-6px)] w-[calc(50%-3px)] rounded-full bg-[var(--lg-thumb)] shadow-[var(--lg-thumb-shadow)] transition-transform duration-200"
              style={{ transform: theme === 'night' ? 'translateX(100%)' : 'translateX(0)' }}
            />
            {(['day', 'night'] as const).map((item) => (
              <button
                key={item}
                type="button"
                data-testid={`login-theme-${item}`}
                aria-pressed={theme === item}
                onClick={() => switchTheme(item)}
                className={`relative z-10 inline-flex h-[26px] items-center justify-center gap-1.5 px-3 text-[12px] transition-colors ${
                  theme === item ? 'font-semibold text-[var(--lg-ink)]' : 'font-medium text-[var(--lg-ink3)]'
                }`}
              >
                {item === 'day' ? <Sun className="h-3 w-3" /> : <Moon className="h-3 w-3" />}
                <span>{item === 'day' ? '日间' : '夜间'}</span>
              </button>
            ))}
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto grid w-full max-w-[1440px] flex-1 grid-cols-1 items-center gap-10 px-6 py-8 lg:grid-cols-[1fr_436px] lg:gap-16 lg:px-14">
        <section className="hidden max-w-[560px] self-center pb-2 lg:block">
          <p className="flex items-center gap-2 text-[12.5px] font-medium tracking-[0.06em] text-[var(--lg-ink3)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--lg-focus)]" aria-hidden="true" />
            委托运营 · 保租房数字化
          </p>
          <h2
            aria-label="精密秩序，掌控每一间资产"
            className="mt-4 text-[40px] font-semibold leading-[1.22] tracking-[-0.028em] text-[var(--lg-ink)]"
          >
            <span aria-hidden="true">精密秩序，</span>
            <br />
            <span aria-hidden="true">掌控每一间资产</span>
          </h2>
          <p className="mt-4 max-w-[500px] text-[14.5px] leading-[1.75] text-[var(--lg-ink2)]">
            打通房源整备、资格审核、签约备案、账期收款与退租四级审批，让每一间保租房清晰可溯。
          </p>
          <div className="mt-8 grid grid-cols-3 gap-6 border-t border-[var(--lg-line)] pt-4">
            {[['档案层级', '项目 · 楼栋 · 房间'], ['账务口径', 'Decimal 精度留痕'], ['权限隔离', '最小权限访问控制']].map(([k, v]) => (
              <div key={k}>
                <div className="text-[12px] text-[var(--lg-ink3)]">{k}</div>
                <div className="mt-1 text-[13.5px] font-semibold text-[var(--lg-ink)] tabular-nums">{v}</div>
              </div>
            ))}
          </div>
        </section>

        <section
          className="sgx-login-glass relative mx-auto w-full max-w-[436px] rounded-[20px] px-7 pb-7 pt-8 sm:px-[34px] sm:pt-9"
          onMouseMove={(e) => {
            if (!beamRef.current) return;
            const rect = e.currentTarget.getBoundingClientRect();
            beamRef.current.style.transform = `translateX(${((e.clientX - rect.left) / rect.width - 0.5) * 80}px)`;
          }}
        >
          <div ref={beamRef} className="sgx-login-specular pointer-events-none absolute inset-x-[14%] -top-px h-[1.5px]" aria-hidden="true" />

          {view === 'login' ? (
            <div>
              <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-[var(--lg-ink)]">登录内部工作台</h1>
              <p className="mt-1.5 text-[13.5px] text-[var(--lg-ink2)]">验证内部员工身份并加载所属项目数据范围</p>

              <div className="mt-5 grid grid-cols-2 rounded-[10px] border border-[var(--lg-line-soft)] bg-[var(--lg-track)] p-[3px]" role="tablist">
                {([['password', '账号密码'], ['sms', '短信验证码']] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={mode === key}
                    onClick={() => { setMode(key); setNotice(null); }}
                    className={`h-[34px] rounded-[7px] text-[13px] transition-all ${
                      mode === key ? 'bg-[var(--lg-thumb)] font-semibold text-[var(--lg-ink)] shadow-[var(--lg-thumb-shadow)]' : 'font-medium text-[var(--lg-ink3)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-3.5">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="loginAccount" className="text-[12.5px] font-medium text-[var(--lg-ink2)]">
                    {mode === 'password' ? '员工账号 / 手机号' : '已登记手机号'}
                  </label>
                  <input
                    id="loginAccount"
                    type={mode === 'sms' ? 'tel' : 'text'}
                    value={account}
                    onChange={(e) => setAccount(e.target.value)}
                    placeholder={mode === 'password' ? '请输入员工账号或手机号' : '请输入 11 位员工手机号'}
                    autoComplete="username"
                    className="sgx-login-input h-11 w-full rounded-[10px] px-3.5 text-[14px] placeholder:text-[var(--lg-ink3)]"
                  />
                </div>

                {mode === 'password' ? (
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between text-[12.5px]">
                      <label htmlFor="loginPassword" className="font-medium text-[var(--lg-ink2)]">登录密码</label>
                      <button
                        type="button"
                        data-testid="login-forgot-password"
                        onClick={() => { setNotice(null); setForgotOpen(true); }}
                        className="text-[var(--lg-ink3)] hover:text-[var(--lg-focus)]"
                      >
                        忘记密码？
                      </button>
                    </div>
                    <div className="relative flex items-center">
                      <input
                        id="loginPassword"
                        type={showPwd ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="请输入登录密码"
                        autoComplete="current-password"
                        className="sgx-login-input h-11 w-full rounded-[10px] pl-3.5 pr-10 text-[14px] placeholder:text-[var(--lg-ink3)]"
                      />
                      <button type="button" onClick={() => setShowPwd((v) => !v)} aria-label="切换密码显示" className="absolute right-3 p-1 text-[var(--lg-ink3)] hover:text-[var(--lg-ink)]">
                        {showPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="loginSmsCode" className="text-[12.5px] font-medium text-[var(--lg-ink2)]">短信验证码</label>
                    <div className="relative flex items-center">
                      <input
                        id="loginSmsCode"
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={smsCode}
                        onChange={(e) => setSmsCode(e.target.value)}
                        placeholder="请输入 6 位验证码"
                        className="sgx-login-input h-11 w-full rounded-[10px] pl-3.5 pr-28 text-[14px] placeholder:text-[var(--lg-ink3)]"
                      />
                      <button
                        type="button"
                        disabled={countdown > 0}
                        onClick={handleSendCode}
                        className="absolute right-1.5 h-7 rounded-[6px] border border-[var(--lg-ghost-border)] bg-[var(--lg-thumb)] px-2.5 text-[12px] font-medium text-[var(--lg-ink)] disabled:opacity-60"
                      >
                        {countdown > 0 ? `${countdown}s 后重发` : '获取验证码'}
                      </button>
                    </div>
                  </div>
                )}

                {notice && (
                  <p role={notice.tone === 'error' ? 'alert' : 'status'} className={`rounded-lg border px-3 py-2 text-[12.5px] leading-5 ${notice.tone === 'error' ? 'border-red-500/30 bg-red-500/10 text-red-600' : 'border-blue-500/25 bg-blue-500/10 text-[var(--lg-ink2)]'}`}>
                    {notice.text}
                  </p>
                )}

                <div className="flex items-center justify-between text-[12.5px] text-[var(--lg-ink3)]">
                  <button type="button" onClick={() => setRemember((v) => !v)} className="inline-flex items-center gap-2 text-[var(--lg-ink2)]">
                    <span className={`grid h-3.5 w-3.5 place-items-center rounded border ${remember ? 'border-[var(--lg-cta-bg)] bg-[var(--lg-cta-bg)] text-[var(--lg-cta-ink)]' : 'border-[var(--lg-line)]'}`}>
                      {remember && <Check className="h-2.5 w-2.5" strokeWidth={2.5} />}
                    </span>
                    <span>保持登录状态</span>
                  </button>
                  <span>离职 / 停用实时失效</span>
                </div>

                <button type="submit" data-testid="login-submit" disabled={submitting} className="sgx-login-cta mt-0.5 inline-flex h-[45px] w-full items-center justify-center gap-2 rounded-[10px] text-[14px] font-semibold disabled:opacity-65">
                  <span>{submitting ? '正在验证身份…' : '进入工作台'}</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </form>

              {prototype && (
                <>
                  <div className="my-5 h-px bg-[var(--lg-line-soft)]" />
                  <button type="button" data-testid="login-switch-roles" onClick={() => { setNotice(null); setView('roles'); }} className="sgx-login-demo inline-flex h-10 w-full items-center justify-center gap-2 rounded-[10px] text-[13px] font-medium">
                    <span>切换至原型演示角色</span>
                    <span className="rounded border border-[var(--lg-line)] bg-[var(--lg-track)] px-1.5 py-0.5 font-mono text-[11.5px]">DEMO</span>
                  </button>
                </>
              )}
            </div>
          ) : (
            <div className="flex flex-col">
              <button type="button" data-testid="login-back-form" onClick={() => setView('login')} className="mb-3.5 inline-flex items-center gap-1.5 self-start text-[13px] font-medium text-[var(--lg-ink2)] hover:text-[var(--lg-focus)]">
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>返回员工账号登录</span>
              </button>

              <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-[var(--lg-ink)]">选择演示角色</h1>
              <p className="mt-1.5 text-[13.5px] text-[var(--lg-ink2)] tabular-nums">基准今天 {today} · 全部为「测试-勿用」假数据</p>

              <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {ROLES.filter((item) => item.enabled).map((item) => {
                  const active = item.key === selectedRole;
                  return (
                    <button
                      key={item.key} type="button" data-testid={`role-card-${item.key}`}
                      onClick={() => setSelectedRole(item.key)} onDoubleClick={() => enterRole(item.key)}
                      className="flex flex-col gap-1 rounded-[11px] border p-3 text-left transition-all"
                      style={{ background: active ? 'var(--lg-role-active)' : 'var(--lg-role-bg)', borderColor: active ? 'var(--lg-role-active-border)' : 'var(--lg-ghost-border)', boxShadow: active ? '0 0 0 1px var(--lg-role-active-border)' : 'none' }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13.5px] font-semibold text-[var(--lg-ink)]">{item.name}</span>
                        {active && <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-mw-cobalt text-white"><Check className="h-2.5 w-2.5" strokeWidth={2.5} /></span>}
                      </div>
                      <p className="text-[12px] leading-[1.45] text-[var(--lg-ink2)]">{item.description}</p>
                    </button>
                  );
                })}
              </div>

              {ROLES.filter((item) => !item.enabled).map((item) => (
                <div key={item.key} data-testid={`role-card-${item.key}`} aria-disabled="true" className="mt-2.5 flex items-center justify-between rounded-[10px] border border-dashed border-[var(--lg-ghost-border)] px-3.5 py-2.5 text-[12.5px] text-[var(--lg-ink3)]">
                  <span className="inline-flex items-center gap-1.5"><Lock className="h-3 w-3" />{item.name}</span>
                  <span className="inline-flex items-center gap-2">
                    <span>{item.disabledReason}</span>
                    <span className="rounded border border-[var(--lg-line)] px-1.5 py-0.5 text-[11.5px]">灰置</span>
                  </span>
                </div>
              ))}

              <button type="button" data-testid="login-role-enter" onClick={() => enterRole(selectedRole)} className="sgx-login-cta mt-4 inline-flex h-[45px] w-full items-center justify-center gap-2 rounded-[10px] text-[14px] font-semibold">
                <span>以「{roleName(selectedRole)}」身份进入工作台</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          )}
        </section>
      </main>

      <footer className="relative z-10 flex flex-wrap items-center justify-between gap-2 px-6 pb-6 text-[12.5px] text-[var(--lg-ink3)] tabular-nums lg:px-14">
        <span>时光序保租房管理系统 · 运营端</span>
        <span>脱敏与最小权限策略已启用 · 仅限授权内部员工访问</span>
      </footer>

      <LoginForgotPasswordDialog open={forgotOpen} onClose={() => setForgotOpen(false)} />
    </div>
  );
}
