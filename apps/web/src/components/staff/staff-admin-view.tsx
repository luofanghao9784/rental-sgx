'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { KeyRound, Plus, RefreshCw, ShieldCheck, UsersRound, X } from 'lucide-react';
import { MwSelect } from '@/components/mw-select';
import { EmptyState, PageHeader, SectionCard, StatusPill } from '@/components/prototype/ui';
import { QftPagination } from '@/components/qft-pagination';
import {
  STAFF_ROLE_CODES,
  STAFF_ROLE_LABELS,
  createStaff,
  dataScopeOptions,
  defaultDataScopeMode,
  describeStaffError,
  fetchStaffList,
  formatProjectScope,
  generatePassword,
  resetStaffPassword,
  resolveStaffAccess,
  roleCodesOf,
  roleLabel,
  statusLabel,
  updateStaffStatus,
  validateCreateStaff,
  validateResetPassword,
  validateStatusChange,
  type CreateStaffDraft,
  type CreateStaffResponse,
  type StaffAccountStatus,
  type StaffListItem,
  type StaffProjectOption,
  type StaffStatusFilter,
} from '@/lib/staff-admin';

const STATUS_OPTIONS: Array<{ value: StaffStatusFilter; label: string }> = [
  { value: 'ALL', label: '全部状态' },
  { value: 'ACTIVE', label: '启用' },
  { value: 'DISABLED', label: '停用' },
];

type StaffDialog =
  | null
  | { kind: 'create' }
  | { kind: 'reset'; item: StaffListItem }
  | { kind: 'status'; item: StaffListItem };

export interface StaffPageViewProps {
  prototypeMode: boolean;
  roleCodes: readonly string[];
  projectOptions?: StaffProjectOption[];
  /** 真实模式下 /auth/me 仍在加载时，不提前展示“无权限”。 */
  authPending?: boolean;
}

const EMPTY_DRAFT: CreateStaffDraft = {
  username: '',
  name: '',
  phone: '',
  initialPassword: '',
  roleCodes: [],
  dataScopeMode: 'ASSIGNED_PROJECTS',
  projectIds: [],
};

const inputClass = 'mw-input w-full';
const errorClass = 'text-[12px] leading-4 text-mw-dangerInk';

function FormField({
  label,
  error,
  hint,
  children,
}: {
  label: string;
  error?: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1 text-[12.5px] font-medium text-mw-ink2">
      <span>{label}</span>
      {children}
      {hint ? <span className="text-[11.5px] font-normal leading-4 text-mw-ink3">{hint}</span> : null}
      {error ? <span className={errorClass}>{error}</span> : null}
    </label>
  );
}

function ErrorBanner({ message, testId }: { message: string; testId?: string }) {
  return (
    <div
      data-testid={testId}
      className="rounded-[6px] border border-mw-dangerBorder bg-mw-dangerBg px-3 py-2 text-[12.5px] leading-5 text-mw-dangerInk"
    >
      {message}
    </div>
  );
}

function SuccessBanner({ message }: { message: string }) {
  return (
    <div
      data-testid="staff-flash"
      className="rounded-[6px] border border-mw-successBorder bg-mw-successBg px-3 py-2 text-[12.5px] leading-5 text-mw-successInk"
    >
      {message}
    </div>
  );
}

function Modal({
  title,
  testId,
  onClose,
  children,
}: {
  title: string;
  testId: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="mw-modal-backdrop fixed inset-0 z-[70] flex items-start justify-center overflow-y-auto p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid={testId}
        onClick={(event) => event.stopPropagation()}
        className="mw-modal-surface my-8 w-full max-w-2xl space-y-4 p-5"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-[17px] font-semibold text-mw-ink">{title}</h2>
          <button
            type="button"
            aria-label="关闭弹窗"
            data-testid={`${testId}-close`}
            onClick={onClose}
            className="mw-btn mw-btn-ghost h-8 w-8 px-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function OneTimePassword({
  password,
  testId,
  description,
}: {
  password: string;
  testId: string;
  description: string;
}) {
  return (
    <div
      data-testid={testId}
      className="space-y-2 rounded-[6px] border border-mw-warningBorder bg-mw-warningBg px-3 py-2.5 text-[12.5px] leading-5 text-mw-warningInk"
    >
      <p>{description}</p>
      <code
        data-testid={`${testId}-value`}
        className="block rounded-mw-sm bg-mw-surface px-2 py-1 font-mono text-[13px] tracking-wide text-mw-ink"
      >
        {password}
      </code>
      <p className="text-[11.5px]">仅显示一次，关闭弹窗后不可再次查看。</p>
    </div>
  );
}

function CreateStaffDialog({
  projectOptions,
  onClose,
  onCreated,
}: {
  projectOptions: StaffProjectOption[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const [draft, setDraft] = useState<CreateStaffDraft>({
    ...EMPTY_DRAFT,
    dataScopeMode: defaultDataScopeMode(projectOptions.length > 0),
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<CreateStaffResponse | null>(null);
  const [createdPassword, setCreatedPassword] = useState('');

  const patch = (next: Partial<CreateStaffDraft>) => setDraft((previous) => ({ ...previous, ...next }));

  const toggleRole = (code: string) => {
    patch({
      roleCodes: draft.roleCodes.includes(code)
        ? draft.roleCodes.filter((item) => item !== code)
        : [...draft.roleCodes, code],
    });
  };

  const toggleProject = (projectId: string) => {
    patch({
      projectIds: draft.projectIds.includes(projectId)
        ? draft.projectIds.filter((item) => item !== projectId)
        : [...draft.projectIds, projectId],
    });
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const result = validateCreateStaff(draft);
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    setErrors({});
    setError(null);
    setSubmitting(true);
    try {
      const response = await createStaff(result.value);
      setCreated(response);
      setCreatedPassword(result.value.initialPassword);
    } catch (submitError) {
      setError(describeStaffError(submitError));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal title="新建员工账号" testId="staff-create-dialog" onClose={onClose}>
      {created ? (
        <div className="space-y-4">
          <SuccessBanner message={`员工 ${created.username} 建档成功（版本 v${created.version}）。`} />
          <OneTimePassword
            password={createdPassword}
            testId="staff-created-password"
            description="请把初始密码交给员工本人，首次登录后要求修改。"
          />
          <div className="flex justify-end">
            <button
              type="button"
              data-testid="staff-created-done"
              onClick={onCreated}
              className="mw-btn mw-btn-primary"
            >
              完成
            </button>
          </div>
        </div>
      ) : (
        <form className="space-y-3" onSubmit={(event) => void submit(event)}>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label="用户名" error={errors.username} hint="字母开头，3-32 位字母、数字或下划线">
              <input
                aria-label="用户名"
                data-testid="staff-create-username"
                className={inputClass}
                value={draft.username}
                onChange={(event) => patch({ username: event.target.value })}
              />
            </FormField>
            <FormField label="姓名" error={errors.name}>
              <input
                aria-label="姓名"
                data-testid="staff-create-name"
                className={inputClass}
                value={draft.name}
                onChange={(event) => patch({ name: event.target.value })}
              />
            </FormField>
            <FormField label="手机号" error={errors.phone}>
              <input
                aria-label="手机号"
                data-testid="staff-create-phone"
                inputMode="tel"
                className={inputClass}
                value={draft.phone}
                onChange={(event) => patch({ phone: event.target.value })}
              />
            </FormField>
            <FormField label="初始密码" error={errors.initialPassword} hint="至少 12 位，含大小写、数字、符号中的三类">
              <div className="flex gap-2">
                <input
                  aria-label="初始密码"
                  data-testid="staff-create-password"
                  type="password"
                  autoComplete="new-password"
                  className={inputClass}
                  value={draft.initialPassword}
                  onChange={(event) => patch({ initialPassword: event.target.value })}
                />
                <button
                  type="button"
                  data-testid="staff-generate-password"
                  onClick={() => patch({ initialPassword: generatePassword() })}
                  className="mw-btn mw-btn-outline shrink-0"
                >
                  一键生成
                </button>
              </div>
            </FormField>
          </div>

          <fieldset className="space-y-1.5">
            <legend className="text-[12.5px] font-medium text-mw-ink2">角色（至少 1 个）</legend>
            <div className="flex flex-wrap gap-3">
              {STAFF_ROLE_CODES.map((code) => (
                <label key={code} className="inline-flex items-center gap-1.5 text-[13px] text-mw-ink">
                  <input
                    type="checkbox"
                    aria-label={STAFF_ROLE_LABELS[code]}
                    data-testid={`staff-role-${code}`}
                    checked={draft.roleCodes.includes(code)}
                    onChange={() => toggleRole(code)}
                  />
                  {STAFF_ROLE_LABELS[code]}
                </label>
              ))}
            </div>
            {errors.roleCodes ? <span className={errorClass}>{errors.roleCodes}</span> : null}
          </fieldset>

          <div className="grid gap-3 sm:grid-cols-2">
            <div data-testid="staff-data-scope" className="flex flex-col gap-1">
              <span className="text-[12.5px] font-medium text-mw-ink2">数据范围</span>
              <MwSelect
                aria-label="数据范围"
                value={draft.dataScopeMode}
                options={dataScopeOptions(projectOptions.length > 0)}
                onChange={(event) => patch({ dataScopeMode: event.target.value as CreateStaffDraft['dataScopeMode'] })}
              />
            </div>
            <div className="flex flex-col gap-1" data-testid="staff-project-options">
              <span className="text-[12.5px] font-medium text-mw-ink2">指定项目</span>
              {projectOptions.length === 0 ? (
                <span className="text-[11.5px] leading-4 text-mw-ink3">
                  项目列表接口（/api/v1/property/projects）尚未接通，真实模式暂仅支持「全部项目」数据范围。
                </span>
              ) : (
                <div className="flex flex-wrap gap-3">
                  {projectOptions.map((option) => (
                    <label key={option.value} className="inline-flex items-center gap-1.5 text-[13px] text-mw-ink">
                      <input
                        type="checkbox"
                        aria-label={option.label}
                        data-testid={`staff-project-${option.value}`}
                        disabled={draft.dataScopeMode !== 'ASSIGNED_PROJECTS'}
                        checked={draft.projectIds.includes(option.value)}
                        onChange={() => toggleProject(option.value)}
                      />
                      {option.label}
                    </label>
                  ))}
                </div>
              )}
            </div>
          </div>

          {error ? <ErrorBanner message={error} testId="staff-create-error" /> : null}

          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="mw-btn mw-btn-secondary">
              取消
            </button>
            <button
              type="submit"
              data-testid="staff-create-submit"
              disabled={submitting}
              className="mw-btn mw-btn-primary disabled:opacity-50"
            >
              {submitting ? '提交中...' : '创建员工'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function ResetPasswordDialog({
  item,
  onClose,
  onFinished,
}: {
  item: StaffListItem;
  onClose: () => void;
  onFinished: (revokedSessionCount: number) => void;
}) {
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<{ password: string; revokedSessionCount: number } | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const validation = validateResetPassword({ newPassword, confirmPassword });
    if (!validation.ok) {
      setErrors(validation.errors);
      return;
    }
    setErrors({});
    setError(null);
    setSubmitting(true);
    try {
      const response = await resetStaffPassword(item.staffId, validation.value.newPassword, item.version);
      setResult({ password: validation.value.newPassword, revokedSessionCount: response.revokedSessionCount });
    } catch (submitError) {
      setError(describeStaffError(submitError));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal title={`重置「${item.displayName}」的密码`} testId="staff-reset-dialog" onClose={onClose}>
      {result ? (
        <div className="space-y-4">
          <SuccessBanner message={`密码已重置，撤销 ${result.revokedSessionCount} 个已登录会话。`} />
          <OneTimePassword
            password={result.password}
            testId="staff-reset-password-result"
            description="请把新密码交给员工本人，旧密码与旧会话立即失效。"
          />
          <div className="flex justify-end">
            <button
              type="button"
              data-testid="staff-reset-done"
              onClick={() => onFinished(result.revokedSessionCount)}
              className="mw-btn mw-btn-primary"
            >
              完成
            </button>
          </div>
        </div>
      ) : (
        <form className="space-y-3" onSubmit={(event) => void submit(event)}>
          <p className="text-[12.5px] leading-5 text-mw-ink2">
            用户名 <strong className="text-mw-ink">{item.username}</strong>，当前版本 v{item.version}。重置后旧密码立即失效。
          </p>
          <FormField label="新密码" error={errors.newPassword} hint="至少 12 位，含大小写、数字、符号中的三类">
            <input
              aria-label="新密码"
              data-testid="staff-reset-password"
              type="password"
              autoComplete="new-password"
              className={inputClass}
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
            />
          </FormField>
          <FormField label="确认新密码" error={errors.confirmPassword}>
            <input
              aria-label="确认新密码"
              data-testid="staff-reset-confirm"
              type="password"
              autoComplete="new-password"
              className={inputClass}
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
            />
          </FormField>
          <p className="text-[11.5px] leading-4 text-mw-ink3">
            提交成功后新密码仅展示一次，请当场交给员工；旧密码与已登录会话立即失效。
          </p>
          {error ? <ErrorBanner message={error} testId="staff-reset-error" /> : null}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="mw-btn mw-btn-secondary">
              取消
            </button>
            <button
              type="submit"
              data-testid="staff-reset-submit"
              disabled={submitting}
              className="mw-btn mw-btn-primary disabled:opacity-50"
            >
              {submitting ? '提交中...' : '重置密码'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function StatusDialog({
  item,
  onClose,
  onUpdated,
}: {
  item: StaffListItem;
  onClose: () => void;
  onUpdated: () => void;
}) {
  const targetStatus: StaffAccountStatus = item.accountStatus === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const validation = validateStatusChange(targetStatus, reason);
    if (!validation.ok) {
      setFieldError(validation.errors.reason);
      return;
    }
    setFieldError(null);
    setError(null);
    setSubmitting(true);
    try {
      await updateStaffStatus(item.staffId, validation.value.status, validation.value.reason, item.version);
      onUpdated();
    } catch (submitError) {
      setError(describeStaffError(submitError));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal title={`${targetStatus === 'DISABLED' ? '停用' : '启用'}「${item.displayName}」`} testId="staff-status-dialog" onClose={onClose}>
      <form className="space-y-3" onSubmit={(event) => void submit(event)}>
        <p className="text-[12.5px] leading-5 text-mw-ink2">
          用户名 <strong className="text-mw-ink">{item.username}</strong>，当前版本 v{item.version}。
          {targetStatus === 'DISABLED' ? '停用后立即撤销该账号的已登录会话，历史业务数据保留。' : '启用后该账号可重新登录。'}
        </p>
        <FormField label="变更原因" error={fieldError ?? undefined}>
          <textarea
            aria-label="变更原因"
            data-testid="staff-status-reason"
            className={inputClass}
            rows={3}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </FormField>
        {error ? <ErrorBanner message={error} testId="staff-status-error" /> : null}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="mw-btn mw-btn-secondary">
            取消
          </button>
          <button
            type="submit"
            data-testid="staff-status-submit"
            disabled={submitting}
            className={`mw-btn disabled:opacity-50 ${targetStatus === 'DISABLED' ? 'mw-btn-danger' : 'mw-btn-primary'}`}
          >
            {submitting ? '提交中...' : targetStatus === 'DISABLED' ? '确认停用' : '确认启用'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function StaffPageView({
  prototypeMode,
  roleCodes,
  projectOptions = [],
  authPending = false,
}: StaffPageViewProps) {
  const access = resolveStaffAccess(roleCodes);
  const canWrite = access.allowed && !prototypeMode;
  const [items, setItems] = useState<StaffListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [statusFilter, setStatusFilter] = useState<StaffStatusFilter>('ALL');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [dialog, setDialog] = useState<StaffDialog>(null);

  const projectNames = useMemo(
    () => Object.fromEntries(projectOptions.map((option) => [option.value, option.label])),
    [projectOptions],
  );

  const load = useCallback(async () => {
    if (!access.allowed || prototypeMode) return;
    setLoading(true);
    setError(null);
    try {
      const response = await fetchStaffList({ page, pageSize, status: statusFilter });
      setItems(response.items);
      setTotal(response.total);
    } catch (loadError) {
      setError(describeStaffError(loadError));
      setItems([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [access.allowed, prototypeMode, page, pageSize, statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const reload = () => {
    void load();
  };

  const finishCreate = () => {
    setDialog(null);
    setFlash('员工建档成功，初始密码已在弹窗中一次性展示。');
    reload();
  };

  const finishReset = (revokedSessionCount: number) => {
    setDialog(null);
    setFlash(`密码已重置，撤销 ${revokedSessionCount} 个已登录会话。`);
    reload();
  };

  const finishStatus = () => {
    setDialog(null);
    setFlash('账号状态已更新。');
    reload();
  };

  return (
    <div className="flex flex-col gap-4" data-testid="staff-page">
      <PageHeader
        title="员工与权限"
        subtitle="仅「分管 / 区域经理」可建档、调整角色与重置密码；列表中的姓名与手机号由后端脱敏返回。"
        badges={
          <StatusPill tone="info" testId="staff-admin-badge">
            <UsersRound className="h-3 w-3" />
            管理员功能
          </StatusPill>
        }
        actions={
          access.allowed ? (
            <button
              type="button"
              data-testid="staff-create-button"
              disabled={!canWrite}
              onClick={() => setDialog({ kind: 'create' })}
              className="mw-btn mw-btn-primary disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Plus className="h-4 w-4" />
              新建员工
            </button>
          ) : undefined
        }
      />

      {prototypeMode ? (
        <div
          data-testid="staff-prototype-notice"
          className="flex items-center gap-2.5 rounded-mw-md border border-mw-warningBorder bg-mw-warningBg px-3.5 py-2.5 text-[13px] leading-5 text-mw-warningInk"
        >
          <ShieldCheck className="h-4 w-4 shrink-0" />
          <span>原型模式：员工管理需要真实后端</span>
        </div>
      ) : null}

      {authPending && !prototypeMode ? (
        <SectionCard testId="staff-auth-loading">
          <p className="text-[13px] text-mw-ink2">正在确认登录身份与角色…</p>
        </SectionCard>
      ) : !access.allowed ? (
        <SectionCard testId="staff-access-denied">
          <div className="flex items-start gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] bg-mw-dangerBg text-mw-dangerInk">
              <ShieldCheck className="h-4 w-4" />
            </span>
            <div className="space-y-1">
              <p className="text-[14px] font-medium text-mw-ink">当前角色不能管理员工与权限</p>
              <p className="text-[12.5px] leading-5 text-mw-ink2">{access.message}</p>
              <p className="text-[12.5px] leading-5 text-mw-ink3">
                如需建档、重置密码或启停用账号，请切换到「分管 / 区域经理」账号。即使直接调用接口，服务端也会返回 403 并提示无权限。
              </p>
            </div>
          </div>
        </SectionCard>
      ) : prototypeMode ? (
        <SectionCard title="员工列表" testId="staff-list-card">
          <EmptyState
            title="原型模式不读取真实员工数据"
            description="接入真实后端后，这里展示脱敏员工列表，并支持建档、重置密码与启停用。"
          />
        </SectionCard>
      ) : (
        <>
          <SectionCard
            title="员工列表"
            testId="staff-list-card"
            extra={
              <div className="flex flex-wrap items-center gap-2">
                <div data-testid="staff-status-filter">
                  <MwSelect
                    aria-label="账号状态筛选"
                    size="sm"
                    value={statusFilter}
                    options={STATUS_OPTIONS}
                    onChange={(event) => {
                      setStatusFilter(event.target.value as StaffStatusFilter);
                      setPage(1);
                    }}
                  />
                </div>
                <button
                  type="button"
                  data-testid="staff-refresh-button"
                  onClick={reload}
                  disabled={loading}
                  className="mw-btn mw-btn-outline disabled:opacity-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  刷新
                </button>
              </div>
            }
          >
            {flash ? <SuccessBanner message={flash} /> : null}
            {error ? (
              <div data-testid="staff-list-error" className="space-y-2">
                <ErrorBanner message={error} />
                <button type="button" onClick={reload} className="mw-btn mw-btn-outline">
                  重新加载
                </button>
              </div>
            ) : loading ? (
              <p data-testid="staff-list-loading" className="px-1 py-8 text-center text-[13px] text-mw-ink2">
                正在加载员工列表…
              </p>
            ) : items.length === 0 ? (
              <div data-testid="staff-list-empty">
                <EmptyState
                  title="暂无员工账号"
                  description="当前筛选条件下没有员工，可调整状态筛选或新建员工。"
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="mw-table" data-testid="staff-table">
                  <thead>
                    <tr>
                      <th>用户名</th>
                      <th>姓名（脱敏）</th>
                      <th>手机号（脱敏）</th>
                      <th>角色</th>
                      <th>项目范围</th>
                      <th>状态</th>
                      <th>版本</th>
                      <th className="text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item) => (
                      <tr key={item.staffId} data-testid={`staff-row-${item.staffId}`}>
                        <td className="font-medium text-mw-ink">{item.username}</td>
                        <td>{item.displayName}</td>
                        <td className="tabular-nums">{item.phone ?? '—'}</td>
                        <td>{roleCodesOf(item).map(roleLabel).join('、')}</td>
                        <td>{formatProjectScope(item.projectScope, projectNames)}</td>
                        <td>
                          <StatusPill
                            tone={item.accountStatus === 'ACTIVE' ? 'success' : 'neutral'}
                            testId={`staff-status-${item.staffId}`}
                          >
                            {statusLabel(item.accountStatus)}
                          </StatusPill>
                        </td>
                        <td className="tabular-nums">v{item.version}</td>
                        <td className="text-right">
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              data-testid={`staff-reset-${item.staffId}`}
                              disabled={!canWrite}
                              onClick={() => setDialog({ kind: 'reset', item })}
                              className="mw-btn mw-btn-outline disabled:opacity-50"
                            >
                              <KeyRound className="h-3.5 w-3.5" />
                              重置密码
                            </button>
                            <button
                              type="button"
                              data-testid={`staff-toggle-${item.staffId}`}
                              disabled={!canWrite}
                              onClick={() => setDialog({ kind: 'status', item })}
                              className="mw-btn mw-btn-outline disabled:opacity-50"
                            >
                              {item.accountStatus === 'ACTIVE' ? '停用' : '启用'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </SectionCard>
          {!loading && !error && items.length > 0 ? (
            <QftPagination
              page={page}
              pageSize={pageSize}
              total={total}
              pageSizeOptions={[10, 20, 50]}
              leftSummary={`共 ${total} 个员工账号`}
              rightMeta={<span>数据来自 /api/v1/staff</span>}
              onPageChange={setPage}
              onPageSizeChange={(nextSize) => {
                setPageSize(nextSize);
                setPage(1);
              }}
            />
          ) : null}
        </>
      )}

      {dialog?.kind === 'create' && canWrite ? (
        <CreateStaffDialog
          projectOptions={projectOptions}
          onClose={() => setDialog(null)}
          onCreated={finishCreate}
        />
      ) : null}
      {dialog?.kind === 'reset' && canWrite ? (
        <ResetPasswordDialog item={dialog.item} onClose={() => setDialog(null)} onFinished={finishReset} />
      ) : null}
      {dialog?.kind === 'status' && canWrite ? (
        <StatusDialog item={dialog.item} onClose={() => setDialog(null)} onUpdated={finishStatus} />
      ) : null}
    </div>
  );
}
