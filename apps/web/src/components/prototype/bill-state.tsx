'use client';

import React from 'react';
import { StatusPill, type Tone } from './ui';
import type { BillState } from '@/prototype/rules';
import type { ContractStatus } from '@/prototype/types';

export const BILL_STATE_META: Record<BillState, { label: string; tone: Tone }> = {
  PAID: { label: '已结清', tone: 'success' },
  PARTIAL: { label: '部分已收', tone: 'info' },
  UNPAID: { label: '未收', tone: 'neutral' },
  OVERDUE: { label: '已逾期', tone: 'danger' },
};

export function BillStatePill({ state, testId }: { state: BillState; testId?: string }) {
  const meta = BILL_STATE_META[state];
  return (
    <StatusPill tone={meta.tone} testId={testId}>
      {meta.label}
    </StatusPill>
  );
}

export const CONTRACT_STATUS_META: Record<ContractStatus, { label: string; tone: Tone }> = {
  PENDING_FILING: { label: '待备案', tone: 'warning' },
  ACTIVE: { label: '在租', tone: 'info' },
  EXCHANGING: { label: '换房中', tone: 'warning' },
  TERMINATED: { label: '已终止', tone: 'neutral' },
};

export function ContractStatusPill({ status, testId }: { status: ContractStatus; testId?: string }) {
  const meta = CONTRACT_STATUS_META[status];
  return (
    <StatusPill tone={meta.tone} testId={testId}>
      {meta.label}
    </StatusPill>
  );
}

export function FilingPill({
  status,
  testId,
}: {
  status: '待录入' | '已录入';
  testId?: string;
}) {
  return (
    <StatusPill tone={status === '已录入' ? 'success' : 'warning'} testId={testId}>
      备案{status}
    </StatusPill>
  );
}
