import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MIGRATOR_URL =
  process.env.TEST_MIGRATOR_DATABASE_URL ??
  'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = 'sgx_test_payable_' + randomUUID().slice(0, 8);
const API_ROOT = path.resolve(__dirname, '../..');
const PROJECT_ID = '44444444-4444-4444-8444-444444444199';
const PAYABLE_TABLES =
  "'landlord_payable_settlements', 'landlord_payable_items', 'enterprise_settlement_subjects', 'enterprise_consolidated_bills', 'enterprise_consolidated_bill_items'";

const withSchema = (url: string, schema: string): string => {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', schema);
  return parsed.toString();
};

let admin: PrismaClient;
let client: PrismaClient;
let entrustPartyId = '';
let settlementId = '';
let subjectId = '';
let consolidatedBillId = '';

interface ColumnRow {
  table_name: string;
  column_name: string;
  data_type: string;
  udt_name: string;
  is_nullable: string;
  column_default: string | null;
}

const expectPrismaError = async (promise: Promise<unknown>, code: string): Promise<void> => {
  const caught = await promise.then(
    () => {
      expect.unreachable('预期 Prisma 写入被拒绝，但实际成功');
      return null;
    },
    (error: unknown) => error,
  );
  expect(caught).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
  expect((caught as Prisma.PrismaClientKnownRequestError).code).toBe(code);
};

const settlementData = (
  periodStart: string,
  overrides: Partial<Prisma.LandlordPayableSettlementUncheckedCreateInput> = {},
): Prisma.LandlordPayableSettlementUncheckedCreateInput => {
  const start = new Date(periodStart + 'T00:00:00.000Z');
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 3);
  return {
    projectId: PROJECT_ID,
    entrustPartyId,
    phaseCode: 'CULTIVATION',
    periodStart: start,
    periodEnd: end,
    effectiveFrom: start,
    cumulativeAreaSqm: new Prisma.Decimal('1200.00'),
    rentUnitPrice: new Prisma.Decimal('25.00'),
    propertyUnitPrice: new Prisma.Decimal('3.50'),
    totalPayable: new Prisma.Decimal('34200.00'),
    ...overrides,
  };
};

const payableItemData = (
  overrides: Partial<Prisma.LandlordPayableItemUncheckedCreateInput> = {},
): Prisma.LandlordPayableItemUncheckedCreateInput => ({
  settlementId,
  itemKind: 'RENT',
  monthsCount: 3,
  amount: new Prisma.Decimal('30000.00'),
  ...overrides,
});

const subjectData = (
  overrides: Partial<Prisma.EnterpriseSettlementSubjectUncheckedCreateInput> = {},
): Prisma.EnterpriseSettlementSubjectUncheckedCreateInput => ({
  projectId: PROJECT_ID,
  subjectName: '测试-勿用-企业主体',
  billingCycle: 'MONTHLY',
  ...overrides,
});

const consolidatedBillData = (
  overrides: Partial<Prisma.EnterpriseConsolidatedBillUncheckedCreateInput> = {},
): Prisma.EnterpriseConsolidatedBillUncheckedCreateInput => ({
  projectId: PROJECT_ID,
  subjectId,
  periodStart: new Date('2026-12-01T00:00:00.000Z'),
  periodEnd: new Date('2026-12-31T00:00:00.000Z'),
  dueDate: new Date('2026-12-10T00:00:00.000Z'),
  totalRent: new Prisma.Decimal('12000.00'),
  totalDeposit: new Prisma.Decimal('2000.00'),
  totalAmount: new Prisma.Decimal('14000.00'),
  receivedAmount: new Prisma.Decimal('0.00'),
  ...overrides,
});

const consolidatedItemData = (
  overrides: Partial<Prisma.EnterpriseConsolidatedBillItemUncheckedCreateInput> = {},
): Prisma.EnterpriseConsolidatedBillItemUncheckedCreateInput => ({
  consolidatedBillId,
  roomId: randomUUID(),
  contractId: randomUUID(),
  tenantRefId: randomUUID(),
  employeeNameMasked: '测试-勿用-员工',
  rentAmount: new Prisma.Decimal('4000.00'),
  depositAmount: new Prisma.Decimal('1000.00'),
  receivedAmount: new Prisma.Decimal('0.00'),
  ...overrides,
});

beforeAll(async () => {
  admin = new PrismaClient({ datasources: { db: { url: MIGRATOR_URL } } });
  await admin.$executeRawUnsafe('CREATE SCHEMA IF NOT EXISTS "' + SCHEMA_NAME + '"');
  await admin.$executeRawUnsafe('GRANT ALL ON SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: API_ROOT,
    env: { ...process.env, DATABASE_URL: withSchema(MIGRATOR_URL, SCHEMA_NAME) },
    stdio: 'pipe',
  });
  client = new PrismaClient({ datasources: { db: { url: withSchema(MIGRATOR_URL, SCHEMA_NAME) } } });
  await client.project.create({
    data: {
      id: PROJECT_ID,
      code: '测试-勿用-P199P',
      name: '测试-勿用-项目199应付',
      contractedAreaSqm: new Prisma.Decimal('1200.00'),
      handoverDate: new Date('2026-12-01T00:00:00.000Z'),
    },
  });
  entrustPartyId = (
    await client.entrustParty.create({
      data: { oralName: '测试-勿用-口头委托方', agreementPartyName: '测试-勿用-协议委托方' },
    })
  ).id;
});

afterAll(async () => {
  await client?.$disconnect();
  if (admin) {
    await admin.$executeRawUnsafe('DROP SCHEMA IF EXISTS "' + SCHEMA_NAME + '" CASCADE');
    await admin.$disconnect();
  }
});

describe('RQ-008 委托方应付与企业结算增量迁移真 PG 约束（§5.1 / §9.1 PR-3）', () => {
  it('迁移回放后五张表列类型、枚举、默认值、CHECK、索引与外键符合 Spec', async () => {
    const rows = await client.$queryRawUnsafe<ColumnRow[]>(
      'SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default FROM information_schema.columns WHERE table_schema = current_schema() AND table_name IN (' +
        PAYABLE_TABLES +
        ')',
    );
    const columns = new Map(rows.map((row) => [row.table_name + '.' + row.column_name, row]));
    const expectedColumns: Record<string, Partial<ColumnRow>> = {
      'landlord_payable_settlements.phase_code': { udt_name: 'LandlordPayablePhaseCode' },
      'landlord_payable_settlements.period_start': { data_type: 'date', is_nullable: 'NO' },
      'landlord_payable_settlements.effective_from': { data_type: 'date', is_nullable: 'NO' },
      'landlord_payable_settlements.cumulative_area_sqm': { data_type: 'numeric', is_nullable: 'NO' },
      'landlord_payable_settlements.rent_unit_price': { data_type: 'numeric', is_nullable: 'NO' },
      'landlord_payable_settlements.property_unit_price': { data_type: 'numeric', is_nullable: 'NO' },
      'landlord_payable_settlements.total_payable': { data_type: 'numeric', is_nullable: 'NO' },
      'landlord_payable_settlements.version': { data_type: 'integer', is_nullable: 'NO', column_default: '0' },
      'landlord_payable_items.item_kind': { udt_name: 'PayableItemKind' },
      'landlord_payable_items.months_count': { data_type: 'integer', is_nullable: 'NO' },
      'landlord_payable_items.amount': { data_type: 'numeric', is_nullable: 'NO' },
      'enterprise_settlement_subjects.billing_cycle': { data_type: 'text', is_nullable: 'NO' },
      'enterprise_settlement_subjects.version': { data_type: 'integer', is_nullable: 'NO', column_default: '0' },
      'enterprise_consolidated_bills.period_start': { data_type: 'date', is_nullable: 'NO' },
      'enterprise_consolidated_bills.due_date': { data_type: 'date', is_nullable: 'NO' },
      'enterprise_consolidated_bills.total_rent': { data_type: 'numeric', is_nullable: 'NO' },
      'enterprise_consolidated_bills.total_deposit': { data_type: 'numeric', is_nullable: 'NO' },
      'enterprise_consolidated_bills.total_amount': { data_type: 'numeric', is_nullable: 'NO' },
      'enterprise_consolidated_bills.received_amount': { data_type: 'numeric', is_nullable: 'NO' },
      'enterprise_consolidated_bill_items.tenant_ref_id': { data_type: 'uuid', is_nullable: 'NO' },
      'enterprise_consolidated_bill_items.employee_name_masked': { data_type: 'text', is_nullable: 'NO' },
      'enterprise_consolidated_bill_items.rent_amount': { data_type: 'numeric', is_nullable: 'NO' },
      'enterprise_consolidated_bill_items.deposit_amount': { data_type: 'numeric', is_nullable: 'NO' },
      'enterprise_consolidated_bill_items.received_amount': { data_type: 'numeric', is_nullable: 'NO' },
    };
    for (const [key, expected] of Object.entries(expectedColumns)) {
      expect(columns.get(key), key).toMatchObject(expected);
    }
    const columnNames = rows.map((row) => row.column_name);
    for (const forbidden of ['tenant_id', 'store_id', 'city_id', 'company_id', 'organization_id']) {
      expect(columnNames).not.toContain(forbidden);
    }
    const checkRows = await client.$queryRawUnsafe<{ name: string }[]>(
      "SELECT c.conname AS name FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid WHERE c.contype = 'c' AND t.relnamespace = current_schema()::regnamespace AND t.relname IN (" +
        PAYABLE_TABLES +
        ')',
    );
    expect(checkRows.map((row) => row.name).sort()).toEqual(
      [
        'landlord_payable_settlements_area_non_negative_check',
        'landlord_payable_settlements_rent_price_non_negative_check',
        'landlord_payable_settlements_property_price_non_negative_check',
        'landlord_payable_settlements_total_payable_non_negative_check',
        'landlord_payable_settlements_version_non_negative_check',
        'landlord_payable_items_months_count_positive_check',
        'landlord_payable_items_amount_non_negative_check',
        'enterprise_settlement_subjects_version_non_negative_check',
        'enterprise_consolidated_bills_total_rent_non_negative_check',
        'enterprise_consolidated_bills_total_deposit_non_negative_check',
        'enterprise_consolidated_bills_total_amount_non_negative_check',
        'enterprise_consolidated_bills_received_non_negative_check',
        'enterprise_consolidated_bills_version_non_negative_check',
        'enterprise_consolidated_bill_items_rent_non_negative_check',
        'enterprise_consolidated_bill_items_deposit_non_negative_check',
        'enterprise_consolidated_bill_items_received_non_negative_check',
      ].sort(),
    );
    const fkRows = await client.$queryRawUnsafe<{ table_name: string; count: number }[]>(
      "SELECT t.relname AS table_name, COUNT(*)::int AS count FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid WHERE c.contype = 'f' AND t.relnamespace = current_schema()::regnamespace AND t.relname IN (" +
        PAYABLE_TABLES +
        ') GROUP BY t.relname',
    );
    expect(Object.fromEntries(fkRows.map((row) => [row.table_name, Number(row.count)]))).toEqual({
      landlord_payable_settlements: 2,
      landlord_payable_items: 1,
      enterprise_settlement_subjects: 1,
      enterprise_consolidated_bills: 2,
      enterprise_consolidated_bill_items: 1,
    });
    const indexRows = await client.$queryRawUnsafe<{ indexname: string; indexdef: string }[]>(
      'SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexdef LIKE ' +
        "'%UNIQUE INDEX%' AND tablename IN (" +
        PAYABLE_TABLES +
        ')',
    );
    expect(indexRows.map((row) => row.indexname).sort()).toEqual(
      [
        'landlord_payable_items_pkey',
        'landlord_payable_settlements_period_key',
        'landlord_payable_settlements_pkey',
        'enterprise_consolidated_bill_items_pkey',
        'enterprise_consolidated_bills_pkey',
        'enterprise_settlement_subjects_pkey',
      ].sort(),
    );
    expect(indexRows.find((row) => row.indexname === 'landlord_payable_settlements_period_key')?.indexdef).toContain(
      'period_start',
    );
  });

  it('结算期间唯一约束真实生效，企业主体与合并账单表不擅自新增唯一约束', async () => {
    const settlement = await client.landlordPayableSettlement.create({
      data: settlementData('2026-12-01'),
    });
    settlementId = settlement.id;
    expect(settlement.phaseCode).toBe('CULTIVATION');
    expect(settlement.version).toBe(0);
    expect(settlement.totalPayable.toFixed(2)).toBe('34200.00');
    await expectPrismaError(
      client.landlordPayableSettlement.create({ data: settlementData('2026-12-01', { totalPayable: new Prisma.Decimal('1.00') }) }),
      'P2002',
    );
    await client.landlordPayableSettlement.create({ data: settlementData('2026-12-05') });
    await client.landlordPayableItem.create({ data: payableItemData() });
    await client.landlordPayableItem.create({ data: payableItemData({ itemKind: 'PROPERTY_FEE', amount: new Prisma.Decimal('4200.00') }) });
    const items = await client.landlordPayableItem.findMany({ where: { settlementId } });
    expect(items).toHaveLength(2);
    expect(items.filter((item) => item.monthsCount === 3)).toHaveLength(2);
    const subject = await client.enterpriseSettlementSubject.create({ data: subjectData() });
    subjectId = subject.id;
    expect(subject.version).toBe(0);
    await client.enterpriseSettlementSubject.create({ data: subjectData({ subjectName: '测试-勿用-企业主体' }) });
    expect(await client.enterpriseSettlementSubject.count({ where: { projectId: PROJECT_ID } })).toBe(2);
    const consolidated = await client.enterpriseConsolidatedBill.create({ data: consolidatedBillData() });
    consolidatedBillId = consolidated.id;
    expect(consolidated.totalAmount.toFixed(2)).toBe('14000.00');
    expect(consolidated.receivedAmount.toFixed(2)).toBe('0.00');
    const consolidatedItem = await client.enterpriseConsolidatedBillItem.create({ data: consolidatedItemData() });
    await client.enterpriseConsolidatedBillItem.create({ data: consolidatedItemData({ employeeNameMasked: '测试-勿用-员工二' }) });
    expect(await client.enterpriseConsolidatedBillItem.count({ where: { consolidatedBillId } })).toBe(2);
    expect(consolidatedItem.rentAmount.toFixed(2)).toBe('4000.00');
  });

  it('外键违约被拒、金额与月数 CHECK 生效、结算主体删除与项目删除级联清理', async () => {
    await expectPrismaError(
      client.landlordPayableSettlement.create({ data: settlementData('2027-01-01', { projectId: randomUUID() }) }),
      'P2003',
    );
    await expectPrismaError(
      client.landlordPayableSettlement.create({ data: settlementData('2027-04-01', { entrustPartyId: randomUUID() }) }),
      'P2003',
    );
    await expectPrismaError(client.landlordPayableItem.create({ data: payableItemData({ settlementId: randomUUID() }) }), 'P2003');
    await expectPrismaError(
      client.enterpriseSettlementSubject.create({ data: subjectData({ projectId: randomUUID() }) }),
      'P2003',
    );
    await expectPrismaError(
      client.enterpriseConsolidatedBill.create({ data: consolidatedBillData({ subjectId: randomUUID() }) }),
      'P2003',
    );
    await expectPrismaError(
      client.enterpriseConsolidatedBillItem.create({ data: consolidatedItemData({ consolidatedBillId: randomUUID() }) }),
      'P2003',
    );
    await expect(
      client.landlordPayableSettlement.create({
        data: settlementData('2027-07-01', { totalPayable: new Prisma.Decimal('-1.00') }),
      }),
    ).rejects.toThrow(/landlord_payable_settlements_total_payable_non_negative_check/);
    await expect(
      client.landlordPayableItem.create({ data: payableItemData({ monthsCount: 0 }) }),
    ).rejects.toThrow(/landlord_payable_items_months_count_positive_check/);
    await expect(
      client.enterpriseConsolidatedBill.create({
        data: consolidatedBillData({ totalAmount: new Prisma.Decimal('-1.00') }),
      }),
    ).rejects.toThrow(/enterprise_consolidated_bills_total_amount_non_negative_check/);
    await client.landlordPayableSettlement.delete({ where: { id: settlementId } });
    expect(await client.landlordPayableItem.count({ where: { settlementId } })).toBe(0);
    await client.enterpriseSettlementSubject.delete({ where: { id: subjectId } });
    expect(await client.enterpriseConsolidatedBill.count({ where: { subjectId } })).toBe(0);
    expect(await client.enterpriseConsolidatedBillItem.count({ where: { consolidatedBillId } })).toBe(0);
    await client.project.delete({ where: { id: PROJECT_ID } });
    expect(await client.landlordPayableSettlement.count()).toBe(0);
    expect(await client.enterpriseSettlementSubject.count()).toBe(0);
  });
});
