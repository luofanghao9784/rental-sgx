import { describe, expect, it } from 'vitest';
import {
  EVALUATED_PERMISSION_MATRIX,
  MATRIX_ROLES,
  PERMISSION_MATRIX,
  TBD_PERMISSION_MATRIX,
  evaluatePermission,
  getMatrixEntry,
  permissionsForRoles,
} from '../../src/auth/permission-matrix';

// RQ-002 §3.2 的 project:create 行：LEASING/BM/RM 待确认、FINANCE 拒绝、不绑定项目范围。
// TBD-RQ002-09 未拍板前以 TBD 扩展行登记，运行时由 EVALUATED_PERMISSION_MATRIX 参与 fail-closed 判定。
describe('RQ-002 project:create 权限矩阵行（TBD-RQ002-09 待拍板，fail-closed）', () => {
  it('行内容与 RQ-002 §3.2 一致：三角色待确认、财务拒绝、requiresProjectScope=false', () => {
    const entry = getMatrixEntry('project:create');
    expect(entry?.operationCode).toBe('project:create');
    expect(entry?.domainIssue).toBe('#56');
    expect(entry?.requiresProjectScope).toBe(false);
    expect(entry?.decisions).toEqual({
      LEASING: 'PENDING',
      FINANCE: 'DENY',
      BUSINESS_MANAGER: 'PENDING',
      REGIONAL_MANAGER: 'PENDING',
    });
  });

  it('角色判定逐格生效：待确认角色 PENDING、财务 DENY、零角色 PENDING（fail-closed）', () => {
    expect(evaluatePermission('project:create', ['LEASING'])).toBe('PENDING');
    expect(evaluatePermission('project:create', ['FINANCE'])).toBe('DENY');
    expect(evaluatePermission('project:create', ['BUSINESS_MANAGER'])).toBe('PENDING');
    expect(evaluatePermission('project:create', ['REGIONAL_MANAGER'])).toBe('PENDING');
    expect(evaluatePermission('project:create', [])).toBe('PENDING');
    for (const role of MATRIX_ROLES) {
      expect(permissionsForRoles([role]).includes('project:create')).toBe(false);
    }
  });

  it('P-01 已签字矩阵保持 22 行不变，TBD 扩展行仅运行时参与判定', () => {
    expect(PERMISSION_MATRIX).toHaveLength(22);
    expect(PERMISSION_MATRIX.some((entry) => entry.operationCode === 'project:create')).toBe(false);
    expect(TBD_PERMISSION_MATRIX).toHaveLength(1);
    expect(TBD_PERMISSION_MATRIX[0].operationCode).toBe('project:create');
    expect(EVALUATED_PERMISSION_MATRIX).toHaveLength(23);
    const codes = EVALUATED_PERMISSION_MATRIX.map((entry) => entry.operationCode);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.filter((code) => code === 'project:create')).toHaveLength(1);
  });
});
