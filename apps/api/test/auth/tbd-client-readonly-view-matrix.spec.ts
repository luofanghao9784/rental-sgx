import { describe, expect, it } from 'vitest';
import {
  PERMISSION_MATRIX,
  RUNTIME_PERMISSION_MATRIX,
  TBD_TENANT_PERMISSION_MATRIX,
  evaluatePermission,
} from '../../src/auth/permission-matrix';
import {
  TBD_CLIENT_READONLY_VIEW_MATRIX,
  evaluateClientReadonlyViewPermission,
} from '../../src/auth/tbd-client-readonly-view-matrix';

describe('CLIENT_READONLY 共享读扩展层（RQ-005 §3.2/§3.3）', () => {
  it('仅登记 tenant:read 且允许委托方只读、要求项目范围', () => {
    expect(TBD_CLIENT_READONLY_VIEW_MATRIX).toHaveLength(1);
    expect(TBD_CLIENT_READONLY_VIEW_MATRIX[0]).toEqual({
      operationCode: 'tenant:read',
      domainIssue: '#12/#22',
      decision: 'ALLOW',
      requiresProjectScope: true,
    });
  });

  it('未登记操作码一律 PENDING（fail-closed，共享通道写操作不放行）', () => {
    expect(evaluateClientReadonlyViewPermission('tenant:read')).toBe('ALLOW');
    for (const operationCode of [
      'tenant:write',
      'tenant:initial_review',
      'tenant:final_review',
      'file:download',
      'room:status_transition',
      'unknown:operation',
    ]) {
      expect(evaluateClientReadonlyViewPermission(operationCode)).toBe('PENDING');
    }
  });

  it('基础矩阵与既有待确认扩展层零污染', () => {
    expect(PERMISSION_MATRIX).toHaveLength(22);
    expect(TBD_TENANT_PERMISSION_MATRIX).toHaveLength(1);
    expect(RUNTIME_PERMISSION_MATRIX.some((entry) => entry.operationCode === 'tenant:read')).toBe(false);
    expect(evaluatePermission('tenant:read', ['LEASING'])).toBe('ALLOW');
    expect(evaluatePermission('tenant:read', ['FINANCE'])).toBe('PENDING');
    expect(evaluatePermission('tenant:read', ['BUSINESS_MANAGER'])).toBe('PENDING');
    expect(evaluatePermission('tenant:read', ['REGIONAL_MANAGER'])).toBe('PENDING');
  });
});
