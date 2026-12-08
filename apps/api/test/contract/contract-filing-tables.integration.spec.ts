import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MIGRATOR_URL =
  process.env.TEST_MIGRATOR_DATABASE_URL ??
  'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = 'sgx_test_contract_' + randomUUID().slice(0, 8);
const API_ROOT = path.resolve(__dirname, '../..');
const OPERATOR_ID = '11111111-1111-4111-8111-111111111196';
const PROJECT_ID = '33333333-3333-4333-8333-333333333196';
const CONTRACT_TABLES =
  "'contracts', 'contract_parameter_configs', 'contract_parameter_revisions', 'contract_housing_filing_logs', 'contract_police_filing_logs', 'contract_lifecycle_logs'";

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
let activeContractId = '';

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

const configData = (
  overrides: Partial<Prisma.ContractParameterConfigUncheckedCreateInput> = {},
): Prisma.ContractParameterConfigUncheckedCreateInput => ({
  projectId: PROJECT_ID,
  lessorName: '测试-勿用-出租方',
  entrustPartyId,
  leaseTermMonths: 12,
  paymentMethod: 'QUARTERLY',
  payAheadDays: 15,
  depositAmount: new Prisma.Decimal('1000.00'),
  overdueDailyRate: new Prisma.Decimal('0.0200'),
  terminationOverdueDays: 10,
  depositRefundDays: 7,
  roundPartialMonthUp: true,
  earnestAmount: new Prisma.Decimal('500.00'),
  ...overrides,
});

const lifecycleLogData = (
  overrides: Partial<Prisma.ContractLifecycleLogUncheckedCreateInput> = {},
): Prisma.ContractLifecycleLogUncheckedCreateInput => ({
  projectId: PROJECT_ID,
  contractId: activeContractId,
  action: 'CREATE',
  toStatus: 'ACTIVE',
  reason: '测试-勿用-创建合同',
  idempotencyKey: '测试-勿用-idem-196',
  actorId: OPERATOR_ID,
  actorNameMasked: '测试-勿用-操作人',
  occurredAt: new Date('2026-12-08T02:00:00.000Z'),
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
      code: '测试-勿用-P196',
      name: '测试-勿用-项目196',
      contractedAreaSqm: new Prisma.Decimal('1200.00'),
      handoverDate: new Date('2026-12-01T00:00:00.000Z'),
    },
  });
  const building = await client.building.create({
    data: { projectId: PROJECT_ID, code: '测试-勿用-B196', name: '测试-勿用-楼栋196', floorCount: 6, roomsPerFloor: 4 },
  });
  roomId = (
    await client.room.create({
      data: {
        projectId: PROJECT_ID,
        buildingId: building.id,
        roomNumber: '测试-勿用-19601',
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
      householdBlindIndex: '测试-勿用-hh-196',
    },
  });
  tenantId = (
    await client.tenant.create({
      data: {
        projectId: PROJECT_ID,
        householdId: household.id,
        archiveLabel: '测试-勿用-租客-196',
        nameCipher: '测试-勿用-姓名-cipher',
        nameBlindIndex: '测试-勿用-name-196',
        idCardCipher: '测试-勿用-证件-cipher',
        idCardBlindIndex: '测试-勿用-idcard-196',
        phoneCipher: '测试-勿用-手机-cipher',
        phoneBlindIndex: '测试-勿用-phone-196',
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
});

afterAll(async () => {
  await client?.$disconnect();
  if (admin) {
    await admin.$executeRawUnsafe('DROP SCHEMA IF EXISTS "' + SCHEMA_NAME + '" CASCADE');
    await admin.$disconnect();
  }
});

describe('RQ-006 合同主数据与备案留痕增量迁移真 PG 约束（§5.1 / §9.1 PR-3）', () => {
  it('迁移回放后六张表列类型、枚举、默认值、CHECK 与索引符合 Spec', async () => {
    const rows = await client.$queryRawUnsafe<ColumnRow[]>(
      "SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default FROM information_schema.columns WHERE table_schema = current_schema() AND table_name IN (" +
        CONTRACT_TABLES +
        ')',
    );
    const columns = new Map(rows.map((row) => [row.table_name + '.' + row.column_name, row]));
    const expectedColumns: Record<string, Partial<ColumnRow>> = {
      'contracts.tenant_ref_id': { data_type: 'uuid', is_nullable: 'NO' },
      'contracts.scan_file_id': { data_type: 'uuid', is_nullable: 'YES' },
      'contracts.monthly_rent': { data_type: 'numeric', is_nullable: 'NO' },
      'contracts.deposit_amount': { data_type: 'numeric', is_nullable: 'NO' },
      'contracts.overdue_daily_rate': { data_type: 'numeric', is_nullable: 'NO' },
      'contracts.sign_date': { data_type: 'date', is_nullable: 'NO' },
      'contracts.start_date': { data_type: 'date', is_nullable: 'NO' },
      'contracts.end_date': { data_type: 'date', is_nullable: 'NO' },
      'contracts.lease_mode': { udt_name: 'ContractLeaseMode' },
      'contracts.payment_method': { udt_name: 'ContractPaymentMethod' },
      'contracts.status': { udt_name: 'ContractStatus', column_default: "'ACTIVE'::\"ContractStatus\"" },
      'contracts.housing_filing_status': { udt_name: 'HousingFilingStatus' },
      'contracts.police_filing_status': { udt_name: 'PoliceFilingStatus', is_nullable: 'YES' },
      'contract_parameter_configs.deposit_amount': { data_type: 'numeric', is_nullable: 'NO' },
      'contract_parameter_configs.earnest_amount': { data_type: 'numeric', is_nullable: 'NO' },
      'contract_parameter_revisions.snapshot': { data_type: 'jsonb', is_nullable: 'NO' },
      'contract_parameter_revisions.occurred_at': { data_type: 'timestamp with time zone', is_nullable: 'NO' },
      'contract_housing_filing_logs.occurred_at': { data_type: 'timestamp with time zone', is_nullable: 'NO' },
      'contract_housing_filing_logs.to_status': { udt_name: 'HousingFilingStatus' },
      'contract_police_filing_logs.from_status': { udt_name: 'PoliceFilingStatus', is_nullable: 'YES' },
      'contract_lifecycle_logs.action': { udt_name: 'ContractLifecycleAction' },
      'contract_lifecycle_logs.idempotency_key': { data_type: 'text', is_nullable: 'NO' },
      'contract_lifecycle_logs.target_contract_id': { data_type: 'uuid', is_nullable: 'YES' },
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
        CONTRACT_TABLES +
        ')',
    );
    expect(checkRows.map((row) => row.name).sort()).toEqual(
      [
        'contract_parameter_configs_lease_term_months_positive_check',
        'contract_parameter_configs_deposit_amount_non_negative_check',
        'contract_parameter_configs_overdue_daily_rate_check',
        'contract_parameter_configs_earnest_amount_non_negative_check',
        'contract_parameter_configs_version_non_negative_check',
        'contract_parameter_revisions_version_positive_check',
        'contracts_lease_term_months_positive_check',
        'contracts_monthly_rent_non_negative_check',
        'contracts_unit_price_non_negative_check',
        'contracts_deposit_amount_non_negative_check',
        'contracts_overdue_daily_rate_non_negative_check',
        'contracts_pay_ahead_days_non_negative_check',
        'contracts_termination_overdue_days_positive_check',
        'contracts_deposit_refund_days_positive_check',
        'contracts_parameter_config_version_non_negative_check',
        'contracts_version_non_negative_check',
      ].sort(),
    );
    const fkRows = await client.$queryRawUnsafe<{ table_name: string; count: number }[]>(
      "SELECT t.relname AS table_name, COUNT(*)::int AS count FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid WHERE c.contype = 'f' AND t.relnamespace = current_schema()::regnamespace AND t.relname IN (" +
        CONTRACT_TABLES +
        ') GROUP BY t.relname',
    );
    expect(Object.fromEntries(fkRows.map((row) => [row.table_name, Number(row.count)]))).toEqual({
      contracts: 5,
      contract_parameter_configs: 2,
      contract_parameter_revisions: 1,
      contract_housing_filing_logs: 1,
      contract_police_filing_logs: 1,
      contract_lifecycle_logs: 1,
    });
    const indexRows = await client.$queryRawUnsafe<{ indexname: string; indexdef: string }[]>(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname IN ('contracts_contract_no_key', 'contracts_scan_file_id_key', 'contracts_project_id_status_housing_filing_status_idx', 'contracts_room_id_status_idx', 'contracts_active_room_id_key', 'contract_parameter_configs_project_id_key', 'contract_parameter_revisions_config_id_version_key', 'contract_housing_filing_logs_contract_id_occurred_at_idx', 'contract_police_filing_logs_contract_id_occurred_at_idx', 'contract_lifecycle_logs_contract_id_idempotency_key_key')",
    );
    expect(indexRows).toHaveLength(10);
    const indexes = new Map(indexRows.map((row) => [row.indexname, row.indexdef]));
    expect(indexes.get('contracts_active_room_id_key')).toContain('UNIQUE INDEX');
    expect(indexes.get('contracts_active_room_id_key')).toContain('WHERE');
    expect(indexes.get('contracts_active_room_id_key')).toContain('ACTIVE');
    expect(indexes.get('contracts_contract_no_key')).toContain('UNIQUE INDEX');
    expect(indexes.get('contracts_scan_file_id_key')).toContain('UNIQUE INDEX');
    expect(indexes.get('contract_parameter_revisions_config_id_version_key')).toContain('UNIQUE INDEX');
    expect(indexes.get('contract_lifecycle_logs_contract_id_idempotency_key_key')).toContain('UNIQUE INDEX');
    expect(indexes.get('contracts_project_id_status_housing_filing_status_idx')).toContain('housing_filing_status');
  });

  it('同房间 ACTIVE 合同部分唯一索引与配置、版本、幂等键、扫描件唯一约束真实生效', async () => {
    activeContractId = (await client.contract.create({ data: contractData('测试-勿用-HT-196-A') })).id;
    await expectPrismaError(client.contract.create({ data: contractData('测试-勿用-HT-196-B') }), 'P2002');
    await client.contract.create({ data: contractData('测试-勿用-HT-196-C', { status: 'TERMINATED' }) });
    await client.contract.create({ data: contractData('测试-勿用-HT-196-D', { status: 'RESCINDED' }) });
    const scanFileId = randomUUID();
    await client.contract.create({ data: contractData('测试-勿用-HT-196-E', { status: 'RENEWED', scanFileId }) });
    await expectPrismaError(
      client.contract.create({ data: contractData('测试-勿用-HT-196-F', { status: 'RENEWED', scanFileId }) }),
      'P2002',
    );
    const config = await client.contractParameterConfig.create({ data: configData() });
    await expectPrismaError(
      client.contractParameterConfig.create({ data: configData({ lessorName: '测试-勿用-出租方-重复' }) }),
      'P2002',
    );
    await client.contractParameterRevision.create({
      data: {
        configId: config.id,
        version: 1,
        snapshot: { depositAmount: '1000.00', earnestAmount: '500.00' },
        actorId: OPERATOR_ID,
        occurredAt: new Date('2026-12-08T02:00:00.000Z'),
      },
    });
    await expectPrismaError(
      client.contractParameterRevision.create({
        data: {
          configId: config.id,
          version: 1,
          snapshot: { depositAmount: '1000.00' },
          actorId: OPERATOR_ID,
          occurredAt: new Date('2026-12-08T03:00:00.000Z'),
        },
      }),
      'P2002',
    );
    await client.contractLifecycleLog.create({ data: lifecycleLogData() });
    await expectPrismaError(
      client.contractLifecycleLog.create({ data: lifecycleLogData({ occurredAt: new Date('2026-12-08T02:01:00.000Z') }) }),
      'P2002',
    );
    await client.contractHousingFilingLog.create({
      data: {
        projectId: PROJECT_ID,
        contractId: activeContractId,
        fromStatus: 'PENDING_ENTRY',
        toStatus: 'ENTERED',
        actorId: OPERATOR_ID,
        actorNameMasked: '测试-勿用-备案人',
        occurredAt: new Date('2026-12-08T04:00:00.000Z'),
      },
    });
    await client.contractPoliceFilingLog.create({
      data: {
        projectId: PROJECT_ID,
        contractId: activeContractId,
        toStatus: 'REGISTERED',
        actorId: OPERATOR_ID,
        actorNameMasked: '测试-勿用-备案人',
        occurredAt: new Date('2026-12-08T05:00:00.000Z'),
      },
    });
  });

  it('外键违约被拒、金额 CHECK 生效、父合同置空与删除级联清理留痕', async () => {
    await expectPrismaError(client.contract.create({ data: contractData('测试-勿用-HT-196-FK1', { projectId: randomUUID(), status: 'TERMINATED' }) }), 'P2003');
    await expectPrismaError(client.contract.create({ data: contractData('测试-勿用-HT-196-FK2', { roomId: randomUUID(), status: 'TERMINATED' }) }), 'P2003');
    await expectPrismaError(client.contract.create({ data: contractData('测试-勿用-HT-196-FK3', { tenantRefId: randomUUID(), status: 'TERMINATED' }) }), 'P2003');
    await expectPrismaError(client.contract.create({ data: contractData('测试-勿用-HT-196-FK4', { entrustPartyId: randomUUID(), status: 'TERMINATED' }) }), 'P2003');
    await expectPrismaError(client.contract.create({ data: contractData('测试-勿用-HT-196-FK5', { parentContractId: randomUUID(), status: 'TERMINATED' }) }), 'P2003');
    await expectPrismaError(
      client.contractHousingFilingLog.create({
        data: {
          projectId: PROJECT_ID,
          contractId: randomUUID(),
          fromStatus: 'PENDING_ENTRY',
          toStatus: 'ENTERED',
          actorId: OPERATOR_ID,
          actorNameMasked: '测试-勿用-备案人',
          occurredAt: new Date('2026-12-08T06:00:00.000Z'),
        },
      }),
      'P2003',
    );
    await expectPrismaError(
      client.contractLifecycleLog.create({ data: lifecycleLogData({ contractId: randomUUID(), idempotencyKey: '测试-勿用-idem-196-fk' }) }),
      'P2003',
    );
    await expect(
      client.contract.create({ data: contractData('测试-勿用-HT-196-NEG', { monthlyRent: new Prisma.Decimal('-1.00'), status: 'TERMINATED' }) }),
    ).rejects.toThrow(/contracts_monthly_rent_non_negative_check/);
    const parent = await client.contract.create({ data: contractData('测试-勿用-HT-196-P', { status: 'TERMINATED' }) });
    const child = await client.contract.create({
      data: contractData('测试-勿用-HT-196-CH', { status: 'TERMINATED', parentContractId: parent.id }),
    });
    await client.contract.delete({ where: { id: parent.id } });
    expect((await client.contract.findUniqueOrThrow({ where: { id: child.id } })).parentContractId).toBeNull();
    await client.contract.delete({ where: { id: activeContractId } });
    expect(await client.contractHousingFilingLog.count({ where: { contractId: activeContractId } })).toBe(0);
    expect(await client.contractPoliceFilingLog.count({ where: { contractId: activeContractId } })).toBe(0);
    expect(await client.contractLifecycleLog.count({ where: { contractId: activeContractId } })).toBe(0);
    await client.room.delete({ where: { id: roomId } });
    expect(await client.contract.count({ where: { roomId } })).toBe(0);
    await client.project.delete({ where: { id: PROJECT_ID } });
    expect(await client.contractParameterConfig.count({ where: { projectId: PROJECT_ID } })).toBe(0);
    expect(await client.contractParameterRevision.count()).toBe(0);
    expect(await client.contract.count({ where: { projectId: PROJECT_ID } })).toBe(0);
    expect(await client.contractHousingFilingLog.count()).toBe(0);
    expect(await client.contractPoliceFilingLog.count()).toBe(0);
    expect(await client.contractLifecycleLog.count()).toBe(0);
  });
});
