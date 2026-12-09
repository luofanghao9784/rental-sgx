import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { DomainHttpException } from '../../src/common/http-envelope';
import {
  assertRoomSignable,
  assertTenantApproved,
  computeContractPeriod,
  formatContractNo,
  toContractDetailPayload,
  toSigningTerms,
  type ContractDetailRow,
} from '../../src/contracts/contract-signing';

function captureDomainError(run: () => unknown): DomainHttpException {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainHttpException) return error;
    throw error;
  }
  throw new Error('预期抛出 DomainHttpException，但实际未抛出');
}

const SNAPSHOT = {
  leaseTermMonths: 12,
  paymentMethod: 'QUARTERLY' as const,
  cycleMonths: 3,
  payAheadDays: 15,
  depositAmount: '1000.00',
  overdueDailyRate: '0.0200',
  terminationOverdueDays: 10,
  depositRefundDays: 7,
  roundPartialMonthUp: true,
  earnestAmount: '500.00',
  parameterConfigVersion: 1,
};

describe('RQ-006 签约装配纯逻辑（合同编号/起止日/准入/快照）', () => {
  it('合同编号按 C-{项目编码}-{签约日}-{4 位序号} 生成，并拒绝非法编码/日期/序号', () => {
    expect(formatContractNo('P179', '2026-12-08', 1)).toBe('C-P179-20261208-0001');
    expect(formatContractNo(' P179 ', '2026-12-08', 42)).toBe('C-P179-20261208-0042');
    expect(formatContractNo('P179', '2026-12-08', 9999)).toBe('C-P179-20261208-9999');
    expect(() => formatContractNo('  ', '2026-12-08', 1)).toThrow(/projectCode/);
    expect(() => formatContractNo('P179', '2026-02-30', 1)).toThrow(/signDate/);
    expect(() => formatContractNo('P179', '2026-12-08', 0)).toThrow(/序号/);
    expect(() => formatContractNo('P179', '2026-12-08', 10000)).toThrow(/序号/);
    expect(() => formatContractNo('P179', '2026-12-08', 1.5)).toThrow(/序号/);
  });

  it('起止日 startDate=signDate、endDate=加租期月数且不 -1 天，月末按最后一天夹取', () => {
    expect(computeContractPeriod('2026-12-08', 12)).toEqual({ startDate: '2026-12-08', endDate: '2027-12-08' });
    expect(computeContractPeriod('2026-12-08', 3)).toEqual({ startDate: '2026-12-08', endDate: '2027-03-08' });
    expect(computeContractPeriod('2026-01-31', 1)).toEqual({ startDate: '2026-01-31', endDate: '2026-02-28' });
    expect(computeContractPeriod('2028-02-29', 12)).toEqual({ startDate: '2028-02-29', endDate: '2029-02-28' });
    expect(() => computeContractPeriod('2026-02-30', 12)).toThrow(/signDate/);
    expect(() => computeContractPeriod('2026-12-08', 0)).toThrow(/leaseTermMonths/);
    expect(() => computeContractPeriod('2026-12-08', -3)).toThrow(/leaseTermMonths/);
    expect(() => computeContractPeriod('2026-12-08', 1.5)).toThrow(/leaseTermMonths/);
  });

  it('签约准入：未配置完成 409 ROOM_NOT_READY，非 AVAILABLE 409 CONFLICT，租客未 APPROVED 409 TENANT_NOT_APPROVED', () => {
    expect(() => assertRoomSignable({ readiness: true, status: 'AVAILABLE' })).not.toThrow();
    expect(() => assertRoomSignable({ readiness: false, status: 'AVAILABLE' })).toThrow(/房间配置未完成/);
    const notReady = captureDomainError(() => assertRoomSignable({ readiness: false, status: 'AVAILABLE' }));
    expect(notReady.getStatus()).toBe(409);
    expect(notReady.errorCode).toBe('ROOM_NOT_READY');
    for (const status of ['UNCLEARED', 'OCCUPIED', 'CHECKING_OUT']) {
      const error = captureDomainError(() => assertRoomSignable({ readiness: true, status }));
      expect(error.getStatus()).toBe(409);
      expect(error.errorCode).toBe('CONFLICT');
      expect(error.message).toContain('房间当前状态不可签约');
    }
    expect(() => assertTenantApproved('APPROVED')).not.toThrow();
    for (const stage of ['PENDING_INITIAL', 'PENDING_FINAL', 'REJECTED']) {
      const error = captureDomainError(() => assertTenantApproved(stage));
      expect(error.getStatus()).toBe(409);
      expect(error.errorCode).toBe('TENANT_NOT_APPROVED');
    }
  });

  it('签约条款快照合并参数配置与房间定价；房间未定价 409 ROOM_NOT_READY；配置版本必须 1-based', () => {
    const terms = toSigningTerms({ snapshot: SNAPSHOT, parameterConfigVersion: 3, monthlyRent: '3600.00', unitPrice: '16.55' });
    expect(terms).toEqual({
      leaseTermMonths: 12, paymentMethod: 'QUARTERLY', payAheadDays: 15, depositAmount: '1000.00',
      overdueDailyRate: '0.0200', terminationOverdueDays: 10, depositRefundDays: 7, roundPartialMonthUp: true,
      parameterConfigVersion: 3, monthlyRent: '3600.00', unitPrice: '16.55',
    });
    const noRent = captureDomainError(() => toSigningTerms({ snapshot: SNAPSHOT, parameterConfigVersion: 1, monthlyRent: null, unitPrice: null }));
    expect(noRent.getStatus()).toBe(409);
    expect(noRent.errorCode).toBe('ROOM_NOT_READY');
    expect(() => toSigningTerms({ snapshot: SNAPSHOT, parameterConfigVersion: 0, monthlyRent: '3600.00', unitPrice: '16.55' })).toThrow(/parameterConfigVersion/);
  });

  it('合同详情映射输出字符串金额/ISO 日期，承租人姓名证件号手机号全部脱敏', () => {
    const row: ContractDetailRow = {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa197',
      contractNo: 'C-P179-20261208-0001',
      projectId: '55555555-5555-4555-8555-555555555207',
      roomId: '44444444-4444-4444-8444-444444444207',
      tenantRefId: '66666666-6666-4666-8666-666666666207',
      entrustPartyId: '77777777-7777-4777-8777-777777777207',
      leaseMode: 'INDIVIDUAL',
      enterpriseName: null,
      lessorNameSnapshot: '测试-勿用-出租方',
      signDate: new Date('2026-12-08T00:00:00.000Z'),
      startDate: new Date('2026-12-08T00:00:00.000Z'),
      endDate: new Date('2027-12-08T00:00:00.000Z'),
      monthlyRent: new Prisma.Decimal('3600.00'),
      unitPrice: new Prisma.Decimal('16.55'),
      leaseTermMonths: 12,
      paymentMethod: 'QUARTERLY',
      payAheadDays: 15,
      depositAmount: new Prisma.Decimal('1000.00'),
      overdueDailyRate: new Prisma.Decimal('0.0200'),
      terminationOverdueDays: 10,
      depositRefundDays: 7,
      roundPartialMonthUp: true,
      parameterConfigVersion: 1,
      status: 'ACTIVE',
      housingFilingStatus: 'PENDING_ENTRY',
      housingFilingNo: null,
      policeFilingStatus: null,
      scanFileId: null,
      version: 0,
      createdAt: new Date('2026-12-08T01:00:00.000Z'),
      updatedAt: new Date('2026-12-08T01:00:00.000Z'),
    };
    const payload = toContractDetailPayload(
      row,
      { id: row.tenantRefId, name: '张三', idCard: '110101199001011234', phone: '13800138000' },
      { id: row.roomId, roomNumber: '测试-勿用-1801' },
      { id: row.entrustPartyId, oralName: '测试-勿用-口述主体', agreementPartyName: '测试-勿用-协议主体', verificationStatus: 'PENDING_VERIFICATION' },
    );
    expect(payload).toMatchObject({
      contractId: row.id,
      contractNo: 'C-P179-20261208-0001',
      signDate: '2026-12-08',
      endDate: '2027-12-08',
      monthlyRent: '3600.00',
      unitPrice: '16.55',
      depositAmount: '1000.00',
      overdueDailyRate: '0.0200',
      parameterConfigVersion: 1,
      status: 'ACTIVE',
      housingFilingStatus: 'PENDING_ENTRY',
      tenant: { id: row.tenantRefId, name: '张*', idCard: '1101****1234', phone: '138****8000' },
    });
    expect(payload.entrustParty).toMatchObject({ oralName: '测试-勿用-口述主体', agreementPartyName: '测试-勿用-协议主体', verificationStatus: 'PENDING_VERIFICATION' });
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain('张三');
    expect(serialized).not.toContain('110101199001011234');
    expect(serialized).not.toContain('13800138000');
  });
});
