import { describe, expect, it } from 'vitest';
import {
  FAIL_CLOSED_MULTI_ROLE_STRATEGY,
  MATRIX_ROLES,
  PERMISSION_MATRIX,
  PERMISSION_OPERATION_CODES,
  evaluatePermission,
  getMatrixEntry,
  permissionsForRoles,
  type RoleDecisionMergeStrategy,
} from '../../src/auth/permission-matrix';

// P-01 §3.3 表格中的操作码顺序（单一数据源必须逐行覆盖，不允许留空）。
const EXPECTED_OPERATION_CODES = [
  'room:read', 'room:write', 'pricing:write', 'tenant:write', 'tenant:initial_review', 'tenant:final_review',
  'contract:write', 'paper_contract:manage', 'billing:generate', 'billing:collect', 'billing:waive',
  'checkout:inspect', 'checkout:approve:node1', 'checkout:approve:node2', 'checkout:approve:node3',
  'checkout:approve:node4', 'checkout:refund', 'repair:handle', 'performance:manage',
  'entrust:report_export', 'document:view_original', 'staff:manage',
];
// 已固化单元格（负责人签字前不得写成业务断言，PENDING 行仅断言仍为 PENDING）。
const CONFIRMED_ALLOW_BY_ROLE: Record<string, string[]> = {
  LEASING: ['room:read', 'room:write', 'tenant:write', 'tenant:initial_review', 'contract:write', 'billing:generate', 'checkout:inspect', 'checkout:approve:node1', 'repair:handle'],
  FINANCE: ['room:read', 'billing:collect', 'checkout:approve:node4', 'checkout:refund', 'performance:manage'],
  BUSINESS_MANAGER: ['checkout:approve:node2'],
  REGIONAL_MANAGER: ['checkout:approve:node3', 'performance:manage', 'staff:manage'],
};

describe('权限矩阵单一数据源（P-01 §3.3/§3.4，供 #161 参数化 Runner 枚举）', () => {
  it('矩阵完整性：22 个操作码、4 类角色、无空单元格、无重复、项目范围标记符合 Spec', () => {
    expect(PERMISSION_MATRIX).toHaveLength(22);
    expect(PERMISSION_OPERATION_CODES).toEqual(EXPECTED_OPERATION_CODES);
    expect(new Set(PERMISSION_OPERATION_CODES).size).toBe(22);
    expect(MATRIX_ROLES).toEqual(['LEASING', 'FINANCE', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER']);
    for (const entry of PERMISSION_MATRIX) {
      expect(entry.domainIssue).toMatch(/^#\d+/);
      expect(Object.keys(entry.decisions).sort()).toEqual(['BUSINESS_MANAGER', 'FINANCE', 'LEASING', 'REGIONAL_MANAGER']);
      for (const role of MATRIX_ROLES) {
        expect(['ALLOW', 'DENY', 'PENDING'].includes(entry.decisions[role])).toBe(true);
      }
    }
    expect(PERMISSION_MATRIX.filter((entry) => !entry.requiresProjectScope).map((entry) => entry.operationCode)).toEqual(['staff:manage']);
  });

  it('已固化单元格：ALLOW/DENY 按 Spec 判定，全待确认行保持 PENDING', () => {
    expect(evaluatePermission('room:read', ['LEASING'])).toBe('ALLOW');
    expect(evaluatePermission('room:read', ['FINANCE'])).toBe('ALLOW');
    expect(evaluatePermission('room:read', ['BUSINESS_MANAGER'])).toBe('PENDING');
    expect(evaluatePermission('room:write', ['FINANCE'])).toBe('DENY');
    expect(evaluatePermission('billing:generate', ['FINANCE'])).toBe('DENY');
    expect(evaluatePermission('billing:collect', ['LEASING'])).toBe('DENY');
    expect(evaluatePermission('checkout:approve:node1', ['LEASING'])).toBe('ALLOW');
    expect(evaluatePermission('checkout:approve:node1', ['BUSINESS_MANAGER'])).toBe('DENY');
    expect(evaluatePermission('checkout:approve:node3', ['REGIONAL_MANAGER'])).toBe('ALLOW');
    expect(evaluatePermission('checkout:approve:node3', ['LEASING'])).toBe('DENY');
    expect(evaluatePermission('performance:manage', ['REGIONAL_MANAGER'])).toBe('ALLOW');
    expect(evaluatePermission('performance:manage', ['LEASING'])).toBe('DENY');
    // P-01 §3.3 / #288 拍板：员工管理仅由 REGIONAL_MANAGER 承担，其余内部角色显式拒绝。
    expect(evaluatePermission('staff:manage', ['REGIONAL_MANAGER'])).toBe('ALLOW');
    expect(evaluatePermission('staff:manage', ['LEASING'])).toBe('DENY');
    expect(evaluatePermission('staff:manage', ['FINANCE'])).toBe('DENY');
    expect(evaluatePermission('staff:manage', ['BUSINESS_MANAGER'])).toBe('DENY');
    for (const operationCode of ['pricing:write', 'tenant:final_review', 'paper_contract:manage', 'entrust:report_export', 'document:view_original']) {
      for (const role of MATRIX_ROLES) {
        expect(evaluatePermission(operationCode, [role])).toBe('PENDING');
      }
    }
  });

  it('未知操作码与零角色一律返回 PENDING（fail-closed）', () => {
    expect(evaluatePermission('unknown:operation', ['LEASING'])).toBe('PENDING');
    expect(evaluatePermission('room:read', [])).toBe('PENDING');
    expect(getMatrixEntry('unknown:operation')).toBeUndefined();
    expect(getMatrixEntry('room:read')?.domainIssue).toBe('#9/#11');
  });

  it('多角色合并口径未拍板（TBD-AUTH-02）：默认 fail-closed，且策略可替换', () => {
    expect(FAIL_CLOSED_MULTI_ROLE_STRATEGY.name).toBe('FAIL_CLOSED_UNTIL_TBD_AUTH_02');
    expect(evaluatePermission('room:read', ['LEASING', 'FINANCE'])).toBe('PENDING');
    expect(evaluatePermission('room:write', ['LEASING', 'FINANCE'])).toBe('PENDING');
    expect(permissionsForRoles(['LEASING', 'FINANCE'])).toEqual([]);
    const unionStrategy: RoleDecisionMergeStrategy = {
      name: 'UNION_TEST_ONLY_NOT_A_BUSINESS_DECISION',
      merge: (decisions) => (decisions.includes('DENY') ? 'DENY' : decisions.includes('ALLOW') ? 'ALLOW' : 'PENDING'),
    };
    expect(evaluatePermission('room:read', ['LEASING', 'FINANCE'], unionStrategy)).toBe('ALLOW');
    expect(evaluatePermission('room:write', ['LEASING', 'FINANCE'], unionStrategy)).toBe('DENY');
  });

  it('单角色权限集合仅包含 ALLOW 操作码，DENY/PENDING 不进入 profile.permissions', () => {
    for (const role of MATRIX_ROLES) {
      expect(permissionsForRoles([role])).toEqual(CONFIRMED_ALLOW_BY_ROLE[role]);
    }
    expect(permissionsForRoles(['LEASING']).includes('billing:collect')).toBe(false);
    expect(permissionsForRoles(['FINANCE']).includes('room:write')).toBe(false);
    expect(permissionsForRoles(['BUSINESS_MANAGER']).includes('staff:manage')).toBe(false);
  });
});
