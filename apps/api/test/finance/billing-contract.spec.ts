import { describe, expect, it } from 'vitest';
import {
  AccrueLateFeeBodySchema,
  BillSummarySchema,
  BillWaiverResponseSchema,
  CollectBillBodySchema,
  CollectionSummarySchema,
  GenerateBillsBodySchema,
  GenerateBillsResponseSchema,
  LateFeeAccrueResponseSchema,
  SigningCollectionBodySchema,
  SigningCollectionResponseSchema,
  WaiveBillBodySchema,
} from '../../src/billing/billing.schemas';

const BILL_SAMPLE = {
  billId: '11111111-1111-4111-8111-111111111111',
  billNo: '测试-勿用-HT-001-R01',
  billKind: 'RENT',
  periodNo: 1,
  periodStart: '2026-03-10',
  periodEnd: '2026-06-09',
  dueDate: '2026-03-10',
  receivableAmount: '3600.00',
  receivedAmount: '0.00',
  waivedAmount: '0.00',
  status: 'UNPAID',
  version: 0,
  lines: [{ lineKind: 'RENT', label: '第1期租金', amount: '3600.00' }],
};

describe('RQ-008 账期出账 HTTP 契约（Zod）', () => {
  it('出账请求体：expectedContractVersion 必填且为非负整数，earnestTarget 可选枚举，拒绝未知字段', () => {
    expect(GenerateBillsBodySchema.parse({ expectedContractVersion: 0 })).toEqual({ expectedContractVersion: 0 });
    expect(GenerateBillsBodySchema.parse({ expectedContractVersion: 3, earnestTarget: 'RENT' }).earnestTarget).toBe('RENT');
    expect(GenerateBillsBodySchema.safeParse({}).success).toBe(false);
    expect(GenerateBillsBodySchema.safeParse({ expectedContractVersion: -1 }).success).toBe(false);
    expect(GenerateBillsBodySchema.safeParse({ expectedContractVersion: 1.5 }).success).toBe(false);
    expect(GenerateBillsBodySchema.safeParse({ expectedContractVersion: 0, earnestTarget: 'OTHER' }).success).toBe(false);
    expect(GenerateBillsBodySchema.safeParse({ expectedContractVersion: 0, unexpected: true }).success).toBe(false);
  });

  it('账单摘要契约：金额/日期均为字符串，行项目枚举与状态受约束', () => {
    expect(BillSummarySchema.parse(BILL_SAMPLE)).toMatchObject({ billNo: '测试-勿用-HT-001-R01', receivableAmount: '3600.00', status: 'UNPAID' });
    expect(BillSummarySchema.safeParse({ ...BILL_SAMPLE, billKind: 'LATE_FEE' }).success).toBe(false);
    expect(BillSummarySchema.safeParse({ ...BILL_SAMPLE, status: 'SETTLED' }).success).toBe(false);
    expect(BillSummarySchema.safeParse({ ...BILL_SAMPLE, receivableAmount: 3600 }).success).toBe(false);
    expect(BillSummarySchema.safeParse({ ...BILL_SAMPLE, billId: 'not-a-uuid' }).success).toBe(false);
    expect(BillSummarySchema.safeParse({ ...BILL_SAMPLE, lines: [{ lineKind: 'OTHER', label: '', amount: '1.00' }] }).success).toBe(false);
  });

  it('收款请求体：金额只收十进制字符串、渠道枚举、expectedVersion 非负整数，拒绝未知字段', () => {
    const valid = { amount: '3600.00', collectionChannel: 'CORPORATE_TRANSFER', expectedVersion: 0 };
    expect(CollectBillBodySchema.parse(valid)).toEqual(valid);
    expect(CollectBillBodySchema.safeParse({ ...valid, amount: 3600 }).success).toBe(false);
    expect(CollectBillBodySchema.safeParse({ ...valid, amount: '3600.000' }).success).toBe(false);
    expect(CollectBillBodySchema.safeParse({ ...valid, amount: '-1.00' }).success).toBe(false);
    expect(CollectBillBodySchema.safeParse({ ...valid, amount: '测试-勿用-金额' }).success).toBe(false);
    expect(CollectBillBodySchema.safeParse({ ...valid, collectionChannel: 'CASH' }).success).toBe(false);
    expect(CollectBillBodySchema.safeParse({ ...valid, expectedVersion: -1 }).success).toBe(false);
    expect(CollectBillBodySchema.safeParse({ ...valid, unknownField: true }).success).toBe(false);
    expect(CollectBillBodySchema.safeParse({ amount: '3600.00' }).success).toBe(false);
  });

  it('收款摘要契约：金额字符串、状态与渠道枚举受约束', () => {
    const sample = {
      collectionId: '22222222-2222-4222-8222-222222222222',
      billId: BILL_SAMPLE.billId,
      amount: '3600.00',
      collectionChannel: 'ONLINE_PAYMENT',
      receivedAmount: '3600.00',
      outstandingAmount: '0.00',
      status: 'PAID',
      version: 1,
    };
    expect(CollectionSummarySchema.parse(sample)).toMatchObject({ status: 'PAID', amount: '3600.00' });
    expect(CollectionSummarySchema.safeParse({ ...sample, collectionChannel: 'CASH' }).success).toBe(false);
    expect(CollectionSummarySchema.safeParse({ ...sample, outstandingAmount: 0 }).success).toBe(false);
    expect(CollectionSummarySchema.safeParse({ ...sample, billId: 'not-a-uuid' }).success).toBe(false);
  });

  it('签约合并收款请求体：金额字符串、渠道枚举、合同/账单版本与 expectedBillVersions 约束', () => {
    const valid = {
      amount: '4100.00',
      collectionChannel: 'CORPORATE_TRANSFER',
      expectedContractVersion: 0,
      expectedBillVersions: [
        { billId: BILL_SAMPLE.billId, expectedVersion: 0 },
        { billId: '33333333-3333-4333-8333-333333333333', expectedVersion: 0 },
      ],
    };
    expect(SigningCollectionBodySchema.parse(valid)).toEqual(valid);
    expect(SigningCollectionBodySchema.safeParse({ ...valid, expectedBillVersions: [] }).success).toBe(false);
    expect(SigningCollectionBodySchema.safeParse({ ...valid, expectedBillVersions: [{ billId: 'not-a-uuid', expectedVersion: 0 }] }).success).toBe(false);
    expect(SigningCollectionBodySchema.safeParse({ ...valid, amount: 4100 }).success).toBe(false);
    expect(SigningCollectionBodySchema.safeParse({ ...valid, expectedContractVersion: -1 }).success).toBe(false);
    expect(SigningCollectionBodySchema.safeParse({ ...valid, unknown: true }).success).toBe(false);
  });

  it('签约合并收款响应契约：合同 id、总金额与逐单收款摘要', () => {
    const sample = {
      contractId: '44444444-4444-4444-8444-444444444444',
      totalAmount: '4100.00',
      collections: [{
        collectionId: '55555555-5555-4555-8555-555555555555',
        billId: BILL_SAMPLE.billId,
        amount: '3100.00',
        collectionChannel: 'CORPORATE_TRANSFER',
        receivedAmount: '3600.00',
        outstandingAmount: '0.00',
        status: 'PAID',
        version: 1,
      }],
    };
    const parsed = SigningCollectionResponseSchema.parse(sample);
    expect(parsed.collections).toHaveLength(1);
    expect(parsed.totalAmount).toBe('4100.00');
    expect(SigningCollectionResponseSchema.safeParse({ ...sample, totalAmount: 4100 }).success).toBe(false);
    expect(SigningCollectionResponseSchema.safeParse({ ...sample, collections: [{ ...sample.collections[0], amount: -1 }] }).success).toBe(false);
  });

  it('出账响应契约：bills 数组 + generated 布尔', () => {
    const parsed = GenerateBillsResponseSchema.parse({ bills: [BILL_SAMPLE], generated: true });
    expect(parsed.bills).toHaveLength(1);
    expect(GenerateBillsResponseSchema.safeParse({ bills: [BILL_SAMPLE], generated: 'yes' }).success).toBe(false);
    expect(GenerateBillsResponseSchema.safeParse({ bills: [{ ...BILL_SAMPLE, billNo: '' }], generated: false }).success).toBe(false);
  });

  it('逾期违约金加行请求/响应契约：asOfDate 可选 YYYY-MM-DD、expectedVersion 必填', () => {
    expect(AccrueLateFeeBodySchema.parse({ expectedVersion: 0 })).toEqual({ expectedVersion: 0 });
    expect(AccrueLateFeeBodySchema.parse({ asOfDate: '2026-12-08', expectedVersion: 1 }).asOfDate).toBe('2026-12-08');
    expect(AccrueLateFeeBodySchema.safeParse({ asOfDate: '2026/12/08', expectedVersion: 0 }).success).toBe(false);
    expect(AccrueLateFeeBodySchema.safeParse({ expectedVersion: -1 }).success).toBe(false);
    expect(AccrueLateFeeBodySchema.safeParse({ expectedVersion: 0, extra: 1 }).success).toBe(false);
    const sample = { billId: BILL_SAMPLE.billId, overdueDays: 5, accruedAmount: '120.00', addedLine: true, receivableAmount: '3720.00', currentDebt: '3720.00', terminable: false, version: 1 };
    expect(LateFeeAccrueResponseSchema.parse(sample).accruedAmount).toBe('120.00');
    expect(LateFeeAccrueResponseSchema.safeParse({ ...sample, overdueDays: -1 }).success).toBe(false);
    expect(LateFeeAccrueResponseSchema.safeParse({ ...sample, accruedAmount: 120 }).success).toBe(false);
  });

  it('减免请求/响应契约：金额十进制字符串、原因必填、减免结果为字符串与状态枚举', () => {
    expect(WaiveBillBodySchema.parse({ amount: '120.00', reason: '测试-勿用-减免', expectedVersion: 0 })).toMatchObject({ amount: '120.00' });
    expect(WaiveBillBodySchema.safeParse({ amount: 120, reason: '测试-勿用', expectedVersion: 0 }).success).toBe(false);
    expect(WaiveBillBodySchema.safeParse({ amount: '-1.00', reason: '测试-勿用', expectedVersion: 0 }).success).toBe(false);
    expect(WaiveBillBodySchema.safeParse({ amount: '1.001', reason: '测试-勿用', expectedVersion: 0 }).success).toBe(false);
    expect(WaiveBillBodySchema.safeParse({ amount: '1.00', reason: '   ', expectedVersion: 0 }).success).toBe(false);
    const sample = { waiverId: BILL_SAMPLE.billId, billId: BILL_SAMPLE.billId, amount: '120.00', waivedAmount: '120.00', remainingDebt: '3600.00', settled: false, status: 'PARTIAL', version: 1 };
    expect(BillWaiverResponseSchema.parse(sample).remainingDebt).toBe('3600.00');
    expect(BillWaiverResponseSchema.safeParse({ ...sample, status: 'SETTLED' }).success).toBe(false);
    expect(BillWaiverResponseSchema.safeParse({ ...sample, waivedAmount: 120 }).success).toBe(false);
  });
});
