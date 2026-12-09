import type { MatrixDecision } from './permission-matrix';

/**
 * 委托方只读（CLIENT_READONLY）共享读扩展层（RQ-005 §3.2 / §3.3）：
 * 与 P-01 已签字 PERMISSION_MATRIX（22 行）、RUNTIME_PERMISSION_MATRIX（28 行）分表维护，
 * 基础矩阵与既有待确认扩展层零改动；仅用于 #22 共享读通道上的外部主体只读判定。
 * 未登记操作码一律 PENDING（fail-closed）。
 */
export interface ClientReadonlyViewMatrixEntry {
  operationCode: string;
  domainIssue: string;
  decision: MatrixDecision;
  requiresProjectScope: boolean;
}

export const TBD_CLIENT_READONLY_VIEW_MATRIX: readonly ClientReadonlyViewMatrixEntry[] = [
  { operationCode: 'tenant:read', domainIssue: '#12/#22', decision: 'ALLOW', requiresProjectScope: true },
];

export function evaluateClientReadonlyViewPermission(operationCode: string): MatrixDecision {
  const entry = TBD_CLIENT_READONLY_VIEW_MATRIX.find((row) => row.operationCode === operationCode);
  return entry ? entry.decision : 'PENDING';
}
