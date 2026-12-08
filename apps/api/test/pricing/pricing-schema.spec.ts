import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

const PRISMA_DIR = path.resolve(__dirname, '../../prisma');
const SCHEMA_PATH = path.join(PRISMA_DIR, 'schema.prisma');
const MIGRATION_SQL_PATH = path.join(PRISMA_DIR, 'migrations', '20261208060000_add_pricing_tables', 'migration.sql');
const stripComments = (src: string, prefix: string) =>
  src.split(/\r?\n/).map((l) => (l.includes(prefix) ? l.slice(0, l.indexOf(prefix)) : l)).join('\n');
const readChecked = (filePath: string): string => {
  expect(existsSync(filePath)).toBe(true);
  return readFileSync(filePath, 'utf8');
};
function extractBlock(source: string, headerPattern: RegExp): string {
  const match = headerPattern.exec(source);
  expect(match === null).toBe(false);
  if (!match) throw new Error('Missing block for ' + headerPattern.source);
  const openBrace = source.indexOf('{', match.index);
  for (let i = openBrace, depth = 0; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}' && --depth === 0) return source.slice(openBrace + 1, i);
  }
  throw new Error('Unclosed block for ' + headerPattern.source);
}

describe('RQ-003 定价规则与房间定价 Prisma Schema 与增量迁移校验（§5.1 / §9.1 PR-3）', () => {
  it('DMMF 应包含 ScopeTier / RoomPricingStatus 枚举与定价模型字段、唯一约束和外键', () => {
    const enums = Object.fromEntries(Prisma.dmmf.datamodel.enums.map((e) => [e.name, e.values.map((v) => v.name)]));
    expect(enums.ScopeTier).toEqual(['PROJECT', 'BUILDING', 'ROOM']);
    expect(enums.RoomPricingStatus).toEqual(['UNPRICED', 'PRICED', 'LOCKED_BY_CONTRACT']);
    const byName = Object.fromEntries(Prisma.dmmf.datamodel.models.map((m) => [m.name, m]));
    expect(byName.PricingRule?.dbName).toBe('pricing_rules');
    expect(byName.RoomPricing?.dbName).toBe('room_pricings');
    const fields = (name: string) => Object.fromEntries(byName[name].fields.map((f) => [f.name, f]));

    const rule = fields('PricingRule');
    expect(Object.keys(rule)).toEqual([
      'id', 'projectId', 'scopeType', 'scopeId', 'ruleKey', 'layoutScopeKey', 'unitPriceMin', 'unitPriceMax',
      'publicUnitPrice', 'assessedRent', 'refinedRentCapRatio', 'version', 'updatedBy', 'createdAt', 'updatedAt', 'project',
    ]);
    expect(rule.scopeType).toMatchObject({ type: 'ScopeTier', isRequired: true });
    expect(rule.ruleKey).toMatchObject({ type: 'String', isRequired: true, default: 'rent_price_cap' });
    expect(rule.layoutScopeKey).toMatchObject({ type: 'String', isRequired: true });
    for (const key of ['unitPriceMin', 'unitPriceMax', 'publicUnitPrice', 'assessedRent', 'refinedRentCapRatio']) {
      expect(rule[key]).toMatchObject({ type: 'Decimal', isRequired: false });
    }
    expect(rule.version).toMatchObject({ type: 'Int', isRequired: true, default: 0 });
    expect(rule.updatedBy).toMatchObject({ type: 'String', isRequired: true });
    expect(rule.project.relationFromFields).toEqual(['projectId']);
    expect(byName.PricingRule.uniqueFields).toEqual([['projectId', 'scopeType', 'scopeId', 'ruleKey', 'layoutScopeKey']]);

    const roomPricing = fields('RoomPricing');
    expect(Object.keys(roomPricing)).toEqual([
      'id', 'roomId', 'projectId', 'unitPrice', 'monthlyRent', 'appliedPublicUnitPrice', 'appliedAssessedRent',
      'appliedRefinedCapRatio', 'pricingStatus', 'version', 'pricedBy', 'pricedAt', 'updatedAt', 'room', 'project',
    ]);
    expect(roomPricing.roomId).toMatchObject({ type: 'String', isUnique: true, isRequired: true });
    expect(roomPricing.pricingStatus).toMatchObject({ type: 'RoomPricingStatus', isRequired: true, default: 'UNPRICED' });
    for (const key of ['unitPrice', 'monthlyRent', 'appliedPublicUnitPrice', 'appliedAssessedRent', 'appliedRefinedCapRatio']) {
      expect(roomPricing[key]).toMatchObject({ type: 'Decimal', isRequired: false });
    }
    expect(roomPricing.version).toMatchObject({ type: 'Int', default: 0 });
    expect(roomPricing.pricedBy).toMatchObject({ type: 'String', isRequired: false });
    expect(roomPricing.pricedAt).toMatchObject({ type: 'DateTime', isRequired: false });
    expect(roomPricing.room.relationFromFields).toEqual(['roomId']);
    expect(roomPricing.project.relationFromFields).toEqual(['projectId']);
    expect(byName.RoomPricing.fields.filter((f) => f.isUnique).map((f) => f.name)).toEqual(['roomId']);
    expect(byName.RoomPricing.uniqueFields).toEqual([]);
    expect(byName.RoomPricing.fields.some((f) => f.name === 'createdAt')).toBe(false);
  });

  it('schema.prisma 应为金额使用 Decimal(14,2)、比率 Decimal(14,4)，禁止 Float 与门店/城市/租户列', () => {
    const schemaCode = stripComments(readChecked(SCHEMA_PATH), '//');
    expect(/\bFloat\b/.test(schemaCode)).toBe(false);
    const ruleBlock = extractBlock(schemaCode, /model\s+PricingRule\b/);
    const roomPricingBlock = extractBlock(schemaCode, /model\s+RoomPricing\b/);
    for (const block of [ruleBlock, roomPricingBlock]) expect(/\b(?:store|city|tenant|company)\w*\b/i.test(block)).toBe(false);
    for (const field of ['unitPriceMin', 'unitPriceMax', 'publicUnitPrice', 'assessedRent']) {
      expect(new RegExp(field + '\\s+Decimal\\?[^\\n]*@db\\.Decimal\\(14,\\s*2\\)').test(ruleBlock)).toBe(true);
    }
    expect(/refinedRentCapRatio\s+Decimal\?[^\n]*@db\.Decimal\(14,\s*4\)/.test(ruleBlock)).toBe(true);
    expect(/ruleKey\s+String\s+@default\("rent_price_cap"\)/.test(ruleBlock)).toBe(true);
    expect(/layoutScopeKey\s+String\s+@map\("layout_scope_key"\)/.test(ruleBlock)).toBe(true);
    expect(/@@unique\(\[projectId,\s*scopeType,\s*scopeId,\s*ruleKey,\s*layoutScopeKey\]/.test(ruleBlock)).toBe(true);
    expect(/@@index\(\[projectId,\s*ruleKey\]\)/.test(ruleBlock)).toBe(true);
    for (const field of ['unitPrice', 'monthlyRent', 'appliedPublicUnitPrice', 'appliedAssessedRent']) {
      expect(new RegExp(field + '\\s+Decimal\\?[^\\n]*@db\\.Decimal\\(14,\\s*2\\)').test(roomPricingBlock)).toBe(true);
    }
    expect(/appliedRefinedCapRatio\s+Decimal\?[^\n]*@db\.Decimal\(14,\s*4\)/.test(roomPricingBlock)).toBe(true);
    expect(/pricingStatus\s+RoomPricingStatus\s+@default\(UNPRICED\)/.test(roomPricingBlock)).toBe(true);
    expect(/@@index\(\[projectId,\s*pricingStatus\]\)/.test(roomPricingBlock)).toBe(true);
  });

  it('增量 migration.sql 只新增两张定价表、枚举、CHECK、唯一索引和三级外键，不重建存量表', () => {
    const sqlCode = stripComments(readChecked(MIGRATION_SQL_PATH), '--');
    expect(sqlCode.trim() === '').toBe(false);
    expect(/\b(FLOAT|DOUBLE\s+PRECISION|REAL)\b/i.test(sqlCode)).toBe(false);
    expect(/\bDROP\s+(?:TABLE|TYPE)\b/i.test(sqlCode)).toBe(false);
    for (const existing of ['projects', 'buildings', 'rooms', 'staff_accounts', 'audit_logs']) {
      expect(sqlCode.includes('CREATE TABLE "' + existing + '"')).toBe(false);
    }
    for (const required of [
      'CREATE TYPE "ScopeTier" AS ENUM', 'CREATE TYPE "RoomPricingStatus" AS ENUM',
      'CREATE TABLE "pricing_rules"', 'CREATE TABLE "room_pricings"',
      'CREATE UNIQUE INDEX "pricing_rules_scope_rule_layout_key" ON "pricing_rules"("project_id", "scope_type", "scope_id", "rule_key", "layout_scope_key");',
      'CREATE UNIQUE INDEX "room_pricings_room_id_key" ON "room_pricings"("room_id");',
      'CREATE INDEX "pricing_rules_project_id_rule_key_idx" ON "pricing_rules"("project_id", "rule_key");',
      'CREATE INDEX "room_pricings_project_id_pricing_status_idx" ON "room_pricings"("project_id", "pricing_status");',
      'ALTER TABLE "pricing_rules" ADD CONSTRAINT "pricing_rules_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "room_pricings" ADD CONSTRAINT "room_pricings_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "room_pricings" ADD CONSTRAINT "room_pricings_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
    ]) expect(sqlCode.includes(required)).toBe(true);
    expect(/"unit_price_min"\s+(?:DECIMAL|NUMERIC)\(14,\s*2\)/.test(sqlCode)).toBe(true);
    expect(/"refined_rent_cap_ratio"\s+(?:DECIMAL|NUMERIC)\(14,\s*4\)/.test(sqlCode)).toBe(true);
    expect(/"applied_refined_cap_ratio"\s+(?:DECIMAL|NUMERIC)\(14,\s*4\)/.test(sqlCode)).toBe(true);
    for (const checkName of [
      'pricing_rules_unit_price_min_positive_check', 'pricing_rules_unit_price_max_positive_check',
      'pricing_rules_public_unit_price_positive_check', 'pricing_rules_assessed_rent_positive_check',
      'pricing_rules_unit_price_range_check', 'pricing_rules_refined_rent_cap_ratio_range_check',
      'room_pricings_unit_price_positive_check', 'room_pricings_monthly_rent_positive_check',
    ]) expect(sqlCode.includes('CONSTRAINT "' + checkName + '" CHECK')).toBe(true);
  });
});
