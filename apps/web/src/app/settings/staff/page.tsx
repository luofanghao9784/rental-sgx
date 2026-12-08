'use client';

import React, { useMemo } from 'react';
import { isPrototypeMode, useAuth, type AuthProfile } from '@/components/auth-provider';
import { StaffPageView } from '@/components/staff/staff-admin-view';
import { normalizeRoleCodes, type StaffProjectOption } from '@/lib/staff-admin';
import { usePrototypeState } from '@/prototype/store';

type ProfileWithRoles = AuthProfile & { roles?: unknown };

export default function StaffPage() {
  const prototypeMode = isPrototypeMode();
  const { profile, status } = useAuth();
  const { role, dataset } = usePrototypeState();
  const profileRoles = normalizeRoleCodes((profile as ProfileWithRoles | null)?.roles);
  const roleCodes = prototypeMode ? [role] : profileRoles;
  // 项目列表接口 /api/v1/property/projects 尚未提供：真实模式不传占位项目 id（后端契约要求 UUID），
  // 仅原型模式沿用数据集项目名；真实模式暂只支持「全部项目」数据范围。
  const projectOptions = useMemo<StaffProjectOption[]>(
    () => (prototypeMode ? [{ value: dataset.project.id, label: dataset.project.name }] : []),
    [prototypeMode, dataset.project.id, dataset.project.name],
  );

  return (
    <StaffPageView
      prototypeMode={prototypeMode}
      roleCodes={roleCodes}
      projectOptions={projectOptions}
      authPending={!prototypeMode && status === 'loading'}
    />
  );
}
