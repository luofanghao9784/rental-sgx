import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MIGRATOR_URL =
  process.env.TEST_MIGRATOR_DATABASE_URL ??
  'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = 'sgx_test_finance_' + randomUUID().slice(0, 8);
const API_ROOT = path.resolve(__dirname, '../..');
const OPERATOR_ID = '11111111-1111-4111-8111-111111111199';
const PROJECT_ID = '33333333-3333-4333-8333-333333333199';
const FINANCE_TABLES = "'bills', 'bill_lines', 'collections', 'bill_waivers'";

const withSchema = (url: string, schema: string): string => {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', schema);
  return parsed.toString();
};

let admin: PrismaClient;
let client: PrismaClient;
let roomId = '';
let tenantId = '';
let entrustPartyId = '';
let contractId = '';
let billId = '';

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

const contractData = (
  contractNo: string,
  overrides: Partial<Prisma.ContractUncheckedCreateInput> = {},
): Prisma.ContractUncheckedCreateInput => ({
  contractNo,
  projectId: PROJECT_ID,
  roomId,
  tenantRefId: tenantId,
  entrustPartyId,
  leaseMode: 'INDIVIDUAL',
  lessorNameSnapshot: '测试-勿用-出租方',
  signDate: new Date('2026-12-08T00:00:00.000Z'),
  startDate: new Date('2026-12-09T00:00:00.000Z'),
  endDate: new Date('2027-12-08T00:00:00.000Z'),
  monthlyRent: new Prisma.Decimal('3000.00'),
  leaseTermMonths: 12,
  paymentMethod: 'QUARTERLY',
  payAheadDays: 15,
  depositAmount: new Prisma.Decimal('1000.00'),
  overdueDailyRate: new Prisma.Decimal('0.0200'),
  terminationOverdueDays: 10,
  depositRefundDays: 7,
  roundPartialMonthUp: true,
  parameterConfigVersion: 1,
  ...overrides,
});

const billData = (
  billNo: string,
  overrides: Partial<Prisma.BillUncheckedCreateInput> = {},
): Prisma.BillUncheckedCreateInput => ({
  billNo,
  projectId: PROJECT_ID,
  contractId,
  roomId,
  tenantRefId: tenantId,
  billKind: 'RENT',
  periodNo: 1,
  periodStart: new Date('2026-12-09T00:00:00.000Z'),
  periodEnd: new Date('2027-03-08T00:00:00.000Z'),
  dueDate: new Date('2026-11-24T00:00:00.000Z'),
  monthlyRent: new Prisma.Decimal('3000.00'),
  receivableAmount: new Prisma.Decimal('9000.00'),
  status: 'UNPAID',
  ...overrides,
});

const billLineData = (
  overrides: Partial<Prisma.BillLineUncheckedCreateInput> = {},
): Prisma.BillLineUncheckedCreateInput => ({
  projectId: PROJECT_ID,
  billId,
  lineKind: 'RENT',
  label: '测试-勿用-首期租金',
  amount: new Prisma.Decimal('9000.00'),
  accruedForDate: new Date('2026-12-09T00:00:00.000Z'),
  ...overrides,
});

const collectionData = (
  idempotencyKey: string,
  overrides: Partial<Prisma.CollectionUncheckedCreateInput> = {},
): Prisma.CollectionUncheckedCreateInput => ({
  projectId: PROJECT_ID,
  contractId,
  billId,
  amount: new Prisma.Decimal('9000.00'),
  collectionChannel: 'CORPORATE_QR',
  idempotencyKey,
  operatorType: 'INTERNAL_STAFF',
  operatorId: OPERATOR_ID,
  operatorNameMasked: '测试-勿用-收款人',
  collectedAt: new Date('2026-12-08T06:00:00.000Z'),
  ...overrides,
});

const waiverData = (
  idempotencyKey: string,
  overrides: Partial<Prisma.BillWaiverUncheckedCreateInput> = {},
): Prisma.BillWaiverUncheckedCreateInput => ({
  projectId: PROJECT_ID,
  billId,
  amount: new Prisma.Decimal('100.00'),
  reason: '测试-勿用-减免原因',
  idempotencyKey,
  actorType: 'INTERNAL_STAFF',
  actorId: OPERATOR_ID,
  actorNameMasked: '测试-勿用-审批人',
  waivedAt: new Date('2026-12-08T07:00:00.000Z'),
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
      code: '测试-勿用-P199',
      name: '测试-勿用-项目199',
      contractedAreaSqm: new Prisma.Decimal('1200.00'),
      handoverDate: new Date('2026-12-01T00:00:00.000Z'),
    },
  });
  const building = await client.building.create({
    data: { projectId: PROJECT_ID, code: '测试-勿用-B199', name: '测试-勿用-楼栋199', floorCount: 6, roomsPerFloor: 4 },
  });
  roomId = (
    await client.room.create({
      data: {
        projectId: PROJECT_ID,
        buildingId: building.id,
        roomNumber: '测试-勿用-19901',
        floor: 1,
        unitNo: 1,
        layoutType: 'TWO_BEDROOM',
        areaSqm: new Prisma.Decimal('89.00'),
      },
    })
  ).id;
  const household = await client.tenantHousehold.create({
    data: {
      projectId: PROJECT_ID,
      householdKeyCipher: '测试-勿用-户口簿-cipher',
      householdBlindIndex: '测试-勿用-hh-199',
    },
  });
  tenantId = (
    await client.tenant.create({
      data: {
        projectId: PROJECT_ID,
        householdId: household.id,
        archiveLabel: '测试-勿用-租客-199',
        nameCipher: '测试-勿用-姓名-cipher',
        nameBlindIndex: '测试-勿用-name-199',
        idCardCipher: '测试-勿用-证件-cipher',
        idCardBlindIndex: '测试-勿用-idcard-199',
        phoneCipher: '测试-勿用-手机-cipher',
        phoneBlindIndex: '测试-勿用-phone-199',
        gender: 'FEMALE',
        birthDate: new Date('1990-01-01T00:00:00.000Z'),
        maritalStatus: 'UNMARRIED',
        workCity: '测试-勿用-城市',
        ownsHighTechZoneProperty: false,
        emergencyNameCipher: '测试-勿用-紧急姓名-cipher',
        emergencyPhoneCipher: '测试-勿用-紧急手机-cipher',
        emergencyRelation: '父母',
        stage: 'PENDING_INITIAL',
      },
    })
  ).id;
  entrustPartyId = (
    await client.entrustParty.create({
      data: { oralName: '测试-勿用-口头委托方', agreementPartyName: '测试-勿用-协议委托方' },
    })
  ).id;
  contractId = (await client.contract.create({ data: contractData('测试-勿用-CT-199-A') })).id;
});

afterAll(async () => {
  await client?.$disconnect();
  if (admin) {
    await admin.$executeRawUnsafe('DROP SCHEMA IF EXISTS "' + SCHEMA_NAME + '" CASCADE');
    await admin.$disconnect();
  }
});

describe('RQ-008 账单、明细、收款流水与减免增量迁移真 PG 约束（§5.1 / §9.1 PR-3）', () => {
  it('迁移回放后四张表列类型、枚举、默认值、CHECK、索引与外键符合 Spec', async () => {
    const rows = await client.$queryRawUnsafe<ColumnRow[]>(
      'SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default FROM information_schema.columns WHERE table_schema = current_schema() AND table_name IN (' +
        FINANCE_TABLES +
        ')',
    );
    const columns = new Map(rows.map((row) => [row.table_name + '.' + row.column_name, row]));
    const expectedColumns: Record<string, Partial<ColumnRow>> = {
      'bills.tenant_ref_id': { data_type: 'uuid', is_nullable: 'NO' },
      'bills.bill_kind': { udt_name: 'BillKind' },
      'bills.status': { udt_name: 'BillStatus' },
      'bills.period_start': { data_type: 'date', is_nullable: 'NO' },
      'bills.due_date': { data_type: 'date', is_nullable: 'NO' },
      'bills.monthly_rent': { data_type: 'numeric', is_nullable: 'NO' },
      'bills.receivable_amount': { data_type: 'numeric', is_nullable: 'NO' },
      'bills.received_amount': { data_type: 'numeric', is_nullable: 'NO', column_default: '0.00' },
      'bills.waived_amount': { data_type: 'numeric', is_nullable: 'NO', column_default: '0.00' },
      'bills.invoice_required': { data_type: 'boolean', is_nullable: 'NO', column_default: 'false' },
      'bills.invoice_type': { data_type: 'text', is_nullable: 'YES' },
      'bills.invoice_record_id': { data_type: 'uuid', is_nullable: 'YES' },
      'bills.terminated': { data_type: 'boolean', is_nullable: 'NO', column_default: 'false' },
      'bills.terminated_at': { data_type: 'date', is_nullable: 'YES' },
      'bills.version': { data_type: 'integer', is_nullable: 'NO', column_default: '0' },
      'bill_lines.project_id': { data_type: 'uuid', is_nullable: 'NO' },
      'bill_lines.line_kind': { udt_name: 'BillLineKind' },
      'bill_lines.amount': { data_type: 'numeric', is_nullable: 'NO' },
      'bill_lines.accrued_for_date': { data_type: 'date', is_nullable: 'YES' },
      'collections.collection_channel': { udt_name: 'CollectionChannel' },
      'collections.amount': { data_type: 'numeric', is_nullable: 'NO' },
      'collections.bill_id': { data_type: 'uuid', is_nullable: 'YES' },
      'collections.enterprise_bill_id': { data_type: 'uuid', is_nullable: 'YES' },
      'collections.operator_type': { udt_name: 'ActorType' },
      'collections.operator_id': { data_type: 'uuid', is_nullable: 'NO' },
      'collections.collected_at': { data_type: 'timestamp with time zone', is_nullable: 'NO' },
      'bill_waivers.bill_id': { data_type: 'uuid', is_nullable: 'NO' },
      'bill_waivers.actor_type': { udt_name: 'ActorType' },
      'bill_waivers.waived_at': { data_type: 'timestamp with time zone', is_nullable: 'NO' },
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
        FINANCE_TABLES +
        ')',
    );
    expect(checkRows.map((row) => row.name).sort()).toEqual(
      [
        'bills_monthly_rent_non_negative_check',
        'bills_receivable_amount_non_negative_check',
        'bills_received_amount_non_negative_check',
        'bills_waived_amount_non_negative_check',
        'bills_version_non_negative_check',
        'bill_lines_amount_non_negative_check',
        'collections_amount_positive_check',
        'bill_waivers_amount_positive_check',
      ].sort(),
    );
    const fkRows = await client.$queryRawUnsafe<{ table_name: string; count: number }[]>(
      "SELECT t.relname AS table_name, COUNT(*)::int AS count FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid WHERE c.contype = 'f' AND t.relnamespace = current_schema()::regnamespace AND t.relname IN (" +
        FINANCE_TABLES +
        ') GROUP BY t.relname',
    );
    expect(Object.fromEntries(fkRows.map((row) => [row.table_name, Number(row.count)]))).toEqual({
      bills: 4,
      bill_lines: 1,
      collections: 3,
      bill_waivers: 1,
    });
    const indexRows = await client.$queryRawUnsafe<{ indexname: string; indexdef: string }[]>(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname IN ('bills_bill_no_key', 'bills_contract_id_bill_kind_period_no_key', 'bills_project_id_status_due_date_idx', 'bill_lines_bill_id_line_kind_idx', 'collections_project_id_idempotency_key_key', 'collections_contract_id_collected_at_idx', 'bill_waivers_bill_id_idempotency_key_key')",
    );
    expect(indexRows).toHaveLength(7);
    const indexes = new Map(indexRows.map((row) => [row.indexname, row.indexdef]));
    for (const uniqueIndex of [
      'bills_bill_no_key',
      'bills_contract_id_bill_kind_period_no_key',
      'collections_project_id_idempotency_key_key',
      'bill_waivers_bill_id_idempotency_key_key',
    ]) {
      expect(indexes.get(uniqueIndex), uniqueIndex).toContain('UNIQUE INDEX');
    }
    expect(indexes.get('bills_project_id_status_due_date_idx')).toContain('due_date');
    expect(indexes.get('collections_contract_id_collected_at_idx')).toContain('collected_at');
  });

  it('账单号、合同账期、幂等键与减免幂等唯一约束真实生效且默认值符合 Spec', async () => {
    const bill = await client.bill.create({ data: billData('测试-勿用-BILL-199-A') });
    billId = bill.id;
    expect(bill.status).toBe('UNPAID');
    expect(bill.invoiceRequired).toBe(false);
    expect(bill.invoiceIssued).toBe(false);
    expect(bill.terminated).toBe(false);
    expect(bill.receivedAmount.toFixed(2)).toBe('0.00');
    expect(bill.waivedAmount.toFixed(2)).toBe('0.00');
    await expectPrismaError(client.bill.create({ data: billData('测试-勿用-BILL-199-A') }), 'P2002');
    await expectPrismaError(client.bill.create({ data: billData('测试-勿用-BILL-199-B') }), 'P2002');
    await client.bill.create({ data: billData('测试-勿用-BILL-199-C', { billKind: 'DEPOSIT', periodNo: 1 }) });
    await client.billLine.create({ data: billLineData() });
    const line = await client.billLine.findFirstOrThrow({ where: { billId } });
    expect(line.amount.toFixed(2)).toBe('9000.00');
    const collection = await client.collection.create({ data: collectionData('测试-勿用-idem-199-a') });
    expect(collection.collectionChannel).toBe('CORPORATE_QR');
    expect(collection.exemptApproval).toBe(false);
    await expectPrismaError(
      client.collection.create({ data: collectionData('测试-勿用-idem-199-a', { billId: null }) }),
      'P2002',
    );
    const waiver = await client.billWaiver.create({ data: waiverData('测试-勿用-idem-199-w') });
    expect(waiver.amount.toFixed(2)).toBe('100.00');
    await expectPrismaError(
      client.billWaiver.create({ data: waiverData('测试-勿用-idem-199-w', { reason: '测试-勿用-重复减免' }) }),
      'P2002',
    );
  });

  it('外键违约被拒、金额 CHECK 生效、账单删除置空收款并级联清理明细与减免', async () => {
    const fkBillNo = '测试-勿用-BILL-FK-';
    await expectPrismaError(client.bill.create({ data: billData(fkBillNo + '1', { projectId: randomUUID(), periodNo: 11 }) }), 'P2003');
    await expectPrismaError(client.bill.create({ data: billData(fkBillNo + '2', { contractId: randomUUID() }) }), 'P2003');
    await expectPrismaError(client.bill.create({ data: billData(fkBillNo + '3', { roomId: randomUUID(), periodNo: 13 }) }), 'P2003');
    await expectPrismaError(client.bill.create({ data: billData(fkBillNo + '4', { tenantRefId: randomUUID(), periodNo: 14 }) }), 'P2003');
    await expectPrismaError(client.billLine.create({ data: billLineData({ billId: randomUUID() }) }), 'P2003');
    await expectPrismaError(
      client.collection.create({ data: collectionData('测试-勿用-idem-199-fk1', { contractId: randomUUID() }) }),
      'P2003',
    );
    await expectPrismaError(
      client.collection.create({ data: collectionData('测试-勿用-idem-199-fk2', { billId: randomUUID() }) }),
      'P2003',
    );
    await expectPrismaError(client.billWaiver.create({ data: waiverData('测试-勿用-idem-199-fk3', { billId: randomUUID() }) }), 'P2003');
    await expect(
      client.bill.create({ data: billData(fkBillNo + '5', { monthlyRent: new Prisma.Decimal('-1.00'), periodNo: 15 }) }),
    ).rejects.toThrow(/bills_monthly_rent_non_negative_check/);
    await expect(
      client.billLine.create({ data: billLineData({ amount: new Prisma.Decimal('-1.00') }) }),
    ).rejects.toThrow(/bill_lines_amount_non_negative_check/);
    await expect(
      client.collection.create({ data: collectionData('测试-勿用-idem-199-zero', { amount: new Prisma.Decimal('0.00') }) }),
    ).rejects.toThrow(/collections_amount_positive_check/);
    await expect(
      client.billWaiver.create({ data: waiverData('测试-勿用-idem-199-zero', { amount: new Prisma.Decimal('0.00') }) }),
    ).rejects.toThrow(/bill_waivers_amount_positive_check/);
    const contractB = await client.contract.create({
      data: contractData('测试-勿用-CT-199-B', { status: 'TERMINATED' }),
    });
    const billB = await client.bill.create({
      data: billData('测试-勿用-BILL-199-D', { contractId: contractB.id, billKind: 'OTHER', periodNo: 2 }),
    });
    await client.billLine.create({ data: billLineData({ billId: billB.id }) });
    await client.billWaiver.create({ data: waiverData('测试-勿用-idem-199-wb', { billId: billB.id }) });
    const collectionB = await client.collection.create({
      data: collectionData('测试-勿用-idem-199-b', { billId: billB.id, contractId: contractB.id }),
    });
    await client.bill.delete({ where: { id: billB.id } });
    expect(await client.billLine.count({ where: { billId: billB.id } })).toBe(0);
    expect(await client.billWaiver.count({ where: { billId: billB.id } })).toBe(0);
    expect((await client.collection.findUniqueOrThrow({ where: { id: collectionB.id } })).billId).toBeNull();
    await client.contract.delete({ where: { id: contractB.id } });
    expect(await client.collection.count({ where: { id: collectionB.id } })).toBe(0);
    await client.room.delete({ where: { id: roomId } });
    expect(await client.bill.count({ where: { contractId } })).toBe(0);
    expect(await client.billLine.count()).toBe(0);
    expect(await client.billWaiver.count()).toBe(0);
    await client.project.delete({ where: { id: PROJECT_ID } });
    expect(await client.bill.count()).toBe(0);
    expect(await client.collection.count()).toBe(0);
  });
});
