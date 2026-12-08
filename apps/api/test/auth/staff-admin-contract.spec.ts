import { describe, expect, it } from 'vitest';
import {
  CreateStaffBodySchema,
  ListStaffQuerySchema,
  ResetStaffPasswordBodySchema,
  ResetStaffPasswordResponseDataSchema,
  StaffListResponseDataSchema,
  StaffSummaryResponseDataSchema,
} from '../../src/auth/staff-admin.schemas';

const STAFF_ID = '11111111-1111-4111-8111-111111111111';
const PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const VALID_BODY = {
  username: 'staff_01',
  name: '测试-勿用-员工',
  phone: '13800138000',
  initialPassword: 'Sgx-Staff-Pass!2026',
  roleCodes: ['LEASING'],
};

describe('员工管理接口契约（P-01 §6.2 / AC-7）', () => {
  it('建档入参：用户名格式、手机号、角色枚举与项目范围模式校验', () => {
    expect(CreateStaffBodySchema.parse(VALID_BODY)).toMatchObject({ username: 'staff_01', roleCodes: ['LEASING'] });
    expect(() => CreateStaffBodySchema.parse({ ...VALID_BODY, username: 'Sgx_Staff' })).toThrowError();
    expect(() => CreateStaffBodySchema.parse({ ...VALID_BODY, username: 'staff-01' })).toThrowError();
    expect(() => CreateStaffBodySchema.parse({ ...VALID_BODY, phone: '12345' })).toThrowError();
    expect(() => CreateStaffBodySchema.parse({ ...VALID_BODY, roleCodes: [] })).toThrowError();
    expect(() => CreateStaffBodySchema.parse({ ...VALID_BODY, roleCodes: ['ADMIN'] })).toThrowError();
    expect(() => CreateStaffBodySchema.parse({ ...VALID_BODY, dataScopeMode: 'ALL_PROJECTS', projectIds: [PROJECT_ID] })).toThrowError();
    expect(CreateStaffBodySchema.parse({ ...VALID_BODY, dataScopeMode: 'ALL_PROJECTS' }).projectIds).toBeUndefined();
    expect(CreateStaffBodySchema.parse({ ...VALID_BODY, dataScopeMode: 'ASSIGNED_PROJECTS', projectIds: [PROJECT_ID] }).projectIds).toEqual([PROJECT_ID]);
  });

  it('列表 query 分页默认值与边界', () => {
    expect(ListStaffQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
    expect(ListStaffQuerySchema.parse({ page: '2', pageSize: '100', status: 'DISABLED' })).toEqual({ page: 2, pageSize: 100, status: 'DISABLED' });
    expect(() => ListStaffQuerySchema.parse({ page: '0' })).toThrowError();
    expect(() => ListStaffQuerySchema.parse({ pageSize: '101' })).toThrowError();
    expect(() => ListStaffQuerySchema.parse({ page: '1.5' })).toThrowError();
  });

  it('重置密码入参要求 expectedVersion 且响应仅为版本与会话数', () => {
    expect(() => ResetStaffPasswordBodySchema.parse({ newPassword: 'Sgx-Pass!2026x' })).toThrowError();
    expect(ResetStaffPasswordBodySchema.parse({ newPassword: 'Sgx-Pass!2026x', expectedVersion: 0 }).expectedVersion).toBe(0);
    expect(ResetStaffPasswordResponseDataSchema.parse({ staffId: STAFF_ID, version: 3, revokedSessionCount: 2 }).revokedSessionCount).toBe(2);
  });

  it('响应 data 契约：脱敏员工摘要不含 passwordHash / 密文 / 盲索引字段', () => {
    const summary = {
      staffId: STAFF_ID,
      username: 'staff_01',
      displayName: '测*******',
      phone: '138****8000',
      accountStatus: 'ACTIVE' as const,
      roles: ['REGIONAL_MANAGER' as const],
      projectScope: { mode: 'ALL_PROJECTS' as const, projectIds: [] },
      version: 0,
    };
    expect(StaffSummaryResponseDataSchema.parse(summary).displayName).toBe('测*******');
    expect(StaffListResponseDataSchema.parse([summary, summary])).toHaveLength(2);
    const parsed = StaffSummaryResponseDataSchema.parse({ ...summary, passwordHash: 'scrypt$salt$secret', nameCipher: 'gcm:secret', phoneBlindIndex: 'secret' });
    expect(Object.keys(parsed).includes('passwordHash')).toBe(false);
    expect(Object.keys(parsed).includes('nameCipher')).toBe(false);
    expect(Object.keys(parsed).includes('phoneBlindIndex')).toBe(false);
    expect(() => StaffSummaryResponseDataSchema.parse({ ...summary, accountStatus: 'DELETED' })).toThrowError();
  });
});