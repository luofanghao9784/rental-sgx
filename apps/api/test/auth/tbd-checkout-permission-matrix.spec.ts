import { describe, expect, it } from 'vitest';
import {
  EVALUATED_PERMISSION_MATRIX,
  MATRIX_ROLES,
  PERMISSION_MATRIX,
  RUNTIME_PERMISSION_MATRIX,
  TBD_CHECKOUT_PERMISSION_MATRIX,
  evaluatePermission,
  getMatrixEntry,
  permissionsForRoles,
} from '../../src/auth/permission-matrix';

// RQ-011 §3.2 的 checkout:settle 行：TBD-RQ011-06 未拍板前以独立 TBD 扩展层登记，运行时经 getMatrixEntry 参与 fail-closed 判定，
// 已签字的 PERMISSION_MATRIX / EVALUATED / RUNTIME 常量长度与既有断言行保持零改动；checkout:inspect 已签字，直接复用基础矩阵。
describe('RQ-011 checkout:settle 待签字权限矩阵扩展层（TBD-RQ011-06 待拍板，fail-closed）', () => {
  it('基础矩阵与运行时矩阵长度不变，checkout:settle 仅登记在独立扩展层', () => {
    expect(PERMISSION_MATRIX).toHaveLength(22);
    expect(EVALUATED_PERMISSION_MATRIX).toHaveLength(23);
    expect(RUNTIME_PERMISSION_MATRIX).toHaveLength(28);
    expect(TBD_CHECKOUT_PERMISSION_MATRIX.map((entry) => entry.operationCode)).toEqual(['checkout:settle']);
    expect(RUNTIME_PERMISSION_MATRIX.some((entry) => entry.operationCode === 'checkout:settle')).toBe(false);
  });

  it('checkout:settle 行决策与 RQ-011 §3.2 一致：LEASING/FINANCE 允许、BM/RM 待确认、绑定项目范围', () => {
    const entry = getMatrixEntry('checkout:settle');
    expect(entry?.domainIssue).toBe('#18');
    expect(entry?.requiresProjectScope).toBe(true);
    expect(entry?.decisions).toEqual({ LEASING: 'ALLOW', FINANCE: 'ALLOW', BUSINESS_MANAGER: 'PENDING', REGIONAL_MANAGER: 'PENDING' });
  });

  it('checkout:inspect 复用已签字行：仅 LEASING 允许，FINANCE/BM/RM 拒绝', () => {
    const entry = getMatrixEntry('checkout:inspect');
    expect(entry?.decisions).toEqual({ LEASING: 'ALLOW', FINANCE: 'DENY', BUSINESS_MANAGER: 'DENY', REGIONAL_MANAGER: 'DENY' });
    expect(PERMISSION_MATRIX.some((row) => row.operationCode === 'checkout:inspect')).toBe(true);
  });

  it('运行时判定逐格生效：LEASING/FINANCE ALLOW、BM/RM 与多角色/空角色 PENDING（fail-closed）', () => {
    expect(evaluatePermission('checkout:settle', ['LEASING'])).toBe('ALLOW');
    expect(evaluatePermission('checkout:settle', ['FINANCE'])).toBe('ALLOW');
    for (const role of ['BUSINESS_MANAGER', 'REGIONAL_MANAGER'] as const) {
      expect(evaluatePermission('checkout:settle', [role])).toBe('PENDING');
    }
    expect(evaluatePermission('checkout:settle', ['LEASING', 'FINANCE'])).toBe('PENDING');
    expect(evaluatePermission('checkout:settle', [])).toBe('PENDING');
  });

  it('已签字 profile.permissions 维持 base-only：checkout:settle 不进入任何角色的权限清单', () => {
    for (const role of MATRIX_ROLES) {
      expect(permissionsForRoles([role]).includes('checkout:settle')).toBe(false);
    }
  });
});
