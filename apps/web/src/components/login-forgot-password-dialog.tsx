'use client';

import React, { useEffect } from 'react';
import { KeyRound } from 'lucide-react';
import { LOGIN_FORGOT_PASSWORD_NOTICE } from '@/lib/login-page-state';

interface LoginForgotPasswordDialogProps {
  open: boolean;
  onClose: () => void;
}

/**
 * 「忘记密码？」说明弹窗：#288 决策下不提供自助找回，仅提示联系管理员（区域经理）重置密码。
 * 纯说明组件，不发起任何后端请求。
 */
export function LoginForgotPasswordDialog({ open, onClose }: LoginForgotPasswordDialogProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="mw-modal-backdrop fixed inset-0 z-[70] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="login-forgot-password-title"
        data-testid="login-forgot-password-dialog"
        onClick={(event) => event.stopPropagation()}
        className="mw-modal-surface w-full max-w-md space-y-4 p-6"
      >
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] bg-mw-selectedBg text-mw-cobalt">
            <KeyRound className="h-4 w-4" />
          </div>
          <div className="space-y-1">
            <h2 id="login-forgot-password-title" className="text-[17px] font-semibold text-mw-ink">
              忘记密码请联系管理员重置
            </h2>
            <p data-testid="login-forgot-password-notice" className="text-[13.5px] leading-6 text-mw-ink2">
              {LOGIN_FORGOT_PASSWORD_NOTICE}
            </p>
          </div>
        </div>
        <div className="flex justify-end">
          <button
            type="button"
            data-testid="login-forgot-password-close"
            onClick={onClose}
            className="mw-btn mw-btn-primary h-9 px-4 text-[13px]"
          >
            我知道了
          </button>
        </div>
      </div>
    </div>
  );
}