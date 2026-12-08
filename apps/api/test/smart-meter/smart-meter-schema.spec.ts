import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

const PRISMA_DIR = path.resolve(__dirname, '../../prisma');
const SCHEMA_PATH = path.join(PRISMA_DIR, 'schema.prisma');
const MIGRATION_SQL_PATH = path.join(PRISMA_DIR, 'migrations', '20261208090000_add_smart_meter_tables', 'migration.sql');

const stripComments = (src: string, prefix: string) =>
  src.split(/\r?\n/).map((l) => (l.includes(prefix) ? l.slice(0, l.indexOf(prefix)) : l)).join('\n');

const readChecked = (filePath: string): string => {
  expect(existsSync(filePath)).toBe(true);
  return readFileSync(filePath, 'utf8');
};

function extractBlock(source: string, headerPattern: RegExp): string {
  const match = headerPattern.exec(source);
  expect(match === null).toBe(false);
  if (!match) throw new Error(`Missing block for ${headerPattern.source}`);
  const openBrace = source.indexOf('{', match.index);
  for (let i = openBrace, depth = 0; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}' && --depth === 0) return source.slice(openBrace + 1, i);
  }
  throw new Error(`Unclosed block for ${headerPattern.source}`);
}

const METER_ENUMS: Record<string, string[]> = {
  MeterVendorCode: ['ZHIFANG_TECH', 'SIMULATED'],
  MeterGatewayMode: ['SIMULATED_STUB', 'REAL_GATEWAY'],
  MeterPowerState: ['ON', 'OFF'],
  MeterStatus: ['ACTIVE', 'MAINTENANCE', 'DECOMMISSIONED'],
  MeterTariffScopeType: ['PROJECT', 'BUILDING', 'ROOM'],
  MeterReadingSource: ['GATEWAY_SYNC', 'SIMULATED_STUB'],
  MeterPowerCommandType: ['CUT_OFF', 'RESTORE'],
  MeterPowerCommandReason: ['BALANCE_DEPLETED', 'RECHARGED', 'MANUAL'],
  MeterPowerCommandStatus: ['SUCCEEDED', 'FAILED'],
};

const METER_MODELS: Record<string, string> = {
  SmartMeter: 'smart_meters',
  MeterTariffRule: 'meter_tariff_rules',
  MeterReadingRecord: 'meter_reading_records',
  MeterRechargeRecord: 'meter_recharge_records',
  MeterPowerCommand: 'meter_power_commands',
};

describe('RQ-009 智能电表 5 表 Prisma Schema 与增量迁移校验', () => {
  it('DMMF 应包含智能电表 9 个枚举，且不存在智能水表枚举', () => {
    const enums = Object.fromEntries(Prisma.dmmf.datamodel.enums.map((e) => [e.name, e.values.map((v) => v.name)]));
    for (const [name, expected] of Object.entries(METER_ENUMS)) expect(enums[name]).toEqual(expected);
    expect(Object.keys(enums).filter((name) => /water/i.test(name))).toEqual([]);
  });

  it('DMMF 应定义 5 张智能电表新表、字段精度、唯一约束与外键', () => {
    const byName = Object.fromEntries(Prisma.dmmf.datamodel.models.map((m) => [m.name, m]));
    for (const [model, dbName] of Object.entries(METER_MODELS)) expect([model, byName[model]?.dbName]).toEqual([model, dbName]);
    const fields = (name: string) => Object.fromEntries(byName[name].fields.map((f) => [f.name, f]));

    const meter = fields('SmartMeter');
    expect(meter.roomId).toMatchObject({ isUnique: true, isRequired: true });
    expect(meter.meterNo).toMatchObject({ isUnique: true, isRequired: true });
    expect(meter.vendorCode).toMatchObject({ type: 'MeterVendorCode', isRequired: true });
    expect(meter.gatewayMode).toMatchObject({ type: 'MeterGatewayMode', isRequired: true });
    expect(meter.balanceYuan).toMatchObject({ type: 'Decimal', isRequired: true });
    expect(meter.lastReadingKwh).toMatchObject({ type: 'Decimal', isRequired: true });
    expect(meter.lastReadAt).toMatchObject({ isRequired: false });
    expect(meter.powerState).toMatchObject({ type: 'MeterPowerState', default: 'ON' });
    expect(meter.status).toMatchObject({ type: 'MeterStatus', default: 'ACTIVE' });
    expect(meter.version).toMatchObject({ type: 'Int', default: 0 });
    expect(meter.project.relationFromFields).toEqual(['projectId']);
    expect(meter.building.relationFromFields).toEqual(['buildingId']);
    expect(meter.room.relationFromFields).toEqual(['roomId']);
    // 单列 @unique 在 DMMF 中以 isUnique 表达，uniqueFields 仅承载复合唯一约束。
    expect(byName.SmartMeter.uniqueFields).toEqual([]);

    const tariff = fields('MeterTariffRule');
    expect(tariff.scopeType).toMatchObject({ type: 'MeterTariffScopeType', isRequired: true });
    expect(tariff.scopeId).toMatchObject({ type: 'String', isRequired: true });
    expect(tariff.utilityBasePrice).toMatchObject({ type: 'Decimal', isRequired: false });
    expect(tariff.markupPerKwh).toMatchObject({ type: 'Decimal', isRequired: false });
    expect(tariff.lowBalanceThreshold).toMatchObject({ type: 'Decimal', isRequired: false });
    expect(byName.MeterTariffRule.uniqueFields).toEqual([['projectId', 'scopeType', 'scopeId']]);

    const reading = fields('MeterReadingRecord');
    expect(reading.deltaKwh).toMatchObject({ type: 'Decimal', isRequired: true });
    expect(reading.effectiveUnitPrice).toMatchObject({ type: 'Decimal', isRequired: true });
    expect(reading.deductedAmount).toMatchObject({ type: 'Decimal', isRequired: true });
    expect(reading.source).toMatchObject({ type: 'MeterReadingSource', isRequired: true });
    expect(reading.meter.relationFromFields).toEqual(['meterId']);
    expect(byName.MeterReadingRecord.uniqueFields).toEqual([['meterId', 'idempotencyKey']]);

    const recharge = fields('MeterRechargeRecord');
    expect(recharge.tenantProfileId).toMatchObject({ isRequired: false });
    expect(recharge.operatorType).toMatchObject({ type: 'ActorType', isRequired: true });
    expect(recharge.meter.relationFromFields).toEqual(['meterId']);
    expect(byName.MeterRechargeRecord.uniqueFields).toEqual([['meterId', 'idempotencyKey']]);

    const command = fields('MeterPowerCommand');
    expect(command.commandType).toMatchObject({ type: 'MeterPowerCommandType', isRequired: true });
    expect(command.triggerReason).toMatchObject({ type: 'MeterPowerCommandReason', isRequired: true });
    expect(command.gatewayMode).toMatchObject({ type: 'MeterGatewayMode', isRequired: true });
    expect(command.status).toMatchObject({ type: 'MeterPowerCommandStatus', isRequired: true });
    expect(byName.MeterPowerCommand.uniqueFields).toEqual([['meterId', 'idempotencyKey']]);
  });

  it('schema.prisma 应严格使用 Decimal(14,2)/(14,4)，禁止 Float、门店/城市/多租户列与智能水表', () => {
    const schemaCode = stripComments(readChecked(SCHEMA_PATH), '//');
    expect(/\bFloat\b/.test(schemaCode)).toBe(false);
    expect(/\b(?:store|city|tenant|company)(?:Id|Code|Name|_id|_code|_name)\b/i.test(schemaCode)).toBe(false);
    expect(/water|水表/i.test(schemaCode)).toBe(false);

    const meterBlock = extractBlock(schemaCode, /model\s+SmartMeter\b/);
    expect(/balanceYuan\s+Decimal\s+[^\n]*@db\.Decimal\(14,\s*2\)/.test(meterBlock)).toBe(true);
    expect(/lastReadingKwh\s+Decimal\s+[^\n]*@db\.Decimal\(14,\s*4\)/.test(meterBlock)).toBe(true);
    expect(/@@index\(\[projectId,\s*powerState\]\)/.test(meterBlock)).toBe(true);

    const tariffBlock = extractBlock(schemaCode, /model\s+MeterTariffRule\b/);
    expect(/utilityBasePrice\s+Decimal\?\s+[^\n]*@db\.Decimal\(14,\s*4\)/.test(tariffBlock)).toBe(true);
    expect(/markupPerKwh\s+Decimal\?\s+[^\n]*@db\.Decimal\(14,\s*4\)/.test(tariffBlock)).toBe(true);
    expect(/lowBalanceThreshold\s+Decimal\?\s+[^\n]*@db\.Decimal\(14,\s*2\)/.test(tariffBlock)).toBe(true);

    const readingBlock = extractBlock(schemaCode, /model\s+MeterReadingRecord\b/);
    expect(/effectiveUnitPrice\s+Decimal\s+[^\n]*@db\.Decimal\(14,\s*4\)/.test(readingBlock)).toBe(true);
    expect(/deductedAmount\s+Decimal\s+[^\n]*@db\.Decimal\(14,\s*2\)/.test(readingBlock)).toBe(true);
    expect(/@@index\(\[meterId,\s*readAt\(sort:\s*Desc\)\]\)/.test(readingBlock)).toBe(true);
  });

  it('增量 migration.sql 应仅包含 5 张智能电表新表与 9 个枚举，且不重复存量表', () => {
    const sqlCode = stripComments(readChecked(MIGRATION_SQL_PATH), '--');
    expect(sqlCode.trim() === '').toBe(false);
    expect(/\b(FLOAT|DOUBLE\s+PRECISION|REAL)\b/i.test(sqlCode)).toBe(false);
    expect(/\bDROP\s+(?:TABLE|TYPE)\b/i.test(sqlCode)).toBe(false);
    expect(/\b(?:store|city|tenant|company)(?:_id|_code|_name)\b/i.test(sqlCode)).toBe(false);
    expect((sqlCode.match(/CREATE\s+TABLE/g) ?? []).length).toBe(5);
    expect((sqlCode.match(/CREATE\s+TYPE/g) ?? []).length).toBe(9);
    for (const table of Object.values(METER_MODELS)) expect(new RegExp(`CREATE\\s+TABLE\\s+"${table}"`).test(sqlCode)).toBe(true);
    for (const enumName of Object.keys(METER_ENUMS)) expect(new RegExp(`CREATE\\s+TYPE\\s+"${enumName}"\\s+AS\\s+ENUM`).test(sqlCode)).toBe(true);
    for (const existing of ['staff_accounts', 'projects', 'rooms', 'pricing_rules', 'notification_dispatches', 'meter_alert_episodes']) {
      expect(new RegExp(`CREATE\\s+TABLE\\s+"${existing}"`).test(sqlCode)).toBe(false);
    }
    expect(/"balance_yuan"\s+(?:DECIMAL|NUMERIC)\(14,\s*2\)\s+NOT\s+NULL\s+DEFAULT\s+0\.00/i.test(sqlCode)).toBe(true);
    expect(/"last_reading_kwh"\s+(?:DECIMAL|NUMERIC)\(14,\s*4\)\s+NOT\s+NULL\s+DEFAULT\s+0\.0000/i.test(sqlCode)).toBe(true);
    expect(/"utility_base_price"\s+(?:DECIMAL|NUMERIC)\(14,\s*4\)/i.test(sqlCode)).toBe(true);
    expect(/"read_at"\s+TIMESTAMPTZ\(6\)/i.test(sqlCode)).toBe(true);

    const uniqueIndexes = [
      /CREATE\s+UNIQUE\s+INDEX\s+"smart_meters_room_id_key"\s+ON\s+"smart_meters"\("room_id"\)/,
      /CREATE\s+UNIQUE\s+INDEX\s+"smart_meters_meter_no_key"\s+ON\s+"smart_meters"\("meter_no"\)/,
      /CREATE\s+UNIQUE\s+INDEX\s+"meter_tariff_rules_project_id_scope_type_scope_id_key"\s+ON\s+"meter_tariff_rules"\("project_id",\s*"scope_type",\s*"scope_id"\)/,
      /CREATE\s+UNIQUE\s+INDEX\s+"meter_reading_records_meter_id_idempotency_key_key"\s+ON\s+"meter_reading_records"\("meter_id",\s*"idempotency_key"\)/,
      /CREATE\s+UNIQUE\s+INDEX\s+"meter_recharge_records_meter_id_idempotency_key_key"\s+ON\s+"meter_recharge_records"\("meter_id",\s*"idempotency_key"\)/,
      /CREATE\s+UNIQUE\s+INDEX\s+"meter_power_commands_meter_id_idempotency_key_key"\s+ON\s+"meter_power_commands"\("meter_id",\s*"idempotency_key"\)/,
    ];
    for (const index of uniqueIndexes) expect(index.test(sqlCode)).toBe(true);
    expect(/CREATE\s+INDEX\s+"meter_reading_records_meter_id_read_at_idx"\s+ON\s+"meter_reading_records"\("meter_id",\s*"read_at"\s+DESC\)/.test(sqlCode)).toBe(true);
    expect(/CREATE\s+INDEX\s+"meter_recharge_records_meter_id_recharged_at_idx"\s+ON\s+"meter_recharge_records"\("meter_id",\s*"recharged_at"\s+DESC\)/.test(sqlCode)).toBe(true);
    expect(/CREATE\s+INDEX\s+"smart_meters_project_id_power_state_idx"\s+ON\s+"smart_meters"\("project_id",\s*"power_state"\)/.test(sqlCode)).toBe(true);

    for (const [child, col, parent] of [
      ['smart_meters', 'project_id', 'projects'],
      ['smart_meters', 'building_id', 'buildings'],
      ['smart_meters', 'room_id', 'rooms'],
      ['meter_tariff_rules', 'project_id', 'projects'],
      ['meter_reading_records', 'meter_id', 'smart_meters'],
      ['meter_recharge_records', 'meter_id', 'smart_meters'],
      ['meter_power_commands', 'meter_id', 'smart_meters'],
    ]) {
      expect(new RegExp(`ALTER\\s+TABLE\\s+"${child}"\\s+ADD\\s+CONSTRAINT\\s+"[^"]+"\\s+FOREIGN\\s+KEY\\s*\\(\\s*"${col}"\\s*\\)\\s+REFERENCES\\s+"${parent}"\\("id"\\)\\s+ON\\s+DELETE\\s+CASCADE\\s+ON\\s+UPDATE\\s+CASCADE`).test(sqlCode)).toBe(true);
    }

    expect(/CONSTRAINT\s+"meter_tariff_rules_utility_base_price_positive_check"\s+CHECK\s*\("utility_base_price"\s+IS\s+NULL\s+OR\s+"utility_base_price"\s+>\s+0\)/.test(sqlCode)).toBe(true);
    expect(/CONSTRAINT\s+"meter_tariff_rules_markup_per_kwh_non_negative_check"\s+CHECK\s*\("markup_per_kwh"\s+IS\s+NULL\s+OR\s+"markup_per_kwh"\s+>=\s+0\)/.test(sqlCode)).toBe(true);
    expect(/CONSTRAINT\s+"meter_tariff_rules_low_balance_threshold_positive_check"\s+CHECK\s*\("low_balance_threshold"\s+IS\s+NULL\s+OR\s+"low_balance_threshold"\s+>\s+0\)/.test(sqlCode)).toBe(true);
  });
});
