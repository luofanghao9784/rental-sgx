import { describe, expect, it } from 'vitest';
import {
  EVALUATED_PERMISSION_MATRIX,
  MATRIX_ROLES,
  PERMISSION_MATRIX,
  RUNTIME_PERMISSION_MATRIX,
  TBD_BILLING_PERMISSION_MATRIX,
  evaluatePermission,
  getMatrixEntry,
  permissionsForRoles,
} from '../../src/auth/permission-matrix';

// RQ-008 §3.2 billing:read：BM/RM 未拍板保持 PENDING；billing:read 只进 LOOKUP 扩展层，不扩既有常量长度。
describe('RQ-008 billing:read 待签字权限矩阵扩展层', () => {
  it('基础矩阵 22 行、EVALUATED 23、RUNTIME 28 长度不变；billing 扩展层仅含 billing:read', () => {
    expect(PERMISSION_MATRIX).toHaveLength(22);
    expect(EVALUATED_PERMISSION_MATRIX).toHaveLength(23);
    expect(RUNTIME_PERMISSION_MATRIX).toHaveLength(28);
    expect(TBD_BILLING_PERMISSION_MATRIX.map((entry) => entry.operationCode)).toEqual(['billing:read']);
  });

  it('billing:read 决策：LEASING/FINANCE 允许、BM/RM 待确认、绑定项目范围，多角色 fail-closed', () => {
    const entry = getMatrixEntry('billing:read');
    expect(entry?.domainIssue).toBe('#15');
    expect(entry?.requiresProjectScope).toBe(true);
    expect(entry?.decisions).toEqual({ LEASING: 'ALLOW', FINANCE: 'ALLOW', BUSINESS_MANAGER: 'PENDING', REGIONAL_MANAGER: 'PENDING' });
    for (const role of MATRIX_ROLES) {
      expect(evaluatePermission('billing:read', [role])).toBe(entry?.decisions[role]);
    }
    expect(evaluatePermission('billing:read', ['LEASING', 'FINANCE'])).toBe('PENDING');
    expect(evaluatePermission('billing:read', ['BUSINESS_MANAGER'])).toBe('PENDING');
  });

  it('已签字 billing 行不受影响，且 billing:read 不进入已签字 profile.permissions', () => {
    expect(getMatrixEntry('billing:generate')?.decisions).toEqual({ LEASING: 'ALLOW', FINANCE: 'DENY', BUSINESS_MANAGER: 'PENDING', REGIONAL_MANAGER: 'PENDING' });
    expect(getMatrixEntry('billing:collect')?.decisions).toEqual({ LEASING: 'DENY', FINANCE: 'ALLOW', BUSINESS_MANAGER: 'PENDING', REGIONAL_MANAGER: 'PENDING' });
    expect(getMatrixEntry('billing:waive')?.decisions).toEqual({ LEASING: 'PENDING', FINANCE: 'PENDING', BUSINESS_MANAGER: 'DENY', REGIONAL_MANAGER: 'DENY' });
    expect(permissionsForRoles(['FINANCE'])).not.toContain('billing:read');
    expect(permissionsForRoles(['LEASING'])).not.toContain('billing:read');
  });
});
