'use client';

import React from 'react';
import { StatusPill, type Tone } from './ui';
import type { RoomStatus } from '@/prototype/types';

/**
 * 房态的「色块 + 文字 + 图例」三冗余定义。
 *
 * 需求基线要求房态不能只靠颜色区分，所以色块、文字、图例三处都从这里取。
 */
export const ROOM_STATUS_META: Record<
  RoomStatus,
  { label: string; tone: Tone; cell: string; dot: string }
> = {
  UNCLEARED: {
    label: '未配完',
    tone: 'neutral',
    cell: 'bg-[#dfe5ee] text-[#4f5368] border-[#cfd8e4]',
    dot: 'bg-[#dfe5ee]',
  },
  AVAILABLE: {
    label: '可租',
    tone: 'success',
    cell: 'bg-[#eaf8f0] text-[#1b7a45] border-[#bfe6cf]',
    dot: 'bg-[#8fd6ab]',
  },
  OCCUPIED: {
    label: '在租',
    tone: 'info',
    cell: 'bg-[#e4eeff] text-[#185bb1] border-[#c9dcff]',
    dot: 'bg-[#8fb6f7]',
  },
};

export const ROOM_STATUS_LEGEND = [
  { color: 'bg-[#dfe5ee]', label: '未配完' },
  { color: 'bg-[#8fd6ab]', label: '可租' },
  { color: 'bg-[#8fb6f7]', label: '在租' },
];

export function RoomStatusPill({ status, testId }: { status: RoomStatus; testId?: string }) {
  const meta = ROOM_STATUS_META[status];
  return (
    <StatusPill tone={meta.tone} testId={testId}>
      {meta.label}
    </StatusPill>
  );
}
