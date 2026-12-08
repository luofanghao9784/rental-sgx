import { describe, expect, it } from 'vitest';
import { RUNTIME_PERMISSION_MATRIX, evaluatePermission, getMatrixEntry, permissionsForRoles } from '../../src/auth/permission-matrix';

// RQ-002 §3.2 / §6.2：room:lock_manage（#58 门锁）当前没有已签字单元格，TBD-RQ002-09 未拍板前不登记任何扩展行。
// Guard 对未登记操作码一律按 PENDING 处理（fail-closed → 403 AUTH_FORBIDDEN），等价于登记一行全 PENDING。
describe('RQ-002 room:lock_manage 待确认权限（未登记，fail-closed）', () => {
  it('未登记任何矩阵行，运行时矩阵仍为 22 基础行 + 1 TBD + 5 file 扩展行', () => {
    expect(getMatrixEntry('room:lock_manage')).toBeUndefined();
    expect(RUNTIME_PERMISSION_MATRIX.filter((entry) => entry.operationCode === 'room:lock_manage')).toHaveLength(0);
    expect(RUNTIME_PERMISSION_MATRIX).toHaveLength(28);
  });

  it('四类内部角色与空角色均判定 PENDING，permissionsForRoles 不授予该操作码', () => {
    for (const role of ['LEASING', 'FINANCE', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER'] as const) {
      expect(evaluatePermission('room:lock_manage', [role])).toBe('PENDING');
      expect(permissionsForRoles([role]).includes('room:lock_manage')).toBe(false);
    }
    expect(evaluatePermission('room:lock_manage', [])).toBe('PENDING');
  });
});
