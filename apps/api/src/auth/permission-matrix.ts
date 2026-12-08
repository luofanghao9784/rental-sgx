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
  row('staff:manage', '#51', [DENY, DENY, DENY, ALLOW], false),
];

/**
 * TBD-AUTH-01 / TBD-FILE-08 / TBD-RQ002-09 待签字扩展层：与 P-01 已签字 PERMISSION_MATRIX（22 行）分表维护，基础矩阵零改动。
 * - project:create（RQ-002 §3.2）：LEASING/BUSINESS_MANAGER/REGIONAL_MANAGER 待确认、FINANCE 拒绝，且不绑定项目范围。
 * - file:* 5 行（P-02 §3.3 新增操作码）：未签字单元格保持 PENDING，待负责人签字固化后再迁入 PERMISSION_MATRIX 并同步矩阵操作数断言。
 * 扩展行仅参与运行时判定（见 RUNTIME_PERMISSION_MATRIX），不写入已签字的 profile.permissions。
 */
export const TBD_PERMISSION_MATRIX: readonly PermissionMatrixEntry[] = [
  row('project:create', '#56', [PENDING, DENY, PENDING, PENDING], false),
];

/** P-02 §3.3 文件操作码待签字扩展层（与 #260 的 project:create 行分表维护，便于各自拍板后独立迁入基础矩阵）。 */
export const TBD_FILE_PERMISSION_MATRIX: readonly PermissionMatrixEntry[] = [
  row('file:upload', '#50', [ALLOW, PENDING, PENDING, PENDING]),
  row('file:download', '#50', [ALLOW, PENDING, PENDING, PENDING]),
  row('file:original_grant', '#19', [PENDING, PENDING, PENDING, PENDING]),
  row('file:delete', '#50', [PENDING, PENDING, PENDING, PENDING]),
  row('file:legal_hold', '#50', [PENDING, PENDING, PENDING, PENDING]),
];

/**
 * RQ-005 §3.2 tenant:read 待签字扩展层（TBD-RQ005-09 未拍板）：与已签字矩阵分表维护，不扩 RUNTIME_PERMISSION_MATRIX 常量长度。
 * LEASING 允许租客只读；FINANCE/BUSINESS_MANAGER/REGIONAL_MANAGER 未签字保持 PENDING（fail-closed 403），且绑定项目范围。
 */
export const TBD_TENANT_PERMISSION_MATRIX: readonly PermissionMatrixEntry[] = [
  row('tenant:read', '#12', [ALLOW, PENDING, PENDING, PENDING]),
];

/**
/**
 * RQ-010 §3.2 repair:* 待签字扩展层（TBD-RQ010-03 未拍板，D1 决策先全 PENDING）：不扩 RUNTIME 常量长度，
 * 经 LOOKUP_PERMISSION_MATRIX 参与运行时判定（fail-closed 403），签字后再迁入已签字矩阵。
 */
export const TBD_REPAIR_PERMISSION_MATRIX: readonly PermissionMatrixEntry[] = [
  row('repair:read', '#17', [PENDING, PENDING, PENDING, PENDING]),
  row('repair:create_internal', '#17', [PENDING, PENDING, PENDING, PENDING]),
  row('repair:judge_responsibility', '#17', [PENDING, PENDING, PENDING, PENDING]),
];

/**
 * RQ-011 §3.2 checkout:settle 待签字扩展层（TBD-RQ011-06 未拍板）：与已签字矩阵分表维护，不扩 RUNTIME_PERMISSION_MATRIX 常量长度。
 * LEASING/FINANCE 允许结算确认；BUSINESS_MANAGER/REGIONAL_MANAGER 未签字保持 PENDING（fail-closed 403），且绑定项目范围。
 */
export const TBD_CHECKOUT_PERMISSION_MATRIX: readonly PermissionMatrixEntry[] = [
  row('checkout:settle', '#18', [ALLOW, ALLOW, PENDING, PENDING]),
];

/**
 * RQ-006 §3.2 合同与备案待签字扩展层：contract:read 只读允许 LEASING/FINANCE，
 * 住建/公安备案三类写操作仅 LEASING 允许、FINANCE 拒绝、其余角色保持 PENDING（fail-closed 403），均绑定项目范围。
 */
export const TBD_CONTRACT_PERMISSION_MATRIX: readonly PermissionMatrixEntry[] = [
  row('contract:read', '#13', [ALLOW, ALLOW, PENDING, PENDING]),
  row('contract:housing_filing', '#13', [ALLOW, DENY, PENDING, PENDING]),
  row('contract:housing_filing_export', '#13', [ALLOW, DENY, PENDING, PENDING]),
  row('contract:police_filing', '#13', [ALLOW, DENY, PENDING, PENDING]),

];

/**
 * RQ-009 §3.2 智能电表操作码待签字扩展层（Issue #209）：与已签字基础矩阵分表维护，旧矩阵 22 行零改动。
 * - smart_meter:read：LEASING/FINANCE 允许，BUSINESS_MANAGER/REGIONAL_MANAGER 待确认；
 * - smart_meter:recharge：FINANCE 允许，LEASING 待确认，BUSINESS_MANAGER/REGIONAL_MANAGER 拒绝；
 * - smart_meter:config / smart_meter:power_control / smart_meter:simulate_reading：均未签字，PENDING fail-closed。
 * 全部 requiresProjectScope=true；拍板后整体迁入 PERMISSION_MATRIX 并同步矩阵操作数断言。
 */
export const TBD_SMART_METER_PERMISSION_MATRIX: readonly PermissionMatrixEntry[] = [
  row('smart_meter:read', '#209', [ALLOW, ALLOW, PENDING, PENDING]),
  row('smart_meter:config', '#209', [PENDING, PENDING, PENDING, PENDING]),
  row('smart_meter:recharge', '#209', [PENDING, ALLOW, DENY, DENY]),
  row('smart_meter:power_control', '#209', [PENDING, DENY, PENDING, PENDING]),
  row('smart_meter:simulate_reading', '#209', [PENDING, DENY, PENDING, PENDING]),

];


/** #260 已登记的判定矩阵：P-01 已固化 22 行 + project:create 扩展行（长度被既有测试锁定，保持 23）。 */
export const EVALUATED_PERMISSION_MATRIX: readonly PermissionMatrixEntry[] = [...PERMISSION_MATRIX, ...TBD_PERMISSION_MATRIX];

/**
 * 运行时实际参与判定的矩阵：EVALUATED + P-02 file:* 扩展层（长度被既有测试锁定为 28）。
 * RQ-009 smart_meter:* 不并入此处：其协议要求 config/power_control/simulate_reading 在路由守卫 fail-closed，
 * read/recharge 的允许判定由智能电表服务通过 evaluateTbdSmartMeterPermission 在本域内完成，避免改动旧基线。
 */
export const RUNTIME_PERMISSION_MATRIX: readonly PermissionMatrixEntry[] = [...EVALUATED_PERMISSION_MATRIX, ...TBD_FILE_PERMISSION_MATRIX];
export const PERMISSION_OPERATION_CODES: readonly string[] = PERMISSION_MATRIX.map((entry) => entry.operationCode);

/**
 * RQ-008 §3.2 billing:read 待签字扩展层（BM/RM 未拍板保持 PENDING）：仅并入 LOOKUP，不扩 RUNTIME 常量长度。
 * LEASING/FINANCE 允许只读；CLIENT_READONLY 只读列由外部认证后续接入（本期 fail-closed）。
 */
export const TBD_BILLING_PERMISSION_MATRIX: readonly PermissionMatrixEntry[] = [
  row('billing:read', '#15', [ALLOW, ALLOW, PENDING, PENDING]),
];

/** 运行时判定查找表：已登记 RUNTIME 行 + RQ-005 tenant:read / RQ-010 repair:* / RQ-011 checkout:settle / RQ-006 contract:* / RQ-008 billing:read 待签字扩展行（RUNTIME 常量长度保持既有断言值 28）。 */
const LOOKUP_PERMISSION_MATRIX: readonly PermissionMatrixEntry[] = [
  ...RUNTIME_PERMISSION_MATRIX,
  ...TBD_TENANT_PERMISSION_MATRIX,
  ...TBD_REPAIR_PERMISSION_MATRIX,
  ...TBD_CHECKOUT_PERMISSION_MATRIX,
  ...TBD_CONTRACT_PERMISSION_MATRIX,
  ...TBD_BILLING_PERMISSION_MATRIX,
];

export function getMatrixEntry(operationCode: string): PermissionMatrixEntry | undefined {
  return LOOKUP_PERMISSION_MATRIX.find((entry) => entry.operationCode === operationCode);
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

/** RQ-009 智能电表待签字扩展层求值：仅在本域服务内使用；未知码、空角色与多角色均 fail-closed 为 PENDING。 */
export function evaluateTbdSmartMeterPermission(
  operationCode: string,
  roles: readonly InternalRoleCode[],
  strategy: RoleDecisionMergeStrategy = FAIL_CLOSED_MULTI_ROLE_STRATEGY,
): MatrixDecision {
  const entry = TBD_SMART_METER_PERMISSION_MATRIX.find((item) => item.operationCode === operationCode);
  if (!entry || roles.length === 0) return PENDING;
  return strategy.merge(roles.map((role) => entry.decisions[role]));
}

/** 仅返回已固化 ALLOW 的操作码（只遍历已签字 PERMISSION_MATRIX），用于写入 AuthProfilePayload.permissions；TBD 扩展行不进入已签字权限清单。 */
export function permissionsForRoles(
  roles: readonly InternalRoleCode[],
  strategy: RoleDecisionMergeStrategy = FAIL_CLOSED_MULTI_ROLE_STRATEGY,
): string[] {
  return PERMISSION_MATRIX.filter((entry) => evaluatePermission(entry.operationCode, roles, strategy) === ALLOW).map((entry) => entry.operationCode);
}