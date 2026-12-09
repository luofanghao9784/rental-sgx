'use client';

import React from 'react';
import Link from 'next/link';
import { KeyRound, ShieldCheck } from 'lucide-react';
import {
  CHANGE_PASSWORD_MESSAGES,
  type ChangePasswordFieldErrors,
} from '@/lib/change-password';

/**
 * 改密卡片：受控展示组件，不持有业务状态。
 *
 * 抽出展示层是为了让「字段 / 文案 / 错误 / 成功态」可以在
 * `renderToStaticMarkup` 下直接断言（参考登录页渲染测试的做法），
 * 页面本身只负责会话检查、提交与跳转。
 */
export interface ChangePasswordCardProps {
  /** `reason=first-login` 时展示首次登录强制改密提示。 */
  reason?: 'first-login' | null;
  /** 原型模式不启用强制改密，只展示提示并回工作台。 */
  prototypeMode?: boolean;
  currentPassword?: string;
  newPassword?: string;
  confirmPassword?: string;
  errors?: ChangePasswordFieldErrors;
  formError?: string | null;
  submitting?: boolean;
  success?: boolean;
  onCurrentPasswordChange?: (value: string) => void;
  onNewPasswordChange?: (value: string) => void;
  onConfirmPasswordChange?: (value: string) => void;
  onSubmit?: (event: React.FormEvent<HTMLFormElement>) => void;
}

const FIELD_META = {
  currentPassword: { label: '当前密码', autoComplete: 'current-password', placeholder: '请输入当前登录密码' },
  newPassword: { label: '新密码', autoComplete: 'new-password', placeholder: '请输入符合策略的新密码' },
  confirmPassword: { label: '确认新密码', autoComplete: 'new-password', placeholder: '请再次输入新密码' },
} as const;

const INPUT_CLASSNAME = 'sgx-login-input h-11 w-full rounded-[10px] px-3.5 text-[14px] placeholder:text-[var(--lg-ink3)]';

export function ChangePasswordStatusCard({
  testId,
  title,
  description,
  children,
}: {
  testId: string;
  title: string;
  description: string;
  children?: React.ReactNode;
}) {
  return (
    <div
      className="sgx-login-glass relative mx-auto w-full max-w-[436px] rounded-[20px] px-7 py-9 text-center sm:px-[34px]"
      data-testid={testId}
    >
      <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[var(--lg-track)] text-[var(--lg-focus)]">
        <KeyRound className="h-5 w-5" aria-hidden="true" />
      </span>
      <h1 className="mt-4 text-[22px] font-semibold tracking-[-0.02em] text-[var(--lg-ink)]">{title}</h1>
      <p className="mt-2 text-[13px] leading-relaxed text-[var(--lg-ink2)]">{description}</p>
      {children}
    </div>
  );
}

export function ChangePasswordCard(props: ChangePasswordCardProps) {
  const {
    reason = null,
    prototypeMode = false,
    currentPassword = '',
    newPassword = '',
    confirmPassword = '',
    errors = {},
    formError = null,
    submitting = false,
    success = false,
    onCurrentPasswordChange,
    onNewPasswordChange,
    onConfirmPasswordChange,
    onSubmit,
  } = props;

  if (prototypeMode) {
    return (
      <ChangePasswordStatusCard
        testId="change-password-prototype-notice"
        title="原型演示环境无需修改密码"
        description="当前为原型演示模式，不校验真实登录身份，正在返回工作台。"
      >
        <Link
          href="/dashboard"
          data-testid="change-password-back"
          className="mt-5 inline-flex h-10 items-center justify-center rounded-[10px] border border-[var(--lg-ghost-border)] bg-[var(--lg-ghost-bg)] px-4 text-[13px] font-medium text-[var(--lg-ink2)] hover:bg-[var(--lg-ghost-hover)] hover:text-[var(--lg-ink)]"
        >
          返回工作台
        </Link>
      </ChangePasswordStatusCard>
    );
  }

  if (success) {
    return (
      <ChangePasswordStatusCard
        testId="change-password-success"
        title="密码修改成功"
        description="登录凭据已更新，正在进入工作台…"
      >
        <span className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-[var(--lg-track)] px-3 py-1 text-[12px] text-[var(--lg-ink2)]">
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
          旧登录凭据已失效
        </span>
      </ChangePasswordStatusCard>
    );
  }

  const values = { currentPassword, newPassword, confirmPassword };
  const changeHandlers = {
    currentPassword: onCurrentPasswordChange,
    newPassword: onNewPasswordChange,
    confirmPassword: onConfirmPasswordChange,
  };
  const fieldIds = {
    currentPassword: 'changePasswordCurrent',
    newPassword: 'changePasswordNew',
    confirmPassword: 'changePasswordConfirm',
  } as const;
  const testIds = {
    currentPassword: 'change-password-current',
    newPassword: 'change-password-new',
    confirmPassword: 'change-password-confirm',
  } as const;

  return (
    <div className="sgx-login-glass relative mx-auto w-full max-w-[436px] rounded-[20px] px-7 pb-7 pt-8 sm:px-[34px] sm:pt-9">
      <h1 className="text-[24px] font-semibold tracking-[-0.02em] text-[var(--lg-ink)]">修改密码</h1>
      <p className="mt-1.5 text-[13.5px] text-[var(--lg-ink2)]">
        {reason === 'first-login'
          ? '首次登录或管理员重置密码后须先完成修改，方可进入工作台。'
          : '为保障账号安全，请定期更新登录密码。'}
      </p>

      {reason === 'first-login' && (
        <p
          data-testid="change-password-first-login-hint"
          role="status"
          className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[12.5px] leading-5 text-amber-700"
        >
          首次登录请先修改初始密码。
        </p>
      )}

      <form data-testid="change-password-form" onSubmit={onSubmit} className="mt-4 flex flex-col gap-3.5">
        {(['currentPassword', 'newPassword', 'confirmPassword'] as const).map((field) => {
          const meta = FIELD_META[field];
          const error = errors[field];
          return (
            <div key={field} className="flex flex-col gap-1.5">
              <label htmlFor={fieldIds[field]} className="text-[12.5px] font-medium text-[var(--lg-ink2)]">
                {meta.label}
              </label>
              <input
                id={fieldIds[field]}
                data-testid={testIds[field]}
                type="password"
                value={values[field]}
                onChange={(event) => changeHandlers[field]?.(event.target.value)}
                placeholder={meta.placeholder}
                autoComplete={meta.autoComplete}
                aria-invalid={error ? true : undefined}
                className={INPUT_CLASSNAME}
              />
              {error && (
                <p
                  role="alert"
                  data-testid={`change-password-error-${field}`}
                  className="text-[12px] leading-5 text-red-600"
                >
                  {error}
                </p>
              )}
            </div>
          );
        })}

        <p className="text-[12px] leading-5 text-[var(--lg-ink3)]">
          密码策略：至少 12 个字符（不超过 64 个），且包含大写字母、小写字母、数字、符号中的 3 类，不得与当前密码相同。
        </p>

        {formError && (
          <p
            role="alert"
            data-testid="change-password-form-error"
            className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12.5px] leading-5 text-red-600"
          >
            {formError}
          </p>
        )}

        <button
          type="submit"
          data-testid="change-password-submit"
          disabled={submitting}
          className="sgx-login-cta mt-0.5 inline-flex h-[45px] w-full items-center justify-center gap-2 rounded-[10px] text-[14px] font-semibold disabled:opacity-65"
        >
          {submitting ? '正在修改密码…' : '确认修改'}
        </button>
      </form>

      {reason !== 'first-login' && (
        <Link
          href="/dashboard"
          data-testid="change-password-back"
          className="mt-4 inline-flex w-full items-center justify-center text-[13px] text-[var(--lg-ink3)] hover:text-[var(--lg-focus)]"
        >
          返回工作台
        </Link>
      )}
    </div>
  );
}

/** 供页面复用的表单级兜底提示文案。 */
export const CHANGE_PASSWORD_FALLBACK_TEXT = CHANGE_PASSWORD_MESSAGES.fallback;