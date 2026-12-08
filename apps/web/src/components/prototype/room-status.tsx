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
    cell: 'bg-mw-surfaceMuted text-mw-ink2 border-mw-border',
    dot: 'bg-mw-ink4',
  },
  AVAILABLE: {
    label: '可租',
    tone: 'success',
    cell: 'bg-mw-successBg text-mw-successInk border-mw-successBorder',
    dot: 'bg-mw-success',
  },
  OCCUPIED: {
    label: '在租',
    tone: 'info',
    cell: 'bg-mw-infoBg text-mw-selectedText border-mw-infoBorder',
    dot: 'bg-mw-cobalt',
  },
};

export const ROOM_STATUS_LEGEND = [
  { color: 'bg-mw-ink4', label: '未配完' },
  { color: 'bg-mw-success', label: '可租' },
  { color: 'bg-mw-cobalt', label: '在租' },
];

export function RoomStatusPill({ status, testId }: { status: RoomStatus; testId?: string }) {
  const meta = ROOM_STATUS_META[status];
  return (
    <StatusPill tone={meta.tone} testId={testId}>
      {meta.label}
    </StatusPill>
  );
}
