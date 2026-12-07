'use client';

import React from 'react';
import { StatusPill, type Tone } from './ui';
import type { TenantStage } from '@/prototype/types';

export const TENANT_STAGE_META: Record<TenantStage, { label: string; tone: Tone }> = {
  PENDING_INITIAL: { label: '待初审', tone: 'neutral' },
  PENDING_FINAL: { label: '待终审', tone: 'warning' },
  APPROVED: { label: '已通过', tone: 'success' },
  REJECTED: { label: '已驳回', tone: 'danger' },
};

export function TenantStagePill({ stage, testId }: { stage: TenantStage; testId?: string }) {
  const meta = TENANT_STAGE_META[stage];
  return (
    <StatusPill tone={meta.tone} testId={testId}>
      {meta.label}
    </StatusPill>
  );
}
