import { describe, expect, it } from 'vitest';
import {
  EVALUATED_PERMISSION_MATRIX,
  MATRIX_ROLES,
  PERMISSION_MATRIX,
  RUNTIME_PERMISSION_MATRIX,
  TBD_CHECKOUT_READ_PERMISSION_MATRIX,
  evaluatePermission,
  getMatrixEntry,
  permissionsForRoles,
} from '../../src/auth/permission-matrix';

// RQ-011 §3.2 的 checkout:read 行：TBD-RQ011-06 未拍板前与 checkout:settle 同样以独立 TBD 扩展层登记，
// 已签字的 PERMISSION_MATRIX / EVALUATED / RUNTIME 常量长度与既有断言行保持零改动。
describe('RQ-011 checkout:read 待签字权限矩阵扩展层（TBD-RQ011-06 待拍板，fail-closed）', () => {
  it('基础矩阵与运行时矩阵长度不变，checkout:read 仅登记在独立扩展层', () => {
    expect(PERMISSION_MATRIX).toHaveLength(22);
    expect(EVALUATED_PERMISSION_MATRIX).toHaveLength(23);
    expect(RUNTIME_PERMISSION_MATRIX).toHaveLength(28);
    expect(TBD_CHECKOUT_READ_PERMISSION_MATRIX.map((entry) => entry.operationCode)).toEqual(['checkout:read']);
    expect(RUNTIME_PERMISSION_MATRIX.some((entry) => entry.operationCode === 'checkout:read')).toBe(false);
  });

  it('checkout:read 行决策与 RQ-011 §3.2 一致：四内部角色均允许、绑定项目范围', () => {
    const entry = getMatrixEntry('checkout:read');
    expect(entry?.domainIssue).toBe('#18');
    expect(entry?.requiresProjectScope).toBe(true);
    expect(entry?.decisions).toEqual({ LEASING: 'ALLOW', FINANCE: 'ALLOW', BUSINESS_MANAGER: 'ALLOW', REGIONAL_MANAGER: 'ALLOW' });
  });

  it('运行时判定逐格生效：四角色 ALLOW，空角色与多角色合并 fail-closed', () => {
    for (const role of MATRIX_ROLES) {
      expect(evaluatePermission('checkout:read', [role])).toBe('ALLOW');
    }
    expect(evaluatePermission('checkout:read', [])).toBe('PENDING');
    expect(evaluatePermission('checkout:read', ['LEASING', 'FINANCE'])).toBe('PENDING');
  });

  it('已签字 profile.permissions 维持 base-only：checkout:read 不进入任何角色权限清单', () => {
    for (const role of MATRIX_ROLES) {
      expect(permissionsForRoles([role]).includes('checkout:read')).toBe(false);
    }
  });
});