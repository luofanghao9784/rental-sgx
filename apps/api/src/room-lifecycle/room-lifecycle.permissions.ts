import type { InternalRoleCode } from '@prisma/client';
import {
  FAIL_CLOSED_MULTI_ROLE_STRATEGY,
  type MatrixDecision,
  type PermissionMatrixEntry,
  type RoleDecisionMergeStrategy,
} from '../auth/permission-matrix';

/**
 * RQ-004 §3.2 房态全流程新增操作码（#61–#66）：LEASING 允许、FINANCE 拒绝、BM/RM 待确认。
 * P-01 已签字 22 行矩阵与 RUNTIME 28 行基线保持零改动，本扩展层仅参与运行时判定。
 */
export type RoomLifecycleOperationCode =
  | 'room:status_transition'
  | 'earnest:manage'
  | 'handover:sign'
  | 'contract:renew'
  | 'room:exchange'
  | 'checkout:initiate';

export const ROOM_LIFECYCLE_OPERATION_CODES: readonly RoomLifecycleOperationCode[] = [
  'room:status_transition',
  'earnest:manage',
  'handover:sign',
  'contract:renew',
  'room:exchange',
  'checkout:initiate',
];

const ROOM_LIFECYCLE_DECISIONS: Record<InternalRoleCode, MatrixDecision> = {
  LEASING: 'ALLOW',
  FINANCE: 'DENY',
  BUSINESS_MANAGER: 'PENDING',
  REGIONAL_MANAGER: 'PENDING',
};

const roomLifecycleRow = (operationCode: RoomLifecycleOperationCode, domainIssue: string): PermissionMatrixEntry => ({
  operationCode,
  domainIssue,
  decisions: { ...ROOM_LIFECYCLE_DECISIONS },
  requiresProjectScope: true,
});

/** TBD-AUTH-01 待签字扩展层：与 P-01 已签字矩阵分表维护，签字固化后再迁入基础矩阵。 */
export const TBD_ROOM_LIFECYCLE_PERMISSION_MATRIX: readonly PermissionMatrixEntry[] = [
  roomLifecycleRow('room:status_transition', '#61'),
  roomLifecycleRow('earnest:manage', '#62'),
  roomLifecycleRow('handover:sign', '#63'),
  roomLifecycleRow('contract:renew', '#64'),
  roomLifecycleRow('room:exchange', '#65'),
  roomLifecycleRow('checkout:initiate', '#66'),
];

/** 未知操作码、空角色集合与 PENDING 一律 fail-closed（Service 转 403 AUTH_FORBIDDEN）。 */
export function evaluateTbdRoomLifecyclePermission(
  operationCode: string,
  roles: readonly InternalRoleCode[],
  strategy: RoleDecisionMergeStrategy = FAIL_CLOSED_MULTI_ROLE_STRATEGY,
): MatrixDecision {
  const entry = TBD_ROOM_LIFECYCLE_PERMISSION_MATRIX.find((row) => row.operationCode === operationCode);
  if (!entry || roles.length === 0) return 'PENDING';
  return strategy.merge(roles.map((role) => entry.decisions[role]));
}