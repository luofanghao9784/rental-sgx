import { describe, expect, it } from 'vitest';
import {
  EVALUATED_PERMISSION_MATRIX,
  MATRIX_ROLES,
  PERMISSION_MATRIX,
  RUNTIME_PERMISSION_MATRIX,
  TBD_BILLING_FINANCE_PERMISSION_MATRIX,
  evaluatePermission,
  getMatrixEntry,
  permissionsForRoles,
} from '../../src/auth/permission-matrix';

// RQ-008 §3.2 的 #74/#75/#76 财务写操作（TBD-RQ008-05/06/07 未拍板）：以独立 TBD 扩展层登记，运行时经 LOOKUP 参与 fail-closed 判定；
// 已签字的 PERMISSION_MATRIX / EVALUATED / RUNTIME 常量长度与既有断言保持零改动。
describe('RQ-008 财务写操作待签字权限矩阵扩展层（#74/#75/#76，fail-closed）', () => {
  const codes = ['billing:invoice_mark', 'landlord_payable:manage', 'enterprise_bill:manage'] as const;

  it('基础/运行时矩阵长度不变，财务写操作仅登记在独立扩展层', () => {
    expect(PERMISSION_MATRIX).toHaveLength(22);
    expect(EVALUATED_PERMISSION_MATRIX).toHaveLength(23);
    expect(RUNTIME_PERMISSION_MATRIX).toHaveLength(28);
    expect(TBD_BILLING_FINANCE_PERMISSION_MATRIX.map((entry) => entry.operationCode)).toEqual([...codes]);
    for (const code of codes) {
      expect(PERMISSION_MATRIX.some((entry) => entry.operationCode === code)).toBe(false);
      expect(RUNTIME_PERMISSION_MATRIX.some((entry) => entry.operationCode === code)).toBe(false);
      expect(getMatrixEntry(code)?.operationCode).toBe(code);
    }
  });

  it('决策与 RQ-008 §3.2 一致：LEASING 拒绝写、FINANCE 允许、BM/RM 待确认、绑定项目范围', () => {
    const issues = { 'billing:invoice_mark': '#74', 'landlord_payable:manage': '#75', 'enterprise_bill:manage': '#76' } as const;
    for (const code of codes) {
      const entry = getMatrixEntry(code);
      expect(entry?.domainIssue).toBe(issues[code]);
      expect(entry?.requiresProjectScope).toBe(true);
      expect(entry?.decisions).toEqual({ LEASING: 'DENY', FINANCE: 'ALLOW', BUSINESS_MANAGER: 'PENDING', REGIONAL_MANAGER: 'PENDING' });
    }
  });

  it('运行时判定逐格生效：FINANCE ALLOW、LEASING DENY、BM/RM 与多角色/空角色 PENDING（fail-closed）', () => {
    for (const code of codes) {
      expect(evaluatePermission(code, ['FINANCE'])).toBe('ALLOW');
      expect(evaluatePermission(code, ['LEASING'])).toBe('DENY');
      expect(evaluatePermission(code, ['BUSINESS_MANAGER'])).toBe('PENDING');
      expect(evaluatePermission(code, ['REGIONAL_MANAGER'])).toBe('PENDING');
      expect(evaluatePermission(code, ['FINANCE', 'LEASING'])).toBe('PENDING');
      expect(evaluatePermission(code, [])).toBe('PENDING');
    }
    expect(evaluatePermission('billing:unknown_operation', ['FINANCE'])).toBe('PENDING');
  });

  it('已签字 profile.permissions 维持 base-only：四个内部角色均不含财务写操作码', () => {
    for (const role of MATRIX_ROLES) {
      for (const code of codes) {
        expect(permissionsForRoles([role]).includes(code)).toBe(false);
      }
    }
  });
});
