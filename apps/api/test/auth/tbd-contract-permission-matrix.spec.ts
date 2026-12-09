import { describe, expect, it } from 'vitest';
import {
  EVALUATED_PERMISSION_MATRIX,
  PERMISSION_MATRIX,
  RUNTIME_PERMISSION_MATRIX,
  TBD_CONTRACT_PERMISSION_MATRIX,
  evaluatePermission,
  getMatrixEntry,
  permissionsForRoles,
} from '../../src/auth/permission-matrix';

// RQ-006 §3.2 的 contract:* 4 行：未签字前以独立 TBD 扩展层登记，运行时经 getMatrixEntry 参与 fail-closed 判定，
// 已签字的 PERMISSION_MATRIX / EVALUATED / RUNTIME 常量长度与既有断言行保持零改动。
const CONTRACT_TBD_CODES = ['contract:read', 'contract:housing_filing', 'contract:housing_filing_export', 'contract:police_filing'];
const HOUSING_FILING_CODES = ['contract:housing_filing', 'contract:housing_filing_export', 'contract:police_filing'];

describe('RQ-006 contract:* 待签字权限矩阵扩展层（TBD-RQ006，fail-closed）', () => {
  it('基础矩阵与运行时矩阵长度不变，contract:* 仅登记在独立扩展层且不进入已签字权限清单', () => {
    expect(PERMISSION_MATRIX).toHaveLength(22);
    expect(EVALUATED_PERMISSION_MATRIX).toHaveLength(23);
    expect(RUNTIME_PERMISSION_MATRIX).toHaveLength(28);
    expect(TBD_CONTRACT_PERMISSION_MATRIX.map((entry) => entry.operationCode)).toEqual(CONTRACT_TBD_CODES);
    for (const operationCode of CONTRACT_TBD_CODES) {
      expect(RUNTIME_PERMISSION_MATRIX.some((entry) => entry.operationCode === operationCode)).toBe(false);
      expect(permissionsForRoles(['LEASING'])).not.toContain(operationCode);
    }
  });

  it('contract:read 行决策与 RQ-006 §3.2 一致：LEASING/FINANCE 允许、其余角色待确认、绑定项目范围', () => {
    const entry = getMatrixEntry('contract:read');
    expect(entry?.domainIssue).toBe('#13');
    expect(entry?.requiresProjectScope).toBe(true);
    expect(entry?.decisions).toEqual({ LEASING: 'ALLOW', FINANCE: 'ALLOW', BUSINESS_MANAGER: 'PENDING', REGIONAL_MANAGER: 'PENDING' });
  });

  it('contract:housing_filing / export / police_filing 行决策：仅 LEASING 允许，FINANCE 拒绝，其余待确认', () => {
    for (const operationCode of HOUSING_FILING_CODES) {
      const entry = getMatrixEntry(operationCode);
      expect(entry?.requiresProjectScope).toBe(true);
      expect(entry?.decisions).toEqual({ LEASING: 'ALLOW', FINANCE: 'DENY', BUSINESS_MANAGER: 'PENDING', REGIONAL_MANAGER: 'PENDING' });
    }
  });

  it('运行时判定逐格生效：contract:read LEASING/FINANCE ALLOW、其余 TBD 仅 LEASING ALLOW（多角色/空角色 fail-closed）', () => {
    expect(evaluatePermission('contract:read', ['LEASING'])).toBe('ALLOW');
    expect(evaluatePermission('contract:read', ['FINANCE'])).toBe('ALLOW');
    for (const role of ['BUSINESS_MANAGER', 'REGIONAL_MANAGER'] as const) {
      expect(evaluatePermission('contract:read', [role])).toBe('PENDING');
    }
    for (const operationCode of HOUSING_FILING_CODES) {
      expect(evaluatePermission(operationCode, ['LEASING'])).toBe('ALLOW');
      expect(evaluatePermission(operationCode, ['FINANCE'])).toBe('DENY');
      expect(evaluatePermission(operationCode, ['BUSINESS_MANAGER'])).toBe('PENDING');
      expect(evaluatePermission(operationCode, ['LEASING', 'FINANCE'])).toBe('PENDING');
      expect(evaluatePermission(operationCode, [])).toBe('PENDING');
    }
  });
});
