import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MIGRATOR_URL =
  process.env.TEST_MIGRATOR_DATABASE_URL ||
  'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = 'sgx_test_pricing_' + randomUUID().slice(0, 8);
const withSchema = (rawUrl: string, schema: string): string => {
  const url = new URL(rawUrl);
  url.searchParams.set('schema', schema);
  return url.toString();
};
const MIGRATOR_SCHEMA_URL = withSchema(MIGRATOR_URL, SCHEMA_NAME);
const OPERATOR_ID = '11111111-1111-4111-8111-111111111177';
const PROJECT_ID = '22222222-2222-4222-8222-222222222177';
const BUILDING_ID = '33333333-3333-4333-8333-333333333177';
const ROOM_ID = '44444444-4444-4444-8444-444444444177';
const MONEY_COLUMNS = [
  'pricing_rules.unit_price_min', 'pricing_rules.unit_price_max', 'pricing_rules.public_unit_price',
  'pricing_rules.assessed_rent', 'room_pricings.unit_price', 'room_pricings.monthly_rent',
  'room_pricings.applied_public_unit_price', 'room_pricings.applied_assessed_rent',
];
type ColumnRow = {
  table_name: string; column_name: string; data_type: string; numeric_precision: number | null;
  numeric_scale: number | null; column_default: string | null; is_nullable: string; udt_name: string;
};

describe('RQ-003 pricing_rules / room_pricings 真库 DDL 与约束验证（PostgreSQL 16）', () => {
  let client: PrismaClient;

  beforeAll(async () => {
    const bootstrap = new PrismaClient({ datasources: { db: { url: MIGRATOR_URL } } });
    await bootstrap.$connect();
    await bootstrap.$executeRawUnsafe('CREATE SCHEMA IF NOT EXISTS "' + SCHEMA_NAME + '"');
    await bootstrap.$executeRawUnsafe('GRANT ALL ON SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
    await bootstrap.$disconnect();
    execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env, DATABASE_URL: MIGRATOR_SCHEMA_URL },
      stdio: 'pipe',
    });
    client = new PrismaClient({ datasources: { db: { url: MIGRATOR_SCHEMA_URL } } });
    await client.$connect();
    await client.project.create({ data: { id: PROJECT_ID, code: '测试-勿用-P177', name: '测试-勿用-项目177', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-08') } });
    await client.building.create({ data: { id: BUILDING_ID, projectId: PROJECT_ID, code: '测试-勿用-B177', name: '测试-勿用-楼栋177', floorCount: 3, roomsPerFloor: 10 } });
    await client.room.create({ data: { id: ROOM_ID, projectId: PROJECT_ID, buildingId: BUILDING_ID, roomNumber: '测试-勿用-R177', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '60.00' } });
  });

  afterAll(async () => {
    if (!client) return;
    await client.$executeRawUnsafe('DROP SCHEMA IF EXISTS "' + SCHEMA_NAME + '" CASCADE');
    await client.$disconnect();
  });

  it('金额列应为 DECIMAL(14,2)、比率列 DECIMAL(14,4)，状态为枚举且无门店/城市/租户列', async () => {
    const rows = await client.$queryRawUnsafe<ColumnRow[]>(
      "SELECT table_name, column_name, data_type, numeric_precision, numeric_scale, column_default, is_nullable, udt_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name IN ('pricing_rules', 'room_pricings') ORDER BY table_name, ordinal_position",
    );
    const byKey = Object.fromEntries(rows.map((r) => [r.table_name + '.' + r.column_name, r]));
    for (const key of MONEY_COLUMNS) {
      expect(byKey[key]).toMatchObject({ data_type: 'numeric', numeric_precision: 14, numeric_scale: 2, is_nullable: 'YES' });
    }
    for (const key of ['pricing_rules.refined_rent_cap_ratio', 'room_pricings.applied_refined_cap_ratio']) {
      expect(byKey[key]).toMatchObject({ data_type: 'numeric', numeric_precision: 14, numeric_scale: 4, is_nullable: 'YES' });
    }
    for (const [key, udtName] of [['pricing_rules.scope_type', 'ScopeTier'], ['room_pricings.pricing_status', 'RoomPricingStatus']]) {
      expect(byKey[key]).toMatchObject({ udt_name: udtName, is_nullable: 'NO' });
    }
    expect(byKey['pricing_rules.layout_scope_key']).toMatchObject({ data_type: 'text', is_nullable: 'NO' });
    expect(byKey['pricing_rules.updated_by']).toMatchObject({ udt_name: 'uuid', is_nullable: 'NO' });
    expect(String(byKey['pricing_rules.rule_key'].column_default)).toContain('rent_price_cap');
    expect(String(byKey['pricing_rules.version'].column_default)).toContain('0');
    expect(String(byKey['room_pricings.pricing_status'].column_default)).toContain('UNPRICED');
    expect(byKey['room_pricings.priced_by'].is_nullable).toBe('YES');
    expect(byKey['room_pricings.priced_at'].is_nullable).toBe('YES');
    expect(byKey['room_pricings.created_at']).toBeUndefined();
    expect(rows.some((r) => /(?:^|_)(?:store|city|tenant|company)/.test(r.column_name))).toBe(false);
  });

  it('CHECK 约束应拒绝非正金额、倒挂区间与越界精装比率', async () => {
    const ruleBase = { projectId: randomUUID(), scopeType: 'PROJECT' as const, scopeId: randomUUID(), layoutScopeKey: 'ALL', updatedBy: randomUUID() };
    const invalidRules: Array<[Record<string, string>, string]> = [
      [{ unitPriceMin: '-0.01' }, 'pricing_rules_unit_price_min_positive_check'],
      [{ unitPriceMax: '0.00' }, 'pricing_rules_unit_price_max_positive_check'],
      [{ publicUnitPrice: '0.00' }, 'pricing_rules_public_unit_price_positive_check'],
      [{ assessedRent: '0.00' }, 'pricing_rules_assessed_rent_positive_check'],
      [{ unitPriceMin: '18.00', unitPriceMax: '16.00' }, 'pricing_rules_unit_price_range_check'],
      [{ refinedRentCapRatio: '0.0000' }, 'pricing_rules_refined_rent_cap_ratio_range_check'],
      [{ refinedRentCapRatio: '1.0001' }, 'pricing_rules_refined_rent_cap_ratio_range_check'],
    ];
    for (const [fields, constraint] of invalidRules) {
      await expect(client.pricingRule.create({ data: { ...ruleBase, ...fields } })).rejects.toThrow(constraint);
    }
    await expect(client.roomPricing.create({ data: { roomId: randomUUID(), projectId: randomUUID(), unitPrice: '0.00' } })).rejects.toThrow(
      'room_pricings_unit_price_positive_check',
    );
    await expect(client.roomPricing.create({ data: { roomId: randomUUID(), projectId: randomUUID(), monthlyRent: '-1.00' } })).rejects.toThrow(
      'room_pricings_monthly_rent_positive_check',
    );
  });

  it('唯一约束、三级外键应生效且合法行可写入', async () => {
    const rule = await client.pricingRule.create({
      data: {
        projectId: PROJECT_ID, scopeType: 'ROOM', scopeId: ROOM_ID, layoutScopeKey: 'ALL', unitPriceMin: '16.00',
        unitPriceMax: '18.00', publicUnitPrice: '17.00', assessedRent: '17.50', refinedRentCapRatio: '0.8000', updatedBy: OPERATOR_ID,
      },
    });
    expect(rule.unitPriceMin?.toFixed(2)).toBe('16.00');
    expect(rule.refinedRentCapRatio?.toFixed(4)).toBe('0.8000');
    expect(rule.version).toBe(0);
    await expect(
      client.pricingRule.create({ data: { projectId: PROJECT_ID, scopeType: 'ROOM', scopeId: ROOM_ID, layoutScopeKey: 'ALL', updatedBy: OPERATOR_ID } }),
    ).rejects.toThrow(/Unique constraint failed/);
    const pricing = await client.roomPricing.create({
      data: {
        roomId: ROOM_ID, projectId: PROJECT_ID, unitPrice: '17.00', monthlyRent: '1020.00', appliedPublicUnitPrice: '17.00',
        appliedAssessedRent: '17.50', appliedRefinedCapRatio: '0.8000', pricedBy: OPERATOR_ID, pricedAt: new Date('2026-12-08T02:00:00.000Z'),
      },
    });
    expect(pricing.pricingStatus).toBe('UNPRICED');
    expect(pricing.monthlyRent?.toFixed(2)).toBe('1020.00');
    await expect(client.roomPricing.create({ data: { roomId: ROOM_ID, projectId: PROJECT_ID } })).rejects.toThrow(/Unique constraint failed/);
    await expect(
      client.pricingRule.create({ data: { projectId: randomUUID(), scopeType: 'PROJECT', scopeId: randomUUID(), layoutScopeKey: 'ALL', updatedBy: OPERATOR_ID } }),
    ).rejects.toThrow(/pricing_rules_project_id_fkey/);
    await expect(client.roomPricing.create({ data: { roomId: randomUUID(), projectId: PROJECT_ID } })).rejects.toThrow(/room_pricings_room_id_fkey/);
  });

  it('数据库中应存在 8 条 CHECK、4 个索引与指向 projects/rooms 的 3 条外键', async () => {
    const checks = await client.$queryRawUnsafe<Array<{ conname: string }>>(
      "SELECT conname FROM pg_constraint WHERE contype = 'c' AND conrelid IN ('pricing_rules'::regclass, 'room_pricings'::regclass)",
    );
    expect(checks).toHaveLength(8);
    for (const name of [
      'pricing_rules_unit_price_min_positive_check', 'pricing_rules_unit_price_max_positive_check',
      'pricing_rules_public_unit_price_positive_check', 'pricing_rules_assessed_rent_positive_check',
      'pricing_rules_unit_price_range_check', 'pricing_rules_refined_rent_cap_ratio_range_check',
      'room_pricings_unit_price_positive_check', 'room_pricings_monthly_rent_positive_check',
    ]) expect(checks.map((c) => c.conname)).toContain(name);
    const indexes = await client.$queryRawUnsafe<Array<{ indexname: string; indexdef: string }>>(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() AND tablename IN ('pricing_rules', 'room_pricings')",
    );
    const indexDefs = Object.fromEntries(indexes.map((i) => [i.indexname, i.indexdef.replace(/"/g, '')]));
    for (const [name, fragment] of [
      ['pricing_rules_scope_rule_layout_key', 'UNIQUE INDEX'],
      ['pricing_rules_scope_rule_layout_key', '(project_id, scope_type, scope_id, rule_key, layout_scope_key)'],
      ['pricing_rules_project_id_rule_key_idx', '(project_id, rule_key)'],
      ['room_pricings_room_id_key', 'UNIQUE INDEX'],
      ['room_pricings_room_id_key', '(room_id)'],
      ['room_pricings_project_id_pricing_status_idx', '(project_id, pricing_status)'],
    ]) expect(indexDefs[name]).toContain(fragment);
    const fks = await client.$queryRawUnsafe<Array<{ conname: string; definition: string }>>(
      "SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE contype = 'f' AND conrelid IN ('pricing_rules'::regclass, 'room_pricings'::regclass) ORDER BY conname",
    );
    expect(fks.map((f) => f.conname)).toEqual(['pricing_rules_project_id_fkey', 'room_pricings_project_id_fkey', 'room_pricings_room_id_fkey']);
    const fkDefs = Object.fromEntries(fks.map((f) => [f.conname, f.definition]));
    expect(fkDefs['pricing_rules_project_id_fkey']).toContain('REFERENCES projects(id)');
    expect(fkDefs['room_pricings_project_id_fkey']).toContain('REFERENCES projects(id)');
    expect(fkDefs['room_pricings_room_id_fkey']).toContain('REFERENCES rooms(id)');
    for (const fk of fks) {
      expect(fk.definition).toContain('ON DELETE CASCADE');
      expect(fk.definition).toContain('ON UPDATE CASCADE');
    }
  });
});
