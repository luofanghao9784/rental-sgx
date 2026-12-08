import { describe, expect, it } from 'vitest';
import {
  EVALUATED_PERMISSION_MATRIX,
  MATRIX_ROLES,
  PERMISSION_MATRIX,
  RUNTIME_PERMISSION_MATRIX,
  TBD_FILE_PERMISSION_MATRIX,
  TBD_PERMISSION_MATRIX,
  TBD_SMART_METER_PERMISSION_MATRIX,
  evaluatePermission,
  getMatrixEntry,
  permissionsForRoles,
} from '../../src/auth/permission-matrix';

// RQ-009 §3.2 的 5 个 smart_meter:* 行：仅 read 的 LEASING/FINANCE 与 recharge 的 FINANCE 允许，
// 其余单元格待负责人签字前保持 PENDING/DENY，运行时经 RUNTIME_PERMISSION_MATRIX fail-closed 判定。
const SMART_METER_CODES = [
  'smart_meter:read',
  'smart_meter:config',
  'smart_meter:recharge',
  'smart_meter:power_control',
  'smart_meter:simulate_reading',
] as const;

describe('RQ-009 smart_meter 权限矩阵扩展行（TBD-METER 待拍板，fail-closed）', () => {
  it('5 行内容与 RQ-009 §3.2 一致：domainIssue=#209、均绑定项目范围、逐格决策精确', () => {
    const expected: Record<(typeof SMART_METER_CODES)[number], Record<string, string>> = {
      'smart_meter:read': { LEASING: 'ALLOW', FINANCE: 'ALLOW', BUSINESS_MANAGER: 'PENDING', REGIONAL_MANAGER: 'PENDING' },
      'smart_meter:config': { LEASING: 'PENDING', FINANCE: 'PENDING', BUSINESS_MANAGER: 'PENDING', REGIONAL_MANAGER: 'PENDING' },
      'smart_meter:recharge': { LEASING: 'PENDING', FINANCE: 'ALLOW', BUSINESS_MANAGER: 'DENY', REGIONAL_MANAGER: 'DENY' },
      'smart_meter:power_control': { LEASING: 'PENDING', FINANCE: 'DENY', BUSINESS_MANAGER: 'PENDING', REGIONAL_MANAGER: 'PENDING' },
      'smart_meter:simulate_reading': { LEASING: 'PENDING', FINANCE: 'DENY', BUSINESS_MANAGER: 'PENDING', REGIONAL_MANAGER: 'PENDING' },
    };
    for (const code of SMART_METER_CODES) {
      const entry = getMatrixEntry(code);
      expect(entry?.operationCode).toBe(code);
      expect(entry?.domainIssue).toBe('#209');
      expect(entry?.requiresProjectScope).toBe(true);
      expect(entry?.decisions).toEqual(expected[code]);
    }
  });

  it('角色判定逐格生效：read 双角色允许、recharge 仅财务允许，其余 PENDING/DENY，零角色 PENDING', () => {
    expect(evaluatePermission('smart_meter:read', ['LEASING'])).toBe('ALLOW');
    expect(evaluatePermission('smart_meter:read', ['FINANCE'])).toBe('ALLOW');
    expect(evaluatePermission('smart_meter:read', ['BUSINESS_MANAGER'])).toBe('PENDING');
    expect(evaluatePermission('smart_meter:read', ['REGIONAL_MANAGER'])).toBe('PENDING');
    expect(evaluatePermission('smart_meter:recharge', ['FINANCE'])).toBe('ALLOW');
    expect(evaluatePermission('smart_meter:recharge', ['LEASING'])).toBe('PENDING');
    expect(evaluatePermission('smart_meter:recharge', ['BUSINESS_MANAGER'])).toBe('DENY');
    expect(evaluatePermission('smart_meter:recharge', ['REGIONAL_MANAGER'])).toBe('DENY');
    for (const code of ['smart_meter:config', 'smart_meter:power_control', 'smart_meter:simulate_reading'] as const) {
      for (const role of MATRIX_ROLES) {
        expect(evaluatePermission(code, [role])).not.toBe('ALLOW');
      }
    }
    for (const code of SMART_METER_CODES) {
      expect(evaluatePermission(code, [])).toBe('PENDING');
    }
  });

  it('P-01 已签字矩阵保持 22 行不变，扩展行仅运行时参与判定且不进入 profile.permissions', () => {
    expect(PERMISSION_MATRIX).toHaveLength(22);
    for (const code of SMART_METER_CODES) {
      expect(PERMISSION_MATRIX.some((entry) => entry.operationCode === code)).toBe(false);
    }
    expect(TBD_SMART_METER_PERMISSION_MATRIX).toHaveLength(5);
    expect(EVALUATED_PERMISSION_MATRIX).toHaveLength(23);
    expect(TBD_FILE_PERMISSION_MATRIX).toHaveLength(5);
    expect(TBD_PERMISSION_MATRIX).toHaveLength(1);
    expect(RUNTIME_PERMISSION_MATRIX).toHaveLength(22 + 1 + 5 + 5);
    const runtimeCodes = RUNTIME_PERMISSION_MATRIX.map((entry) => entry.operationCode);
    expect(new Set(runtimeCodes).size).toBe(runtimeCodes.length);
    for (const code of SMART_METER_CODES) {
      expect(runtimeCodes.filter((item) => item === code)).toHaveLength(1);
    }
    // 已签字权限清单只含基础矩阵 ALLOW；smart_meter 扩展行即便 ALLOW 也不出现在 permissionsForRoles。
    expect(permissionsForRoles(['FINANCE']).includes('smart_meter:recharge')).toBe(false);
    expect(permissionsForRoles(['LEASING']).includes('smart_meter:read')).toBe(false);
  });
});
