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
  // 项目列表接口 /api/v1/property/projects 尚未提供：真实模式也先用原型数据集的项目名占位。
  const projectOptions = useMemo<StaffProjectOption[]>(
    () => [{ value: dataset.project.id, label: dataset.project.name }],
    [dataset.project.id, dataset.project.name],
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
