import type { InternalRoleCode } from '@prisma/client';

export type MatrixRoleCode = InternalRoleCode | 'CLIENT_READONLY';
export type MatrixDecision = 'ALLOW' | 'DENY' | 'PENDING';

export interface PermissionMatrixEntry<R extends MatrixRoleCode = InternalRoleCode> {
  operationCode: string;
  domainIssue: string;
  decisions: Record<R, MatrixDecision>;
  requiresProjectScope: boolean;
}

/**
 * 一人多角色时的判定合并策略（P-01 TBD-AUTH-02 未拍板）。
 * 抽象为可替换策略：默认实现 fail-closed，不猜测并集 / 交集口径。
 */
export interface RoleDecisionMergeStrategy {
  name: string;
  merge(decisions: readonly MatrixDecision[]): MatrixDecision;
}

const ALLOW: MatrixDecision = 'ALLOW';
const DENY: MatrixDecision = 'DENY';
const PENDING: MatrixDecision = 'PENDING';

export const MATRIX_ROLES: readonly InternalRoleCode[] = ['LEASING', 'FINANCE', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER'];

type DecisionTuple = readonly [MatrixDecision, MatrixDecision, MatrixDecision, MatrixDecision];
const row = (operationCode: string, domainIssue: string, [LEASING, FINANCE, BUSINESS_MANAGER, REGIONAL_MANAGER]: DecisionTuple, requiresProjectScope = true): PermissionMatrixEntry => ({
  operationCode,
  domainIssue,
  decisions: { LEASING, FINANCE, BUSINESS_MANAGER, REGIONAL_MANAGER },
  requiresProjectScope,
});

// 单一数据源，严格复刻 P-01 §3.3；PENDING 表示 TBD-AUTH-01 未拍板，禁止在此硬编码角色判断。
export const PERMISSION_MATRIX: readonly PermissionMatrixEntry[] = [
  row('room:read', '#9/#11', [ALLOW, ALLOW, PENDING, PENDING]),
  row('room:write', '#9/#11', [ALLOW, DENY, PENDING, PENDING]),
  row('pricing:write', '#10', [PENDING, PENDING, PENDING, PENDING]),
  row('tenant:write', '#12', [ALLOW, DENY, PENDING, PENDING]),
  row('tenant:initial_review', '#12', [ALLOW, DENY, DENY, DENY]),
  row('tenant:final_review', '#12', [PENDING, PENDING, PENDING, PENDING]),
  row('contract:write', '#13', [ALLOW, DENY, PENDING, PENDING]),
  row('paper_contract:manage', '#14', [PENDING, PENDING, PENDING, PENDING]),
  row('billing:generate', '#15', [ALLOW, DENY, PENDING, PENDING]),
  row('billing:collect', '#15', [DENY, ALLOW, PENDING, PENDING]),
  row('billing:waive', '#15', [PENDING, PENDING, DENY, DENY]),
  row('checkout:inspect', '#18', [ALLOW, DENY, DENY, DENY]),
  row('checkout:approve:node1', '#18', [ALLOW, DENY, DENY, DENY]),
  row('checkout:approve:node2', '#18', [DENY, DENY, ALLOW, DENY]),
  row('checkout:approve:node3', '#18', [DENY, DENY, DENY, ALLOW]),
  row('checkout:approve:node4', '#18', [DENY, ALLOW, DENY, DENY]),
  row('checkout:refund', '#18', [DENY, ALLOW, DENY, DENY]),
  row('repair:handle', '#17', [ALLOW, DENY, PENDING, PENDING]),
  row('performance:manage', '#20', [DENY, ALLOW, DENY, ALLOW]),
  row('entrust:report_export', '#19', [PENDING, PENDING, PENDING, PENDING]),
  row('document:view_original', '#19/#50', [PENDING, PENDING, PENDING, PENDING]),
  row('staff:manage', '#51', [PENDING, PENDING, PENDING, PENDING], false),
];

/**
 * RQ-002 §3.2 的 project:create 单元格：LEASING/BUSINESS_MANAGER/REGIONAL_MANAGER 待确认、
 * FINANCE 拒绝，且建项目不绑定项目范围（requiresProjectScope=false）。
 * TBD-RQ002-09 未拍板前先登记为 TBD 扩展行，不改动 P-01 已签字的 PERMISSION_MATRIX（22 行）；
 * 拍板完成后整体迁入 PERMISSION_MATRIX，并同步矩阵操作数断言。
 */
export const TBD_PERMISSION_MATRIX: readonly PermissionMatrixEntry[] = [
  row('project:create', '#56', [PENDING, DENY, PENDING, PENDING], false),
];

/** 运行时实际参与判定的矩阵：P-01 已固化行 + 等待负责人拍板的 TBD 扩展行。 */
export const EVALUATED_PERMISSION_MATRIX: readonly PermissionMatrixEntry[] = [...PERMISSION_MATRIX, ...TBD_PERMISSION_MATRIX];

export const PERMISSION_OPERATION_CODES: readonly string[] = PERMISSION_MATRIX.map((entry) => entry.operationCode);

export function getMatrixEntry(operationCode: string): PermissionMatrixEntry | undefined {
  return EVALUATED_PERMISSION_MATRIX.find((entry) => entry.operationCode === operationCode);
}

export const FAIL_CLOSED_MULTI_ROLE_STRATEGY: RoleDecisionMergeStrategy = Object.freeze({
  name: 'FAIL_CLOSED_UNTIL_TBD_AUTH_02',
  merge: (decisions: readonly MatrixDecision[]): MatrixDecision => (decisions.length === 1 ? decisions[0] : PENDING),
});

/** 未知操作码、空角色集合与 PENDING 一律不授予权限（fail-closed，Guard 统一转 403 AUTH_FORBIDDEN）。 */
export function evaluatePermission(
  operationCode: string,
  roles: readonly InternalRoleCode[],
  strategy: RoleDecisionMergeStrategy = FAIL_CLOSED_MULTI_ROLE_STRATEGY,
): MatrixDecision {
  const entry = getMatrixEntry(operationCode);
  if (!entry || roles.length === 0) return PENDING;
  return strategy.merge(roles.map((role) => entry.decisions[role]));
}

/** 仅返回已固化 ALLOW 的操作码，用于写入 AuthProfilePayload.permissions。 */
export function permissionsForRoles(
  roles: readonly InternalRoleCode[],
  strategy: RoleDecisionMergeStrategy = FAIL_CLOSED_MULTI_ROLE_STRATEGY,
): string[] {
  return EVALUATED_PERMISSION_MATRIX.filter((entry) => evaluatePermission(entry.operationCode, roles, strategy) === ALLOW).map((entry) => entry.operationCode);
}
