'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { isPrototypeMode } from '@/components/auth-provider';
import {
  ChangePasswordCard,
  ChangePasswordStatusCard,
} from '@/components/change-password/change-password-card';
import { getStoredTokens } from '@/lib/api';
import {
  CHANGE_PASSWORD_FIRST_LOGIN_REASON,
  mapChangePasswordError,
  resolvePostLoginPath,
  submitPasswordChange,
  validateChangePasswordDraft,
  type ChangePasswordFieldErrors,
} from '@/lib/change-password';

type ChangePasswordPhase = 'checking' | 'prototype' | 'anonymous' | 'ready';

const REDIRECT_DELAY_MS = 900;

/**
 * 首次登录强制改密页 / 自助改密页（#402）。
 *
 * 首屏（服务端与客户端首次渲染）只输出稳定的「正在校验登录状态」占位，
 * 挂载后再读取本地会话与 `reason`，避免把客户端登录态写进服务端渲染结果。
 */
export default function ChangePasswordPage() {
  const router = useRouter();
  const [phase, setPhase] = useState<ChangePasswordPhase>('checking');
  const [reason, setReason] = useState<'first-login' | null>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [errors, setErrors] = useState<ChangePasswordFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const redirectTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (redirectTimer.current !== null) window.clearTimeout(redirectTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (isPrototypeMode()) {
      setPhase('prototype');
      redirectTimer.current = window.setTimeout(() => router.replace('/dashboard'), REDIRECT_DELAY_MS);
      return;
    }
    if (!getStoredTokens().accessToken) {
      setPhase('anonymous');
      router.replace('/login');
      return;
    }
    const params = new URLSearchParams(window.location.search);
    setReason(params.get('reason') === CHANGE_PASSWORD_FIRST_LOGIN_REASON ? 'first-login' : null);
    setPhase('ready');
  }, [router]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || success) return;
    const validation = validateChangePasswordDraft({ currentPassword, newPassword, confirmPassword });
    if (!validation.ok) {
      setErrors(validation.errors);
      setFormError(null);
      return;
    }
    setErrors({});
    setFormError(null);
    setSubmitting(true);
    try {
      await submitPasswordChange({ currentPassword, newPassword });
      setSuccess(true);
      redirectTimer.current = window.setTimeout(
        () => router.replace(resolvePostLoginPath({ mustChangePassword: false })),
        REDIRECT_DELAY_MS,
      );
    } catch (error) {
      // P-01 §6.3：当前密码错误 / 密码策略失败定位到字段，其余给表单级中文提示。
      const mapped = mapChangePasswordError(error);
      if (mapped.field) setErrors({ [mapped.field]: mapped.text });
      else setFormError(mapped.text);
    } finally {
      setSubmitting(false);
    }
  }

  const showBackToDashboard = phase === 'ready' && reason !== 'first-login';

  return (
    <div className="sgx-login" data-login-theme="day">
      <div className="sgx-login-canvas" aria-hidden="true" />

      <header className="relative z-10 flex flex-wrap items-center justify-between gap-3 px-6 pt-6 lg:px-14 lg:pt-7">
        <div className="flex items-center gap-3">
          <span className="mw-brand-mark !h-8 !w-8 !rounded-[9px]" aria-hidden="true" />
          <span className="text-[17px] font-semibold tracking-tight text-[var(--lg-ink)]">时光序保租房</span>
          <span className="hidden h-3.5 w-px bg-[var(--lg-line)] sm:inline-block" aria-hidden="true" />
          <span className="hidden text-[13.5px] text-[var(--lg-ink2)] sm:inline">账号安全中心</span>
        </div>
        {showBackToDashboard && (
          <Link href="/dashboard" className="text-[13px] text-[var(--lg-ink2)] hover:text-[var(--lg-focus)]">
            返回工作台
          </Link>
        )}
      </header>

      <main className="relative z-10 mx-auto flex w-full max-w-[1440px] flex-1 items-center justify-center px-6 py-8">
        {phase === 'checking' && (
          <ChangePasswordStatusCard
            testId="change-password-checking"
            title="正在校验登录状态…"
            description="正在确认当前登录会话，请稍候。"
          />
        )}
        {phase === 'prototype' && <ChangePasswordCard prototypeMode />}
        {phase === 'anonymous' && (
          <ChangePasswordStatusCard
            testId="change-password-anonymous"
            title="登录状态已失效"
            description="正在前往登录页，请使用内部员工账号重新登录。"
          />
        )}
        {phase === 'ready' && (
          <ChangePasswordCard
            reason={reason}
            currentPassword={currentPassword}
            newPassword={newPassword}
            confirmPassword={confirmPassword}
            errors={errors}
            formError={formError}
            submitting={submitting}
            success={success}
            onCurrentPasswordChange={setCurrentPassword}
            onNewPasswordChange={setNewPassword}
            onConfirmPasswordChange={setConfirmPassword}
            onSubmit={handleSubmit}
          />
        )}
      </main>

      <footer className="relative z-10 flex flex-wrap items-center justify-between gap-2 px-6 pb-6 text-[12.5px] text-[var(--lg-ink3)] tabular-nums lg:px-14">
        <span>时光序保租房管理系统 · 运营端</span>
        <span>密码仅以慢哈希存储 · 修改后旧登录凭据立即失效</span>
      </footer>
    </div>
  );
}