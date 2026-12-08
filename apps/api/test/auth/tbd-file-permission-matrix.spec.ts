import { describe, expect, it } from 'vitest';
import {
  EVALUATED_PERMISSION_MATRIX,
  MATRIX_ROLES,
  PERMISSION_MATRIX,
  RUNTIME_PERMISSION_MATRIX,
  TBD_FILE_PERMISSION_MATRIX,
  TBD_PERMISSION_MATRIX,
  evaluatePermission,
  getMatrixEntry,
  permissionsForRoles,
} from '../../src/auth/permission-matrix';

// P-02 §3.3 的 file:* 5 行：TBD-FILE-08 未拍板前以独立 TBD 扩展层登记，运行时经 RUNTIME_PERMISSION_MATRIX 参与 fail-closed 判定，
// 已签字的 PERMISSION_MATRIX 与 profile.permissions 零改动。
const FILE_OPERATION_CODES = ['file:upload', 'file:download', 'file:original_grant', 'file:delete', 'file:legal_hold'] as const;

describe('P-02 file:* 待签字权限矩阵扩展层（TBD-FILE-08 待拍板，fail-closed）', () => {
  it('基础矩阵保持 22 行且不含 file:*；file 扩展层 5 行与 project:create 扩展层并存', () => {
    expect(PERMISSION_MATRIX).toHaveLength(22);
    expect(PERMISSION_MATRIX.some((entry) => entry.operationCode.startsWith('file:'))).toBe(false);
    expect(TBD_PERMISSION_MATRIX.map((entry) => entry.operationCode)).toEqual(['project:create']);
    expect(TBD_FILE_PERMISSION_MATRIX.map((entry) => entry.operationCode)).toEqual([...FILE_OPERATION_CODES]);
    expect(EVALUATED_PERMISSION_MATRIX).toHaveLength(23);
    expect(RUNTIME_PERMISSION_MATRIX).toHaveLength(28);
    const codes = RUNTIME_PERMISSION_MATRIX.map((entry) => entry.operationCode);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('file 扩展行逐格决策与 P-02 §3.3 一致，且均绑定项目范围', () => {
    const expected = [
      ['file:upload', '#50', { LEASING: 'ALLOW', FINANCE: 'PENDING', BUSINESS_MANAGER: 'PENDING', REGIONAL_MANAGER: 'PENDING' }],
      ['file:download', '#50', { LEASING: 'ALLOW', FINANCE: 'PENDING', BUSINESS_MANAGER: 'PENDING', REGIONAL_MANAGER: 'PENDING' }],
      ['file:original_grant', '#19', { LEASING: 'PENDING', FINANCE: 'PENDING', BUSINESS_MANAGER: 'PENDING', REGIONAL_MANAGER: 'PENDING' }],
      ['file:delete', '#50', { LEASING: 'PENDING', FINANCE: 'PENDING', BUSINESS_MANAGER: 'PENDING', REGIONAL_MANAGER: 'PENDING' }],
      ['file:legal_hold', '#50', { LEASING: 'PENDING', FINANCE: 'PENDING', BUSINESS_MANAGER: 'PENDING', REGIONAL_MANAGER: 'PENDING' }],
    ] as const;
    for (const [operationCode, domainIssue, decisions] of expected) {
      const entry = getMatrixEntry(operationCode);
      expect(entry?.domainIssue).toBe(domainIssue);
      expect(entry?.decisions).toEqual(decisions);
      expect(entry?.requiresProjectScope).toBe(true);
    }
  });

  it('角色判定经运行时矩阵逐格生效：ALLOW/PENDING/多角色/未知码全部 fail-closed', () => {
    expect(evaluatePermission('file:upload', ['LEASING'])).toBe('ALLOW');
    expect(evaluatePermission('file:download', ['LEASING'])).toBe('ALLOW');
    for (const role of ['FINANCE', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER'] as const) {
      expect(evaluatePermission('file:upload', [role])).toBe('PENDING');
      expect(evaluatePermission('file:download', [role])).toBe('PENDING');
    }
    for (const operationCode of ['file:original_grant', 'file:delete', 'file:legal_hold']) {
      for (const role of MATRIX_ROLES) {
        expect(evaluatePermission(operationCode, [role])).toBe('PENDING');
      }
    }
    expect(evaluatePermission('file:upload', ['LEASING', 'FINANCE'])).toBe('PENDING');
    expect(evaluatePermission('file:unknown', ['LEASING'])).toBe('PENDING');
    expect(evaluatePermission('project:create', ['FINANCE'])).toBe('DENY');
  });

  it('已签字权限清单维持 base-only：LEASING 9 项且不含 file:* 与 project:create', () => {
    const permissions = permissionsForRoles(['LEASING']);
    expect(permissions).toHaveLength(9);
    expect(permissions.some((code) => code.startsWith('file:'))).toBe(false);
    for (const role of MATRIX_ROLES) {
      expect(permissionsForRoles([role]).some((code) => code.startsWith('file:'))).toBe(false);
      expect(permissionsForRoles([role]).includes('project:create')).toBe(false);
    }
  });
});
