import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MIGRATOR_URL =
  process.env.TEST_MIGRATOR_DATABASE_URL ??
  'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = 'sgx_test_lifecycle_' + randomUUID().slice(0, 8);
const API_ROOT = path.resolve(__dirname, '../..');
const PROJECT_ID = '22222222-2222-4222-8222-222222222192';
const BUILDING_ID = '33333333-3333-4333-8333-333333333192';
const ROOM_ID = '44444444-4444-4444-8444-444444444192';
const ROOM_2_ID = '44444444-4444-4444-8444-444444444193';
const TENANT_HOUSEHOLD_ID = '55555555-5555-4555-8555-555555555192';
const TENANT_REF_ID = '66666666-6666-4666-8666-666666666192';
const OPERATOR_ID = '11111111-1111-4111-8111-111111111192';
const NEW_TABLES = [
  'room_status_histories',
  'room_earnest_deposits',
  'move_in_handovers',
  'move_in_handover_items',
  'room_exchange_chains',
  'checkout_trigger_records',
];
const NEW_TABLE_SQL_LIST = NEW_TABLES.map((table) => "'" + table + "'").join(', ');

const withSchema = (url: string, schema: string): string => {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', schema);
  return parsed.toString();
};

let admin: PrismaClient;
let client: PrismaClient;

interface ColumnRow {
  table_name: string;
  column_name: string;
  data_type: string;
  udt_name: string;
  is_nullable: string;
  column_default: string | null;
  numeric_precision: number | null;
  numeric_scale: number | null;
}
interface IndexRow {
  indexname: string;
  indexdef: string;
}
interface ConstraintRow {
  constraintname: string;
  constraintdef: string;
}
interface CountRow {
  count: number;
}

const expectKnownError = async (
  promise: Promise<unknown>,
  code: string,
  pick: (error: Prisma.PrismaClientKnownRequestError) => string | undefined,
): Promise<void> => {
  const caught = await promise.then(
    () => {
      expect.unreachable('预期数据库写入被拒绝，但实际成功');
      return null;
    },
    (error: unknown) => error,
  );
  expect(caught).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
  const knownError = caught as Prisma.PrismaClientKnownRequestError;
  expect(pick(knownError)).toBe(code);
};

const expectPgError = (promise: Promise<unknown>, sqlState: string): Promise<void> =>
  expectKnownError(promise, sqlState, (error) => (error.meta?.code as string | undefined) ?? error.code);

const expectPrismaError = (promise: Promise<unknown>, code: string): Promise<void> =>
  expectKnownError(promise, code, (error) => error.code);

const statusHistoryData = (roomId: string): Prisma.RoomStatusHistoryUncheckedCreateInput => ({
  projectId: PROJECT_ID,
  roomId,
  fromStatus: 'AVAILABLE',
  toStatus: 'OCCUPIED',
  eventType: 'MOVE_IN',
  actorType: 'INTERNAL_STAFF',
  actorId: OPERATOR_ID,
  actorNameMasked: '测试-勿用-张*',
  reason: '测试-勿用-入住',
  idempotencyKey: '测试-勿用-idem-' + randomUUID(),
  occurredAt: new Date('2026-12-08T02:00:00.000Z'),
});
const createStatusHistory = (roomId: string) =>
  client.roomStatusHistory.create({ data: statusHistoryData(roomId) });

const createDeposit = (
  roomId: string,
  status: 'HELD' | 'FORFEITED' | 'REFUNDED' | 'OFFSET' = 'HELD',
) =>
  client.roomEarnestDeposit.create({
    data: {
      projectId: PROJECT_ID,
      roomId,
      tenantRefId: TENANT_REF_ID,
      amount: new Prisma.Decimal('1000.00'),
      status,
      receivedAt: new Date('2026-12-08T02:10:00.000Z'),
    },
  });

const createExchangeChain = (
  targetRoomId: string,
  chainStatus: 'INITIATED' | 'APPROVED' | 'SETTLED' | 'CANCELLED' = 'INITIATED',
  serviceFee = '50.00',
) =>
  client.roomExchangeChain.create({
    data: {
      projectId: PROJECT_ID,
      sourceContractId: randomUUID(),
      sourceRoomId: ROOM_ID,
      targetRoomId,
      reasonCategory: 'HOUSE_ISSUE',
      houseIssueReason: '测试-勿用-房屋问题',
      serviceFee: new Prisma.Decimal(serviceFee),
      chainStatus,
    },
  });

const rawDepositInsert = (roomId: string) =>
  client.$executeRawUnsafe(
    'INSERT INTO "room_earnest_deposits" ("id", "project_id", "room_id", "tenant_ref_id", "amount", "status", "received_at") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 1000.00, $5::"EarnestDepositStatus", $6::timestamptz)',
    randomUUID(),
    PROJECT_ID,
    roomId,
    TENANT_REF_ID,
    'HELD',
    '2026-12-08T03:00:00.000Z',
  );

const rawExchangeChainInsert = (targetRoomId: string, serviceFee = '50.00') =>
  client.$executeRawUnsafe(
    'INSERT INTO "room_exchange_chains" ("id", "project_id", "source_contract_id", "source_room_id", "target_room_id", "reason_category", "house_issue_reason", "service_fee", "chain_status", "updated_at") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::"ExchangeReasonCategory", $7, $8::numeric, $9::"ExchangeChainStatus", $10::timestamptz)',
    randomUUID(),
    PROJECT_ID,
    randomUUID(),
    ROOM_ID,
    targetRoomId,
    'HOUSE_ISSUE',
    '测试-勿用-房屋问题',
    serviceFee,
    'INITIATED',
    '2026-12-08T04:00:00.000Z',
  );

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
    data: { id: PROJECT_ID, code: '测试-勿用-P192', name: '测试-勿用-项目192', contractedAreaSqm: new Prisma.Decimal('1000.00'), handoverDate: new Date('2026-12-01T00:00:00.000Z') },
  });
  await client.building.create({
    data: { id: BUILDING_ID, projectId: PROJECT_ID, code: '测试-勿用-B192', name: '测试-勿用-楼栋192', floorCount: 5, roomsPerFloor: 6 },
  });
  await client.room.create({
    data: { id: ROOM_ID, projectId: PROJECT_ID, buildingId: BUILDING_ID, roomNumber: '测试-勿用-R192', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: new Prisma.Decimal('60.00') },
  });
  await client.room.create({
    data: { id: ROOM_2_ID, projectId: PROJECT_ID, buildingId: BUILDING_ID, roomNumber: '测试-勿用-R192B', floor: 1, unitNo: 2, layoutType: 'THREE_BEDROOM', areaSqm: new Prisma.Decimal('80.00') },
  });
  await client.tenantHousehold.create({
    data: { id: TENANT_HOUSEHOLD_ID, projectId: PROJECT_ID, householdKeyCipher: '测试-勿用-户口簿-cipher', householdBlindIndex: '测试-勿用-hh-192' },
  });
  await client.tenant.create({
    data: {
      id: TENANT_REF_ID, projectId: PROJECT_ID, householdId: TENANT_HOUSEHOLD_ID, archiveLabel: '测试-勿用-租客-192',
      nameCipher: '测试-勿用-姓名-cipher', nameBlindIndex: '测试-勿用-name-192', idCardCipher: '测试-勿用-证件-cipher', idCardBlindIndex: '测试-勿用-idcard-192',
      phoneCipher: '测试-勿用-手机-cipher', phoneBlindIndex: '测试-勿用-phone-192', gender: 'FEMALE', birthDate: new Date('1990-01-01T00:00:00.000Z'), maritalStatus: 'UNMARRIED',
      workCity: '测试-勿用-城市', ownsHighTechZoneProperty: false, emergencyNameCipher: '测试-勿用-紧急姓名-cipher', emergencyPhoneCipher: '测试-勿用-紧急手机-cipher', emergencyRelation: '父母',
      stage: 'PENDING_INITIAL',
    },
  });
});

afterAll(async () => {
  await client?.$disconnect();
  if (admin) {
    await admin.$executeRawUnsafe('DROP SCHEMA IF EXISTS "' + SCHEMA_NAME + '" CASCADE');
    await admin.$disconnect();
  }
});

describe('RQ-004 房态全流程增量迁移真 PG 约束（§5.1 / §9.1 PR-3）', () => {
  it('迁移回放后 6 张表列类型、枚举、部分唯一索引、CHECK 与 10 条外键符合 Spec', async () => {
    const rows = await client.$queryRawUnsafe<ColumnRow[]>(
      'SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default, numeric_precision, numeric_scale FROM information_schema.columns WHERE table_schema = current_schema() AND table_name IN (' +
        NEW_TABLE_SQL_LIST +
        ')',
    );
    const columns = new Map(rows.map((row) => [row.table_name + '.' + row.column_name, row]));
    const columnExpectations: Array<[string, Record<string, unknown>]> = [
      ['room_status_histories.occurred_at', { data_type: 'timestamp with time zone', is_nullable: 'NO' }],
      ['room_status_histories.from_status', { udt_name: 'RoomStatus', is_nullable: 'NO' }],
      ['room_status_histories.to_status', { udt_name: 'RoomStatus', is_nullable: 'NO' }],
      ['room_status_histories.actor_type', { udt_name: 'ActorType', is_nullable: 'NO' }],
      ['room_earnest_deposits.amount', { data_type: 'numeric', numeric_precision: 14, numeric_scale: 2, is_nullable: 'NO' }],
      ['room_earnest_deposits.tenant_ref_id', { data_type: 'uuid', is_nullable: 'NO' }],
      ['room_earnest_deposits.status', { udt_name: 'EarnestDepositStatus' }],
      ['room_earnest_deposits.offset_mode', { udt_name: 'EarnestOffsetMode' }],
      ['room_earnest_deposits.version', { data_type: 'integer', is_nullable: 'NO', column_default: '0' }],
      ['move_in_handovers.signed_date', { data_type: 'date', is_nullable: 'NO' }],
      ['move_in_handovers.meter_reading', { data_type: 'numeric', numeric_precision: 14, numeric_scale: 2 }],
      ['move_in_handovers.door_lock_status', { udt_name: 'HandoverDoorLockStatus' }],
      ['move_in_handovers.attachment_file_id', { data_type: 'uuid', is_nullable: 'YES' }],
      ['move_in_handover_items.quantity', { data_type: 'integer' }],
      ['move_in_handover_items.category', { udt_name: 'FurnitureCategory' }],
      ['move_in_handover_items.condition', { udt_name: 'HandoverItemCondition' }],
      ['room_exchange_chains.service_fee', { data_type: 'numeric', numeric_precision: 14, numeric_scale: 2, is_nullable: 'NO', column_default: '0' }],
      ['room_exchange_chains.chain_status', { udt_name: 'ExchangeChainStatus' }],
      ['room_exchange_chains.reason_category', { udt_name: 'ExchangeReasonCategory' }],
      ['room_exchange_chains.version', { data_type: 'integer', column_default: '0' }],
      ['checkout_trigger_records.apply_date', { data_type: 'date', is_nullable: 'NO' }],
      ['checkout_trigger_records.expected_date', { data_type: 'date', is_nullable: 'NO' }],
      ['checkout_trigger_records.settlement_branch', { udt_name: 'CheckoutSettlementBranch' }],
      ['checkout_trigger_records.triggered_by_actor_type', { udt_name: 'ActorType' }],
    ];
    for (const [key, expected] of columnExpectations) expect(columns.get(key)).toMatchObject(expected);
    const columnNames = rows.map((row) => row.column_name);
    for (const forbidden of ['tenant_id', 'store_id', 'city_id', 'company_id', 'organization_id']) {
      expect(columnNames).not.toContain(forbidden);
    }
    for (const plaintext of ['id_card_no', 'phone_number', 'real_name']) {
      expect(columnNames).not.toContain(plaintext);
    }
    const indexes = await client.$queryRawUnsafe<IndexRow[]>(
      'SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() AND tablename IN (' +
        NEW_TABLE_SQL_LIST +
        ')',
    );
    const indexByName = new Map(indexes.map((index) => [index.indexname, index.indexdef]));
    const partialIndexes: Array<[string, string]> = [
      ['room_earnest_deposits_room_id_held_key', "'HELD'"],
      ['room_exchange_chains_target_room_id_active_key', "'INITIATED'"],
    ];
    for (const [name, token] of partialIndexes) {
      expect(indexByName.get(name)).toContain('WHERE');
      expect(indexByName.get(name)).toContain(token);
    }
    for (const name of [
      'room_status_histories_room_id_idempotency_key_key',
      'room_earnest_deposits_offset_contract_id_key',
      'move_in_handovers_contract_id_key',
      'move_in_handovers_attachment_file_id_key',
      'room_exchange_chains_source_contract_id_key',
      'room_exchange_chains_target_contract_id_key',
      'room_exchange_chains_evidence_file_id_key',
      'checkout_trigger_records_contract_id_key',
    ]) {
      expect(indexByName.get(name)).toContain('UNIQUE INDEX');
    }
    for (const name of [
      'room_status_histories_project_id_room_id_occurred_at_idx',
      'room_earnest_deposits_project_id_room_id_status_idx',
      'move_in_handover_items_handover_id_idx',
      'room_exchange_chains_project_id_chain_status_idx',
      'checkout_trigger_records_project_id_room_id_idx',
    ]) {
      expect(indexByName.get(name)).toBeDefined();
    }
    const foreignKeys = await client.$queryRawUnsafe<CountRow[]>(
      "SELECT COUNT(*)::int AS count FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid WHERE c.contype = 'f' AND t.relnamespace = current_schema()::regnamespace AND t.relname IN (" +
        NEW_TABLE_SQL_LIST +
        ')',
    );
    expect(foreignKeys[0]?.count).toBe(10);
    const fileForeignKeys = await client.$queryRawUnsafe<CountRow[]>(
      "SELECT COUNT(*)::int AS count FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid WHERE c.contype = 'f' AND t.relnamespace = current_schema()::regnamespace AND t.relname IN (" +
        NEW_TABLE_SQL_LIST +
        ") AND c.confrelid = (SELECT oid FROM pg_class WHERE relname = 'file_assets' AND relnamespace = current_schema()::regnamespace)",
    );
    expect(fileForeignKeys[0]?.count).toBe(0);
    const checks = await client.$queryRawUnsafe<ConstraintRow[]>(
      "SELECT c.conname AS constraintname, pg_get_constraintdef(c.oid) AS constraintdef FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid WHERE c.contype = 'c' AND t.relnamespace = current_schema()::regnamespace AND t.relname = 'room_exchange_chains'",
    );
    expect(checks).toHaveLength(1);
    expect(checks[0]?.constraintname).toBe('room_exchange_chains_service_fee_non_negative_check');
    expect(checks[0]?.constraintdef).toMatch(/service_fee\s*>=\s*\(?0\)?(?:::\s*numeric)?/);
  });

  it('同一房间至多一笔 HELD 留房定金的部分唯一索引应真实生效', async () => {
    const first = await createDeposit(ROOM_ID, 'HELD');
    expect(first.status).toBe('HELD');
    await expectPgError(rawDepositInsert(ROOM_ID), '23505');
    expect(await client.roomEarnestDeposit.count({ where: { roomId: ROOM_ID, status: 'HELD' } })).toBe(1);
    await client.roomEarnestDeposit.update({ where: { id: first.id }, data: { status: 'FORFEITED' } });
    const second = await createDeposit(ROOM_ID, 'HELD');
    expect(second.status).toBe('HELD');
    expect(await client.roomEarnestDeposit.count({ where: { roomId: ROOM_ID, status: 'HELD' } })).toBe(1);
  });

  it('换房链目标房间部分唯一索引与 service_fee 非负 CHECK 应真实生效', async () => {
    const first = await createExchangeChain(ROOM_2_ID, 'INITIATED');
    expect(first.chainStatus).toBe('INITIATED');
    await expectPgError(rawExchangeChainInsert(ROOM_2_ID), '23505');
    await client.roomExchangeChain.update({ where: { id: first.id }, data: { chainStatus: 'SETTLED' } });
    const second = await createExchangeChain(ROOM_2_ID, 'INITIATED');
    expect(second.chainStatus).toBe('INITIATED');
    await expectPgError(rawExchangeChainInsert(randomUUID(), '-1.00'), '23514');
  });

  it('外键违约应被拒且删除房间级联清理房态历史、定金与交接单', async () => {
    await expectPrismaError(createStatusHistory(randomUUID()), 'P2003');
    await expectPrismaError(
      client.roomEarnestDeposit.create({
        data: {
          projectId: PROJECT_ID,
          roomId: ROOM_ID,
          tenantRefId: randomUUID(),
          amount: new Prisma.Decimal('500.00'),
          status: 'REFUNDED',
          receivedAt: new Date('2026-12-08T02:20:00.000Z'),
        },
      }),
      'P2003',
    );
    await expectPrismaError(
      client.moveInHandoverItem.create({
        data: {
          handoverId: randomUUID(),
          name: '测试-勿用-茶几',
          category: 'FURNITURE',
          quantity: 1,
          condition: 'INTACT',
        },
      }),
      'P2003',
    );
    const handover = await client.moveInHandover.create({
      data: {
        projectId: PROJECT_ID,
        contractId: randomUUID(),
        roomId: ROOM_2_ID,
        signedDate: new Date('2026-12-08T00:00:00.000Z'),
        meterReading: new Prisma.Decimal('120.00'),
        doorLockStatus: 'PROVISIONED',
        signerId: OPERATOR_ID,
        signerNameMasked: '测试-勿用-李*',
        signedAt: new Date('2026-12-08T02:30:00.000Z'),
      },
    });
    await client.moveInHandoverItem.create({
      data: {
        handoverId: handover.id,
        name: '测试-勿用-沙发',
        category: 'FURNITURE',
        quantity: 1,
        condition: 'INTACT',
      },
    });
    await createStatusHistory(ROOM_2_ID);
    await createDeposit(ROOM_2_ID, 'HELD');
    await client.room.delete({ where: { id: ROOM_2_ID } });
    expect(await client.moveInHandover.count({ where: { roomId: ROOM_2_ID } })).toBe(0);
    expect(await client.moveInHandoverItem.count({ where: { handoverId: handover.id } })).toBe(0);
    expect(await client.roomStatusHistory.count({ where: { roomId: ROOM_2_ID } })).toBe(0);
    expect(await client.roomEarnestDeposit.count({ where: { roomId: ROOM_2_ID } })).toBe(0);
    expect(await client.project.count({ where: { id: PROJECT_ID } })).toBe(1);
  });
});
