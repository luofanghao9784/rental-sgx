'use client';

import React from 'react';
import { StatusPill, type Tone } from './ui';
import { CHECKOUT_STATUS_LABEL } from '@/prototype/checkout-actions';
import { roleName } from '@/prototype/role';
import type { ApprovalNode, CheckoutStatus } from '@/prototype/types';

const CHECKOUT_STATUS_TONE: Record<CheckoutStatus, Tone> = {
  PENDING_INSPECTION: 'warning',
  PENDING_APPROVAL: 'info',
  PENDING_REFUND: 'warning',
  REFUNDED: 'success',
  CANCELLED: 'neutral',
};

export function CheckoutStatusPill({
  status,
  testId,
}: {
  status: CheckoutStatus;
  testId?: string;
}) {
  return (
    <StatusPill tone={CHECKOUT_STATUS_TONE[status]} testId={testId}>
      {CHECKOUT_STATUS_LABEL[status]}
    </StatusPill>
  );
}

/** 审批节点徽标：待签 / 已通过 + 签字人。 */
export function ApprovalNodePill({
  node,
  testId,
}: {
  node: ApprovalNode;
  testId?: string;
}) {
  if (node.status === 'APPROVED') {
    return (
      <StatusPill tone="success" testId={testId}>
        已通过 · {node.actor}
      </StatusPill>
    );
  }
  if (node.status === 'REJECTED') {
    return (
      <StatusPill tone="danger" testId={testId}>
        已驳回
      </StatusPill>
    );
  }
  return (
    <StatusPill tone="neutral" testId={testId}>
      待签 · {roleName(node.role)}
    </StatusPill>
  );
}
