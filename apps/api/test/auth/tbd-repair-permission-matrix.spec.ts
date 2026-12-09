import { describe, expect, it } from 'vitest';
import {
  EVALUATED_PERMISSION_MATRIX,
  MATRIX_ROLES,
  PERMISSION_MATRIX,
  RUNTIME_PERMISSION_MATRIX,
  TBD_REPAIR_PERMISSION_MATRIX,
  evaluatePermission,
  getMatrixEntry,
  permissionsForRoles,
} from '../../src/auth/permission-matrix';

// RQ-010 §3.2：repair:read / repair:create_internal / repair:judge_responsibility 属 TBD-RQ010-03 未拍板单元格。
// D1 决策：3 行先以 PENDING 登记在独立扩展层，不写入已签字 PERMISSION_MATRIX 与 RUNTIME 常量长度（28 被既有测试锁定）。
const REPAIR_OPERATION_CODES = ['repair:read', 'repair:create_internal', 'repair:judge_responsibility'] as const;

describe('RQ-010 repair:* 待签字权限矩阵扩展层（TBD-RQ010-03，fail-closed）', () => {
  it('基础矩阵 22 行 / EVALUATED 23 行 / RUNTIME 28 行长度与既有断言一致，repair 扩展层 3 行独立登记', () => {
    expect(PERMISSION_MATRIX).toHaveLength(22);
    expect(EVALUATED_PERMISSION_MATRIX).toHaveLength(23);
    expect(RUNTIME_PERMISSION_MATRIX).toHaveLength(28);
    expect(TBD_REPAIR_PERMISSION_MATRIX.map((entry) => entry.operationCode)).toEqual([...REPAIR_OPERATION_CODES]);
    expect(TBD_REPAIR_PERMISSION_MATRIX.every((entry) => entry.requiresProjectScope)).toBe(true);
  });

  it('repair 扩展行四角色决策均为 PENDING（D1），已签字的 repair:handle 保持基础矩阵取值', () => {
    for (const operationCode of REPAIR_OPERATION_CODES) {
      const entry = getMatrixEntry(operationCode);
      expect(entry).toBeDefined();
      expect(entry?.domainIssue).toBe('#17');
      expect(entry?.requiresProjectScope).toBe(true);
      for (const role of MATRIX_ROLES) expect(entry?.decisions[role]).toBe('PENDING');
      for (const role of MATRIX_ROLES) expect(evaluatePermission(operationCode, [role])).toBe('PENDING');
    }
    const signed = getMatrixEntry('repair:handle');
    expect(signed?.decisions).toEqual({ LEASING: 'ALLOW', FINANCE: 'DENY', BUSINESS_MANAGER: 'PENDING', REGIONAL_MANAGER: 'PENDING' });
    expect(evaluatePermission('repair:handle', ['LEASING'])).toBe('ALLOW');
    expect(evaluatePermission('repair:handle', ['FINANCE'])).toBe('DENY');
  });

  it('多角色与未知操作码保持 fail-closed，已签字 profile.permissions 不含 repair 扩展行', () => {
    expect(evaluatePermission('repair:read', ['LEASING', 'FINANCE'])).toBe('PENDING');
    expect(evaluatePermission('repair:unknown', ['LEASING'])).toBe('PENDING');
    for (const role of MATRIX_ROLES) {
      const permissions = permissionsForRoles([role]);
      expect(permissions.some((code) => REPAIR_OPERATION_CODES.includes(code as (typeof REPAIR_OPERATION_CODES)[number]))).toBe(false);
    }
    expect(permissionsForRoles(['LEASING'])).toHaveLength(9);
  });
});
