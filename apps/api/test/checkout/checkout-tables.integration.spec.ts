import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MIGRATOR_URL =
  process.env.TEST_MIGRATOR_DATABASE_URL ??
  'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = 'sgx_test_checkout_' + randomUUID().slice(0, 8);
const API_ROOT = path.resolve(__dirname, '../..');
const OPERATOR_ID = '11111111-1111-4111-8111-111111111204';
const PROJECT_ID = '44444444-4444-4444-8444-444444444204';
const CHECKOUT_TABLES = [
  'checkout_orders',
  'checkout_inspections',
  'checkout_inspection_items',
  'checkout_settlements',
  'checkout_approval_nodes',
  'checkout_approval_logs',
  'checkout_refund_records',
];
const CHECKOUT_TABLES_SQL = CHECKOUT_TABLES.map((table) => "'" + table + "'").join(', ');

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

const contractData = (contractNo: string, status: 'ACTIVE' | 'TERMINATED'): Prisma.ContractUncheckedCreateInput => ({
  contractNo, projectId: PROJECT_ID, roomId, tenantRefId: tenantId, entrustPartyId,
  leaseMode: 'INDIVIDUAL', lessorNameSnapshot: '测试-勿用-出租方',
  signDate: new Date('2026-12-08T00:00:00.000Z'), startDate: new Date('2026-12-09T00:00:00.000Z'),
  endDate: new Date('2027-12-08T00:00:00.000Z'), leaseTermMonths: 12, paymentMethod: 'QUARTERLY',
  payAheadDays: 15, terminationOverdueDays: 10, depositRefundDays: 7, roundPartialMonthUp: true,
  monthlyRent: new Prisma.Decimal('3000.00'), depositAmount: new Prisma.Decimal('1000.00'),
  overdueDailyRate: new Prisma.Decimal('0.0200'), parameterConfigVersion: 1, status,
});

const checkoutOrderData = (
  checkoutNo: string,
  contractId: string,
  overrides: Partial<Prisma.CheckoutOrderUncheckedCreateInput> = {},
): Prisma.CheckoutOrderUncheckedCreateInput => ({
  checkoutNo, projectId: PROJECT_ID, roomId, contractId, checkoutType: 'NORMAL',
  applyDate: new Date('2026-12-08T00:00:00.000Z'), expectedDate: new Date('2026-12-20T00:00:00.000Z'),
  noticeDays: 30, earlyTermination: false, amountPendingConfirm: false, ...overrides,
});

const inspectionData = (
  checkoutId: string,
  version: number,
  overrides: Partial<Prisma.CheckoutInspectionUncheckedCreateInput> = {},
): Prisma.CheckoutInspectionUncheckedCreateInput => ({
  projectId: PROJECT_ID, checkoutId, inspectionVersion: version,
  inspectedDate: new Date('2026-12-08T00:00:00.000Z'), meterReading: new Prisma.Decimal('12.50'),
  isLatest: true, inspectorId: OPERATOR_ID, inspectorNameMasked: '测试-勿用-验房人',
  confirmedAt: new Date('2026-12-08T02:00:00.000Z'), idempotencyKey: '测试-勿用-idem-insp-' + version, ...overrides,
});

const itemData = (
  inspectionId: string,
  overrides: Partial<Prisma.CheckoutInspectionItemUncheckedCreateInput> = {},
): Prisma.CheckoutInspectionItemUncheckedCreateInput => ({
  inspectionId, itemName: '测试-勿用-空调', isIntact: true, damageAmount: new Prisma.Decimal('0.00'), ...overrides,
});

const settlementData = (
  checkoutId: string,
  overrides: Partial<Prisma.CheckoutSettlementUncheckedCreateInput> = {},
): Prisma.CheckoutSettlementUncheckedCreateInput => ({
  projectId: PROJECT_ID, checkoutId, inspectionVersion: 1,
  depositAmount: new Prisma.Decimal('1000.00'), unpaidRentFee: new Prisma.Decimal('0.00'),
  overdueFee: new Prisma.Decimal('0.00'), cleaningFee: new Prisma.Decimal('445.00'),
  damageFee: new Prisma.Decimal('0.00'), deductionTotal: new Prisma.Decimal('445.00'),
  electricBalance: new Prisma.Decimal('0.00'), unearnedRentRefund: new Prisma.Decimal('0.00'),
  refundableAmount: new Prisma.Decimal('555.00'), supplementAmount: new Prisma.Decimal('0.00'), ...overrides,
});

const approvalNodeData = (checkoutId: string, nodeOrder: number): Prisma.CheckoutApprovalNodeUncheckedCreateInput => ({
  projectId: PROJECT_ID, checkoutId, nodeOrder, roleCode: 'LEASING',
});

const approvalLogData = (
  checkoutId: string,
  idempotencyKey: string,
): Prisma.CheckoutApprovalLogUncheckedCreateInput => ({
  projectId: PROJECT_ID, checkoutId, nodeOrder: 1, action: 'APPROVE', actorId: OPERATOR_ID,
  actorNameMasked: '测试-勿用-审批人', comment: '测试-勿用-同意', idempotencyKey,
  occurredAt: new Date('2026-12-08T03:00:00.000Z'),
});

const refundData = (checkoutId: string, idempotencyKey: string): Prisma.CheckoutRefundRecordUncheckedCreateInput => ({
  projectId: PROJECT_ID, checkoutId, refundMode: 'ORIGINAL_ACCOUNT',
  refundAmount: new Prisma.Decimal('555.00'), transferDepositAmount: new Prisma.Decimal('0.00'),
  transferRentAmount: new Prisma.Decimal('0.00'), actualCollectAmount: new Prisma.Decimal('0.00'),
  originalAccountSnapshot: '测试-勿用-原账户快照', operatorId: OPERATOR_ID,
  operatorNameMasked: '测试-勿用-退款人', refundedAt: new Date('2026-12-08T04:00:00.000Z'), idempotencyKey,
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
      id: PROJECT_ID, code: '测试-勿用-P204', name: '测试-勿用-项目204',
      contractedAreaSqm: new Prisma.Decimal('1200.00'), handoverDate: new Date('2026-12-01T00:00:00.000Z'),
    },
  });
  const building = await client.building.create({
    data: { projectId: PROJECT_ID, code: '测试-勿用-B204', name: '测试-勿用-楼栋204', floorCount: 6, roomsPerFloor: 4 },
  });
  roomId = (
    await client.room.create({
      data: {
        projectId: PROJECT_ID, buildingId: building.id, roomNumber: '测试-勿用-20401',
        floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: new Prisma.Decimal('89.00'),
      },
    })
  ).id;
  const household = await client.tenantHousehold.create({
    data: { projectId: PROJECT_ID, householdKeyCipher: '测试-勿用-户口簿-cipher', householdBlindIndex: '测试-勿用-hh-204' },
  });
  tenantId = (
    await client.tenant.create({
      data: {
        projectId: PROJECT_ID, householdId: household.id, archiveLabel: '测试-勿用-租客-204',
        nameCipher: '测试-勿用-姓名-cipher', nameBlindIndex: '测试-勿用-name-204',
        idCardCipher: '测试-勿用-证件-cipher', idCardBlindIndex: '测试-勿用-idcard-204',
        phoneCipher: '测试-勿用-手机-cipher', phoneBlindIndex: '测试-勿用-phone-204',
        gender: 'FEMALE', birthDate: new Date('1990-01-01T00:00:00.000Z'), maritalStatus: 'UNMARRIED',
        workCity: '测试-勿用-城市', ownsHighTechZoneProperty: false,
        emergencyNameCipher: '测试-勿用-紧急姓名-cipher', emergencyPhoneCipher: '测试-勿用-紧急手机-cipher',
        emergencyRelation: '父母', stage: 'PENDING_INITIAL',
      },
    })
  ).id;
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

describe('RQ-011 退租结算七表增量迁移真 PG 约束（§5.1 / §9.1 PR-3）', () => {
  it('迁移回放后七张表列类型、枚举、默认值、CHECK、外键与索引符合 Spec', async () => {
    const rows = await client.$queryRawUnsafe<ColumnRow[]>(
      'SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default ' +
        'FROM information_schema.columns WHERE table_schema = current_schema() AND table_name IN (' +
        CHECKOUT_TABLES_SQL + ')',
    );
    const columns = new Map(rows.map((row) => [row.table_name + '.' + row.column_name, row]));
    const expectedColumns: Record<string, Partial<ColumnRow>> = {
      'checkout_orders.contract_id': { data_type: 'uuid', is_nullable: 'NO' },
      'checkout_orders.trigger_record_id': { data_type: 'uuid', is_nullable: 'YES' },
      'checkout_orders.apply_date': { data_type: 'date', is_nullable: 'NO' },
      'checkout_orders.status': { udt_name: 'CheckoutOrderStatus', column_default: "'APPLIED'::\"CheckoutOrderStatus\"" },
      'checkout_orders.version': { data_type: 'integer', column_default: '0' },
      'checkout_inspections.meter_reading': { data_type: 'numeric', is_nullable: 'NO' },
      'checkout_inspections.confirmed_at': { data_type: 'timestamp with time zone', is_nullable: 'NO' },
      'checkout_inspection_items.evidence_file_id': { data_type: 'uuid', is_nullable: 'YES' },
      'checkout_settlements.exchange_service_fee': { data_type: 'numeric', column_default: '0.00' },
      'checkout_approval_nodes.role_code': { udt_name: 'InternalRoleCode' },
      'checkout_approval_nodes.status': { udt_name: 'CheckoutApprovalStatus' },
      'checkout_approval_logs.occurred_at': { data_type: 'timestamp with time zone', is_nullable: 'NO' },
      'checkout_refund_records.refund_mode': { udt_name: 'CheckoutRefundMode' },
    };
    for (const [key, expected] of Object.entries(expectedColumns)) expect(columns.get(key), key).toMatchObject(expected);
    const columnNames = rows.map((row) => row.column_name);
    for (const forbidden of ['tenant_id', 'store_id', 'city_id', 'company_id', 'organization_id']) {
      expect(columnNames).not.toContain(forbidden);
    }
    const checkRows = await client.$queryRawUnsafe<{ name: string }[]>(
      "SELECT c.conname AS name FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid " +
        "WHERE c.contype = 'c' AND t.relnamespace = current_schema()::regnamespace AND t.relname IN (" +
        CHECKOUT_TABLES_SQL + ')',
    );
    expect(checkRows.map((row) => row.name).sort()).toEqual(['checkout_settlements_exchange_service_fee_zero_check']);
    const fkRows = await client.$queryRawUnsafe<{ table_name: string; count: number }[]>(
      "SELECT t.relname AS table_name, COUNT(*)::int AS count FROM pg_constraint c " +
        "JOIN pg_class t ON t.oid = c.conrelid WHERE c.contype = 'f' AND t.relnamespace = current_schema()::regnamespace " +
        'AND t.relname IN (' + CHECKOUT_TABLES_SQL + ') GROUP BY t.relname',
    );
    expect(Object.fromEntries(fkRows.map((row) => [row.table_name, Number(row.count)]))).toEqual({
      checkout_orders: 4, checkout_inspections: 1, checkout_inspection_items: 2, checkout_settlements: 1,
      checkout_approval_nodes: 1, checkout_approval_logs: 1, checkout_refund_records: 1,
    });
    const uniqueIndexes = [
      'checkout_orders_checkout_no_key',
      'checkout_orders_contract_id_key',
      'checkout_inspections_checkout_id_inspection_version_key',
      'checkout_inspections_checkout_id_idempotency_key_key',
      'checkout_inspection_items_evidence_file_id_key',
      'checkout_settlements_checkout_id_key',
      'checkout_approval_nodes_checkout_id_node_order_key',
      'checkout_approval_logs_checkout_id_idempotency_key_key',
      'checkout_refund_records_checkout_id_key',
      'checkout_refund_records_idempotency_key_key',
    ];
    const expectedIndexes = [...uniqueIndexes, 'checkout_orders_project_id_status_idx'];
    const indexRows = await client.$queryRawUnsafe<{ indexname: string; indexdef: string }[]>(
      'SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname IN (' +
        expectedIndexes.map((name) => "'" + name + "'").join(', ') + ')',
    );
    expect(indexRows).toHaveLength(11);
    const indexes = new Map(indexRows.map((row) => [row.indexname, row.indexdef]));
    for (const uniqueIndex of uniqueIndexes) expect(indexes.get(uniqueIndex), uniqueIndex).toContain('UNIQUE INDEX');
    expect(indexes.get('checkout_orders_project_id_status_idx')).toContain('(project_id, status)');
  });

  it('唯一约束真实生效：一合同一退租单、一单一结算/退款、验房版本与幂等键唯一', async () => {
    const contractA = await client.contract.create({ data: contractData('测试-勿用-204-CT-A', 'ACTIVE') });
    const contractB = await client.contract.create({ data: contractData('测试-勿用-204-CT-B', 'TERMINATED') });
    const orderA = await client.checkoutOrder.create({ data: checkoutOrderData('测试-勿用-204-CK-A', contractA.id) });
    const orderB = await client.checkoutOrder.create({ data: checkoutOrderData('测试-勿用-204-CK-B', contractB.id) });
    await expectPrismaError(
      client.checkoutOrder.create({ data: checkoutOrderData('测试-勿用-204-CK-A2', contractA.id) }),
      'P2002',
    );
    await client.checkoutInspection.create({ data: inspectionData(orderA.id, 1) });
    await expectPrismaError(client.checkoutInspection.create({ data: inspectionData(orderA.id, 1) }), 'P2002');
    await client.checkoutInspection.create({ data: inspectionData(orderA.id, 2) });
    await expectPrismaError(
      client.checkoutInspection.create({ data: inspectionData(orderA.id, 3, { idempotencyKey: '测试-勿用-idem-insp-1' }) }),
      'P2002',
    );
    const inspection = await client.checkoutInspection.findFirstOrThrow({ where: { checkoutId: orderA.id, inspectionVersion: 1 } });
    const evidenceFileId = randomUUID();
    await client.checkoutInspectionItem.create({ data: itemData(inspection.id, { evidenceFileId }) });
    await expectPrismaError(
      client.checkoutInspectionItem.create({ data: itemData(inspection.id, { evidenceFileId }) }),
      'P2002',
    );
    await client.checkoutSettlement.create({ data: settlementData(orderA.id) });
    await expectPrismaError(client.checkoutSettlement.create({ data: settlementData(orderA.id) }), 'P2002');
    await client.checkoutApprovalNode.create({ data: approvalNodeData(orderA.id, 1) });
    await expectPrismaError(client.checkoutApprovalNode.create({ data: approvalNodeData(orderA.id, 1) }), 'P2002');
    await client.checkoutApprovalLog.create({ data: approvalLogData(orderA.id, '测试-勿用-204-idem-node-A') });
    await expectPrismaError(
      client.checkoutApprovalLog.create({ data: approvalLogData(orderA.id, '测试-勿用-204-idem-node-A') }),
      'P2002',
    );
    await client.checkoutRefundRecord.create({ data: refundData(orderB.id, '测试-勿用-204-idem-refund-B') });
    await expectPrismaError(
      client.checkoutRefundRecord.create({ data: refundData(orderB.id, '测试-勿用-204-idem-refund-B2') }),
      'P2002',
    );
    await expectPrismaError(
      client.checkoutRefundRecord.create({ data: refundData(orderA.id, '测试-勿用-204-idem-refund-B') }),
      'P2002',
    );
  });

  it('外键违约被拒、交换服务费 CHECK 生效、触发记录置空与删除级联清理', async () => {
    const contractC = await client.contract.create({ data: contractData('测试-勿用-204-CT-C', 'TERMINATED') });
    const orderC = await client.checkoutOrder.create({ data: checkoutOrderData('测试-勿用-204-CK-C', contractC.id) });
    const inspectionC = await client.checkoutInspection.create({ data: inspectionData(orderC.id, 1) });
    const contractF = await client.contract.create({ data: contractData('测试-勿用-204-CT-F', 'TERMINATED') });
    const fkCases: Array<() => Promise<unknown>> = [
      () => client.checkoutOrder.create({ data: checkoutOrderData('测试-勿用-204-FK1', randomUUID()) }),
      () => client.checkoutOrder.create({ data: checkoutOrderData('测试-勿用-204-FK2', contractF.id, { projectId: randomUUID() }) }),
      () => client.checkoutOrder.create({ data: checkoutOrderData('测试-勿用-204-FK3', contractF.id, { roomId: randomUUID() }) }),
      () => client.checkoutOrder.create({ data: checkoutOrderData('测试-勿用-204-FK4', contractF.id, { triggerRecordId: randomUUID() }) }),
      () => client.checkoutInspection.create({ data: inspectionData(randomUUID(), 1) }),
      () => client.checkoutInspectionItem.create({ data: itemData(randomUUID()) }),
      () => client.checkoutInspectionItem.create({ data: itemData(inspectionC.id, { handoverItemId: randomUUID() }) }),
      () => client.checkoutSettlement.create({ data: settlementData(randomUUID()) }),
      () => client.checkoutApprovalNode.create({ data: approvalNodeData(randomUUID(), 1) }),
      () => client.checkoutApprovalLog.create({ data: approvalLogData(randomUUID(), '测试-勿用-204-idem-fk') }),
      () => client.checkoutRefundRecord.create({ data: refundData(randomUUID(), '测试-勿用-204-idem-fk-r') }),
    ];
    for (const write of fkCases) await expectPrismaError(write(), 'P2003');
    await expect(
      client.checkoutSettlement.create({
        data: settlementData(orderC.id, { exchangeServiceFee: new Prisma.Decimal('1.00') }),
      }),
    ).rejects.toThrow(/checkout_settlements_exchange_service_fee_zero_check/);
    const trigger = await client.checkoutTriggerRecord.create({
      data: {
        projectId: PROJECT_ID, contractId: randomUUID(), roomId,
        applyDate: new Date('2026-12-08T00:00:00.000Z'), expectedDate: new Date('2026-12-20T00:00:00.000Z'),
        noticeDays: 30, earlyTermination: false, settlementBranch: 'CONTRACT_EXPIRY',
        amountPendingConfirm: false, triggeredByActorType: 'INTERNAL_STAFF', triggeredByActorId: OPERATOR_ID,
      },
    });
    const contractD = await client.contract.create({ data: contractData('测试-勿用-204-CT-D', 'TERMINATED') });
    const orderD = await client.checkoutOrder.create({
      data: checkoutOrderData('测试-勿用-204-CK-D', contractD.id, { triggerRecordId: trigger.id }),
    });
    await client.checkoutTriggerRecord.delete({ where: { id: trigger.id } });
    expect((await client.checkoutOrder.findUniqueOrThrow({ where: { id: orderD.id } })).triggerRecordId).toBeNull();
    const contractE = await client.contract.create({ data: contractData('测试-勿用-204-CT-E', 'TERMINATED') });
    const orderE = await client.checkoutOrder.create({ data: checkoutOrderData('测试-勿用-204-CK-E', contractE.id) });
    const inspectionE = await client.checkoutInspection.create({ data: inspectionData(orderE.id, 1) });
    await client.checkoutInspectionItem.create({ data: itemData(inspectionE.id) });
    await client.checkoutSettlement.create({ data: settlementData(orderE.id) });
    await client.checkoutApprovalNode.create({ data: approvalNodeData(orderE.id, 1) });
    await client.checkoutApprovalLog.create({ data: approvalLogData(orderE.id, '测试-勿用-204-idem-node-E') });
    await client.checkoutRefundRecord.create({ data: refundData(orderE.id, '测试-勿用-204-idem-refund-E') });
    await client.checkoutOrder.delete({ where: { id: orderE.id } });
    expect(
      await Promise.all([
        client.checkoutInspection.count({ where: { checkoutId: orderE.id } }),
        client.checkoutInspectionItem.count({ where: { inspectionId: inspectionE.id } }),
        client.checkoutSettlement.count({ where: { checkoutId: orderE.id } }),
        client.checkoutApprovalNode.count({ where: { checkoutId: orderE.id } }),
        client.checkoutApprovalLog.count({ where: { checkoutId: orderE.id } }),
        client.checkoutRefundRecord.count({ where: { checkoutId: orderE.id } }),
      ]),
    ).toEqual([0, 0, 0, 0, 0, 0]);
    await client.room.delete({ where: { id: roomId } });
    expect(await client.checkoutOrder.count({ where: { roomId } })).toBe(0);
    await client.project.delete({ where: { id: PROJECT_ID } });
    expect(
      await Promise.all([
        client.checkoutOrder.count(),
        client.checkoutInspection.count(),
        client.checkoutInspectionItem.count(),
        client.checkoutSettlement.count(),
        client.checkoutApprovalNode.count(),
        client.checkoutApprovalLog.count(),
        client.checkoutRefundRecord.count(),
      ]),
    ).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });
});
