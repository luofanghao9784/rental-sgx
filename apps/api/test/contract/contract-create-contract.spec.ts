import { describe, expect, it } from 'vitest';
import { createContractBodySchema } from '../../src/contracts/contract.schemas';

// RQ-006 §6.1 契约：签约请求金额一律字符串（本接口无金额），UUID/日期/枚举/未知键严格校验。
const baseBody = () => ({
  roomId: '44444444-4444-4444-8444-444444444197',
  tenantId: '55555555-5555-4555-8555-555555555197',
  signDate: '2026-12-08',
  leaseMode: 'INDIVIDUAL' as const,
});

describe('RQ-006 签约请求契约', () => {
  it('接受最小请求体并保留可选字段', () => {
    expect(createContractBodySchema.parse(baseBody())).toMatchObject(baseBody());
    const full = createContractBodySchema.parse({
      ...baseBody(),
      entrustPartyId: '66666666-6666-4666-8666-666666666197',
      enterpriseName: '测试-勿用-企业',
      leaseMode: 'ENTERPRISE',
      paymentMethod: 'QUARTERLY',
      earnestApplied: true,
      scanFileId: '77777777-7777-4777-8777-777777777197',
    });
    expect(full).toMatchObject({ leaseMode: 'ENTERPRISE', earnestApplied: true });
    expect(createContractBodySchema.parse({ ...baseBody(), scanFileId: null }).scanFileId).toBeNull();
  });

  it('拒绝非法 UUID、日期、枚举与未知键', () => {
    expect(() => createContractBodySchema.parse({ ...baseBody(), roomId: 'room-1' })).toThrow();
    expect(() => createContractBodySchema.parse({ ...baseBody(), tenantId: 'not-a-uuid' })).toThrow();
    expect(() => createContractBodySchema.parse({ ...baseBody(), signDate: '2026-02-30' })).toThrow();
    expect(() => createContractBodySchema.parse({ ...baseBody(), signDate: '2026/12/08' })).toThrow();
    expect(() => createContractBodySchema.parse({ ...baseBody(), leaseMode: 'SHARED' })).toThrow();
    expect(() => createContractBodySchema.parse({ ...baseBody(), paymentMethod: 'WEEKLY' })).toThrow();
    expect(() => createContractBodySchema.parse({ ...baseBody(), scanFileId: 'scan-1' })).toThrow();
    expect(() => createContractBodySchema.parse({ ...baseBody(), earnestApplied: 'yes' })).toThrow();
    expect(() => createContractBodySchema.parse({ ...baseBody(), unknownField: 1 })).toThrow();
  });
});
