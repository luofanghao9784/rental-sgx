import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

const PRISMA_DIR = path.resolve(__dirname, '../../prisma');
const SCHEMA_PATH = path.join(PRISMA_DIR, 'schema.prisma');
const MIGRATION_SQL_PATH = path.join(
  PRISMA_DIR,
  'migrations/20261208150000_add_landlord_payable_tables/migration.sql',
);

const stripComments = (src: string, prefix: string) =>
  src
    .split(/\r?\n/)
    .map((line) => (line.includes(prefix) ? line.slice(0, line.indexOf(prefix)) : line))
    .join('\n');
const readChecked = (filePath: string): string => {
  expect(existsSync(filePath)).toBe(true);
  return readFileSync(filePath, 'utf8');
};

const byName = Object.fromEntries(Prisma.dmmf.datamodel.models.map((model) => [model.name, model]));
const enums = Object.fromEntries(
  Prisma.dmmf.datamodel.enums.map((item) => [item.name, item.values.map((value) => value.name)]),
);
const fieldsOf = (name: string) =>
  Object.fromEntries((byName[name].fields ?? []).map((field) => [field.name, field]));

describe('RQ-008 委托方应付结算增量表 Prisma Schema 与迁移校验（§5.1 / §9.1 PR-3 第 3 组）', () => {
  it('DMMF 应包含应付结算、应付明细模型与结算阶段、明细科目枚举', () => {
    expect(enums.LandlordPayablePhaseCode).toEqual([
      'CULTIVATION',
      'TWO_MONTH',
      'FOUR_MONTH',
      'MONTHLY',
    ]);
    expect(enums.PayableItemKind).toEqual(['RENT', 'PROPERTY_FEE', 'WELFARE_DEDUCTION']);
    expect(byName.LandlordPayableSettlement.dbName).toBe('landlord_payable_settlements');
    expect(byName.LandlordPayableItem.dbName).toBe('landlord_payable_items');
  });

  it('应付结算与明细字段、必填性、唯一约束与外键删除策略应符合 Spec §5.1', () => {
    expect(fieldsOf('LandlordPayableSettlement')).toMatchObject({
      projectId: { type: 'String', isRequired: true },
      entrustPartyId: { type: 'String', isRequired: true },
      phaseCode: { type: 'LandlordPayablePhaseCode', isRequired: true },
      periodStart: { type: 'DateTime', isRequired: true },
      periodEnd: { type: 'DateTime', isRequired: true },
      effectiveFrom: { type: 'DateTime', isRequired: true },
      cumulativeAreaSqm: { type: 'Decimal', isRequired: true },
      rentUnitPrice: { type: 'Decimal', isRequired: true },
      propertyUnitPrice: { type: 'Decimal', isRequired: true },
      totalPayable: { type: 'Decimal', isRequired: true },
      version: { type: 'Int', isRequired: true, default: 0 },
      project: { relationFromFields: ['projectId'], relationOnDelete: 'Cascade' },
      entrustParty: { relationFromFields: ['entrustPartyId'], relationOnDelete: 'Cascade' },
    });
    expect(byName.LandlordPayableSettlement.uniqueFields).toEqual([
      ['projectId', 'periodStart', 'periodEnd'],
    ]);
    expect(fieldsOf('LandlordPayableItem')).toMatchObject({
      settlementId: { type: 'String', isRequired: true },
      itemKind: { type: 'PayableItemKind', isRequired: true },
      monthsCount: { type: 'Int', isRequired: true },
      amount: { type: 'Decimal', isRequired: true },
      note: { type: 'String', isRequired: false },
      settlement: { relationFromFields: ['settlementId'], relationOnDelete: 'Cascade' },
    });
    expect(byName.LandlordPayableItem.uniqueFields).toEqual([]);
  });

  it('schema.prisma 金额精度、日期类型、唯一索引短名与红线应满足约定', () => {
    const schemaCode = stripComments(readChecked(SCHEMA_PATH), '//');
    expect(/\bFloat\b/.test(schemaCode)).toBe(false);
    expect(/\btenantId\b|\btenant_id\b/.test(schemaCode)).toBe(false);
    expect(/\b(?:store|city|company)(?:Id|Code|Name|_id|_code|_name)\b/.test(schemaCode)).toBe(
      false,
    );
    for (const pattern of [
      /cumulativeAreaSqm\s+Decimal\s+@map\("cumulative_area_sqm"\)\s+@db\.Decimal\(14, 2\)\s+rentUnitPrice\s+Decimal\s+@map\("rent_unit_price"\)\s+@db\.Decimal\(14, 2\)\s+propertyUnitPrice\s+Decimal\s+@map\("property_unit_price"\)\s+@db\.Decimal\(14, 2\)/,
      /totalPayable\s+Decimal\s+@map\("total_payable"\)\s+@db\.Decimal\(14, 2\)/,
      /periodStart\s+DateTime\s+@map\("period_start"\)\s+@db\.Date\s+periodEnd\s+DateTime\s+@map\("period_end"\)\s+@db\.Date\s+effectiveFrom\s+DateTime\s+@map\("effective_from"\)\s+@db\.Date/,
      /@@unique\(\[projectId, periodStart, periodEnd\], map: "landlord_payable_settlements_period_key"\)/,
      /model\s+LandlordPayableItem\s*\{[\s\S]*?monthsCount\s+Int\s+@map\("months_count"\)[\s\S]*?@@map\("landlord_payable_items"\)/,
      /landlordPayableSettlements\s+LandlordPayableSettlement\[\]/,
    ]) {
      expect(pattern.test(schemaCode)).toBe(true);
    }
  });

  it('增量 migration.sql 只新增应付结算表、枚举、索引与检查约束', () => {
    const sqlCode = stripComments(readChecked(MIGRATION_SQL_PATH), '--');
    expect(sqlCode.trim() === '').toBe(false);
    expect(/\b(FLOAT|DOUBLE\s+PRECISION|REAL)\b/i.test(sqlCode)).toBe(false);
    expect(/\bDROP\s+(?:TABLE|TYPE|INDEX)\b/i.test(sqlCode)).toBe(false);
    for (const required of [
      'CREATE TYPE "LandlordPayablePhaseCode" AS ENUM (\'CULTIVATION\', \'TWO_MONTH\', \'FOUR_MONTH\', \'MONTHLY\');',
      'CREATE TYPE "PayableItemKind" AS ENUM (\'RENT\', \'PROPERTY_FEE\', \'WELFARE_DEDUCTION\');',
      'CREATE TABLE "landlord_payable_settlements"',
      'CREATE TABLE "landlord_payable_items"',
      '"cumulative_area_sqm" DECIMAL(14,2) NOT NULL',
      '"rent_unit_price" DECIMAL(14,2) NOT NULL',
      '"property_unit_price" DECIMAL(14,2) NOT NULL',
      '"total_payable" DECIMAL(14,2) NOT NULL',
      '"period_start" DATE NOT NULL',
      '"period_end" DATE NOT NULL',
      '"effective_from" DATE NOT NULL',
      '"months_count" INTEGER NOT NULL',
      '"amount" DECIMAL(14,2) NOT NULL',
      'CREATE UNIQUE INDEX "landlord_payable_settlements_period_key" ON "landlord_payable_settlements"("project_id", "period_start", "period_end");',
      'ALTER TABLE "landlord_payable_settlements" ADD CONSTRAINT "landlord_payable_settlements_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "landlord_payable_settlements" ADD CONSTRAINT "landlord_payable_settlements_entrust_party_id_fkey" FOREIGN KEY ("entrust_party_id") REFERENCES "entrust_parties"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "landlord_payable_items" ADD CONSTRAINT "landlord_payable_items_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "landlord_payable_settlements"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'CONSTRAINT "landlord_payable_settlements_area_non_negative_check" CHECK ("cumulative_area_sqm" >= 0)',
      'CONSTRAINT "landlord_payable_settlements_rent_price_non_negative_check" CHECK ("rent_unit_price" >= 0)',
      'CONSTRAINT "landlord_payable_settlements_property_price_non_negative_check" CHECK ("property_unit_price" >= 0)',
      'CONSTRAINT "landlord_payable_settlements_total_payable_non_negative_check" CHECK ("total_payable" >= 0)',
      'CONSTRAINT "landlord_payable_settlements_version_non_negative_check" CHECK ("version" >= 0)',
      'CONSTRAINT "landlord_payable_items_months_count_positive_check" CHECK ("months_count" > 0)',
      'CONSTRAINT "landlord_payable_items_amount_non_negative_check" CHECK ("amount" >= 0)',
    ]) {
      expect(sqlCode.includes(required)).toBe(true);
    }
  });
});
