import { describe, expect, it } from 'vitest';
import {
  EnterpriseBillBodySchema,
  EnterpriseBillResponseSchema,
  EnterpriseCollectionBodySchema,
  EnterpriseCollectionResponseSchema,
  InvoiceMarkBodySchema,
  InvoiceMarkResponseSchema,
  LandlordPayableBodySchema,
  LandlordPayableListResponseSchema,
  LandlordPayableSettlementSchema,
} from '../../src/billing/billing-finance.schemas';

const UUID = '11111111-1111-4111-8111-111111111111';
const BILL_ID = '22222222-2222-4222-8222-222222222222';
const SUBJECT_ID = '33333333-3333-4333-8333-333333333333';
const ITEM_ID = '44444444-4444-4444-8444-444444444444';
const settlement = {
  settlementId: UUID,
  projectId: BILL_ID,
  entrustPartyId: SUBJECT_ID,
  phaseCode: 'TWO_MONTH',
  periodStart: '2026-04-01',
  periodEnd: '2026-05-31',
  effectiveFrom: null,
  cumulativeAreaSqm: '32015.20',
  rentUnitPrice: '11.00',
  propertyUnitPrice: '1.10',
  totalPayable: '774767.84',
  version: 1,
  items: [
    { itemKind: 'RENT', monthsCount: 2, amount: '704334.40', note: null },
    { itemKind: 'PROPERTY_FEE', monthsCount: 2, amount: '70433.44', note: '测试-勿用' },
  ],
};

describe('RQ-008 §6.1 发票标记契约（#74，AC-4 C-B-P1）', () => {
  it('接受发票要求/票种/已开标记/关联发票/expectedVersion 完整载荷与最小载荷', () => {
    const full = { invoiceRequired: true, invoiceType: 'VAT_SPECIAL', invoiceIssued: true, invoiceRecordId: UUID, expectedVersion: 3 };
    expect(InvoiceMarkBodySchema.parse(full)).toEqual(full);
    const minimal = { invoiceRequired: false, invoiceIssued: false, expectedVersion: 0 };
    expect(InvoiceMarkBodySchema.parse(minimal)).toEqual(minimal);
  });

  it('票种/关联发票可显式 null，拒绝空票种、非 UUID、未知字段与负数/小数版本', () => {
    expect(InvoiceMarkBodySchema.parse({ invoiceRequired: true, invoiceType: null, invoiceIssued: false, invoiceRecordId: null, expectedVersion: 0 }).invoiceType).toBeNull();
    expect(InvoiceMarkBodySchema.safeParse({ invoiceRequired: true, invoiceType: '', invoiceIssued: false, expectedVersion: 0 }).success).toBe(false);
    expect(InvoiceMarkBodySchema.safeParse({ invoiceRequired: true, invoiceIssued: false, invoiceRecordId: 'not-uuid', expectedVersion: 0 }).success).toBe(false);
    expect(InvoiceMarkBodySchema.safeParse({ invoiceRequired: true, invoiceIssued: false, expectedVersion: 0, extra: 1 }).success).toBe(false);
    for (const expectedVersion of [-1, 1.5]) {
      expect(InvoiceMarkBodySchema.safeParse({ invoiceRequired: false, invoiceIssued: false, expectedVersion }).success).toBe(false);
    }
  });

  it('响应契约回显三字段、关联发票与 version', () => {
    const response = { billId: BILL_ID, invoiceRequired: true, invoiceType: null, invoiceIssued: false, invoiceRecordId: null, version: 4 };
    expect(InvoiceMarkResponseSchema.parse(response)).toEqual(response);
  });
});

describe('RQ-008 §6.1 委托方应付结算契约（#75，AC-4 四段金额落到 item 级）', () => {
  it('接受培育期/两月/四月/按月四种 phaseCode 与可选生效日/单价/抵减/委托方', () => {
    for (const phaseCode of ['CULTIVATION', 'TWO_MONTH', 'FOUR_MONTH', 'MONTHLY']) {
      expect(LandlordPayableBodySchema.parse({ phaseCode, periodStart: '2026-04-01', periodEnd: '2026-04-30', expectedProjectVersion: 0 }).phaseCode).toBe(phaseCode);
    }
    const full = {
      phaseCode: 'TWO_MONTH', periodStart: '2026-04-01', periodEnd: '2026-05-31', effectiveFrom: '2026-04-01',
      rentUnitPrice: '11.00', propertyUnitPrice: '1.10', welfareDeductionAmount: '500.00', entrustPartyId: UUID, expectedProjectVersion: 7,
    };
    expect(LandlordPayableBodySchema.parse(full)).toEqual(full);
  });

  it('拒绝 JSON number 金额、超 2 位小数、负数/前导零金额、非法自然日、非法 phaseCode、非 UUID 委托方与未知字段', () => {
    const base = { phaseCode: 'TWO_MONTH', periodStart: '2026-04-01', periodEnd: '2026-05-31', expectedProjectVersion: 0 };
    for (const rentUnitPrice of [11, '11.000', '-1.00', '01.00']) {
      expect(LandlordPayableBodySchema.safeParse({ ...base, rentUnitPrice }).success).toBe(false);
    }
    expect(LandlordPayableBodySchema.safeParse({ ...base, periodEnd: '2026-02-30' }).success).toBe(false);
    expect(LandlordPayableBodySchema.safeParse({ ...base, phaseCode: 'TWO_MONTHS' }).success).toBe(false);
    expect(LandlordPayableBodySchema.safeParse({ ...base, entrustPartyId: 'p1' }).success).toBe(false);
    expect(LandlordPayableBodySchema.safeParse({ ...base, extra: true }).success).toBe(false);
    expect(LandlordPayableBodySchema.safeParse({ phaseCode: 'MONTHLY', periodStart: '2026-04-01', periodEnd: '2026-04-30' }).success).toBe(false);
  });

  it('金额边界接受 0.00 与 12 位整数上限，结算/列表响应含 item 级金额与 version', () => {
    for (const amount of ['0.00', '999999999999.99']) {
      expect(LandlordPayableBodySchema.safeParse({ phaseCode: 'CULTIVATION', periodStart: '2026-01-01', periodEnd: '2026-03-31', rentUnitPrice: amount, expectedProjectVersion: 0 }).success).toBe(true);
    }
    expect(LandlordPayableSettlementSchema.parse(settlement)).toEqual(settlement);
    expect(LandlordPayableListResponseSchema.parse({ items: [settlement] }).items).toHaveLength(1);
  });
});

describe('RQ-008 §6.1 单位整租汇总账单契约（#76，AC-4 总额守恒）', () => {
  it('接受主体/账期/账期周期/合同清单与可选 dueDate，拒绝空清单/非 UUID/空周期/未知字段', () => {
    const body = { subjectId: SUBJECT_ID, periodStart: '2026-04-01', periodEnd: '2026-04-30', billingCycle: 'MONTHLY', roomContractIds: [UUID, BILL_ID], dueDate: '2026-04-25' };
    expect(EnterpriseBillBodySchema.parse(body)).toEqual(body);
    expect(EnterpriseBillBodySchema.parse({ ...body, dueDate: undefined }).dueDate).toBeUndefined();
    expect(EnterpriseBillBodySchema.safeParse({ ...body, roomContractIds: [] }).success).toBe(false);
    expect(EnterpriseBillBodySchema.safeParse({ ...body, roomContractIds: ['c1'] }).success).toBe(false);
    expect(EnterpriseBillBodySchema.safeParse({ ...body, billingCycle: ' ' }).success).toBe(false);
    expect(EnterpriseBillBodySchema.safeParse({ ...body, extra: 1 }).success).toBe(false);
  });

  it('响应契约含账单汇总金额、dueDate 与 item 明细（单间加总守恒字段）', () => {
    const item = { itemId: ITEM_ID, roomId: UUID, contractId: BILL_ID, tenantRefId: SUBJECT_ID, employeeNameMasked: '张*', rentAmount: '1200.00', depositAmount: '1000.00', receivedAmount: '0.00', outstandingAmount: '2200.00' };
    const response = {
      billId: UUID, projectId: BILL_ID, subjectId: SUBJECT_ID, subjectName: '测试-勿用-企业主体', billingCycle: 'MONTHLY',
      periodStart: '2026-04-01', periodEnd: '2026-04-30', dueDate: '2026-04-30',
      totalRent: '2400.00', totalDeposit: '2000.00', totalAmount: '4400.00', receivedAmount: '0.00', version: 0, items: [item],
    };
    expect(EnterpriseBillResponseSchema.parse(response)).toEqual(response);
  });

  it('分职工收款接受 itemId/金额/实际枚举 channel/version，拒绝旧拼写 COMPANY_QR/JSON number/超 2 位小数/负版本', () => {
    const body = { itemId: ITEM_ID, amount: '1200.00', collectionChannel: 'CORPORATE_QR', expectedVersion: 2 };
    expect(EnterpriseCollectionBodySchema.parse(body)).toEqual(body);
    expect(EnterpriseCollectionBodySchema.safeParse({ ...body, collectionChannel: 'COMPANY_QR' }).success).toBe(false);
    expect(EnterpriseCollectionBodySchema.safeParse({ ...body, amount: 1200 }).success).toBe(false);
    expect(EnterpriseCollectionBodySchema.safeParse({ ...body, amount: '1200.000' }).success).toBe(false);
    expect(EnterpriseCollectionBodySchema.safeParse({ ...body, expectedVersion: -2 }).success).toBe(false);
    const response = { collectionId: UUID, billId: BILL_ID, itemId: ITEM_ID, amount: '1200.00', itemReceivedAmount: '1200.00', totalReceivedAmount: '1200.00', version: 3 };
    expect(EnterpriseCollectionResponseSchema.parse(response)).toEqual(response);
  });
});
