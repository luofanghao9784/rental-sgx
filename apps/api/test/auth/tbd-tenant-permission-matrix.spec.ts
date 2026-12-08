import { describe, expect, it } from 'vitest';
import {
  EVALUATED_PERMISSION_MATRIX,
  MATRIX_ROLES,
  PERMISSION_MATRIX,
  RUNTIME_PERMISSION_MATRIX,
  TBD_TENANT_PERMISSION_MATRIX,
  evaluatePermission,
  getMatrixEntry,
  permissionsForRoles,
} from '../../src/auth/permission-matrix';

// RQ-005 §3.2 的 tenant:read 行：TBD-RQ005-09 未拍板前以独立 TBD 扩展层登记，运行时经 getMatrixEntry 参与 fail-closed 判定，
// 已签字的 PERMISSION_MATRIX / EVALUATED / RUNTIME 常量长度与既有断言行保持零改动。
describe('RQ-005 tenant:read 待签字权限矩阵扩展层（TBD-RQ005-09 待拍板，fail-closed）', () => {
  it('基础矩阵与运行时矩阵长度不变，tenant:read 仅登记在独立扩展层', () => {
    expect(PERMISSION_MATRIX).toHaveLength(22);
    expect(EVALUATED_PERMISSION_MATRIX).toHaveLength(23);
    expect(RUNTIME_PERMISSION_MATRIX).toHaveLength(28);
    expect(TBD_TENANT_PERMISSION_MATRIX.map((entry) => entry.operationCode)).toEqual(['tenant:read']);
    expect(RUNTIME_PERMISSION_MATRIX.some((entry) => entry.operationCode === 'tenant:read')).toBe(false);
  });

  it('tenant:read 行决策与 RQ-005 §3.2 一致：LEASING 允许、其余角色待确认、绑定项目范围', () => {
    const entry = getMatrixEntry('tenant:read');
    expect(entry?.domainIssue).toBe('#12');
    expect(entry?.requiresProjectScope).toBe(true);
    expect(entry?.decisions).toEqual({ LEASING: 'ALLOW', FINANCE: 'PENDING', BUSINESS_MANAGER: 'PENDING', REGIONAL_MANAGER: 'PENDING' });
  });

  it('运行时判定逐格生效：LEASING ALLOW、其余角色与多角色/空角色 PENDING（fail-closed）', () => {
    expect(evaluatePermission('tenant:read', ['LEASING'])).toBe('ALLOW');
    for (const role of ['FINANCE', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER'] as const) {
      expect(evaluatePermission('tenant:read', [role])).toBe('PENDING');
    }
    expect(evaluatePermission('tenant:read', ['LEASING', 'FINANCE'])).toBe('PENDING');
    expect(evaluatePermission('tenant:read', [])).toBe('PENDING');
  });

  it('已签字 profile.permissions 维持 base-only：LEASING 仍 9 项且不含 tenant:read', () => {
    expect(permissionsForRoles(['LEASING'])).toHaveLength(9);
    for (const role of MATRIX_ROLES) {
      expect(permissionsForRoles([role]).includes('tenant:read')).toBe(false);
    }
  });
});
