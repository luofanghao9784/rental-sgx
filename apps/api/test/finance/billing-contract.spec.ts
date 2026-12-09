import { describe, expect, it } from 'vitest';
import {
  BillSummarySchema,
  GenerateBillsBodySchema,
  GenerateBillsResponseSchema,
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

  it('出账响应契约：bills 数组 + generated 布尔', () => {
    const parsed = GenerateBillsResponseSchema.parse({ bills: [BILL_SAMPLE], generated: true });
    expect(parsed.bills).toHaveLength(1);
    expect(GenerateBillsResponseSchema.safeParse({ bills: [BILL_SAMPLE], generated: 'yes' }).success).toBe(false);
    expect(GenerateBillsResponseSchema.safeParse({ bills: [{ ...BILL_SAMPLE, billNo: '' }], generated: false }).success).toBe(false);
  });
});
