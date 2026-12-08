import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

const PRISMA_DIR = path.resolve(__dirname, '../../prisma');
const SCHEMA_PATH = path.join(PRISMA_DIR, 'schema.prisma');
const MIGRATION_SQL_PATH = path.join(
  PRISMA_DIR,
  'migrations',
  '20261208070000_add_tenant_base_tables',
  'migration.sql',
);
const stripComments = (src: string, prefix: string) =>
  src
    .split(/\r?\n/)
    .map((l) => (l.includes(prefix) ? l.slice(0, l.indexOf(prefix)) : l))
    .join('\n');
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

describe('RQ-005 家庭/租客/同住人基础表 Prisma Schema 与增量迁移校验（§5.1 / §9.2 PR-3）', () => {
  it('DMMF 应包含租客审核阶段与婚姻状态枚举及三张基础表字段、唯一约束和外键', () => {
    const enums = Object.fromEntries(
      Prisma.dmmf.datamodel.enums.map((e) => [e.name, e.values.map((v) => v.name)]),
    );
    expect(enums.TenantQualificationStage).toEqual([
      'PENDING_INITIAL',
      'PENDING_FINAL',
      'APPROVED',
      'REJECTED',
    ]);
    expect(enums.MaritalStatus).toEqual(['MARRIED', 'DIVORCED', 'UNMARRIED']);

    const byName = Object.fromEntries(Prisma.dmmf.datamodel.models.map((m) => [m.name, m]));
    expect(byName.TenantHousehold?.dbName).toBe('tenant_households');
    expect(byName.Tenant?.dbName).toBe('tenants');
    expect(byName.Cohabitant?.dbName).toBe('tenant_cohabitants');
    const fields = (name: string) =>
      Object.fromEntries(byName[name].fields.map((f) => [f.name, f]));

    const household = fields('TenantHousehold');
    expect(household.householdKeyCipher).toMatchObject({ type: 'String', isRequired: true });
    expect(household.householdBlindIndex).toMatchObject({ type: 'String', isRequired: true });
    expect(household.version).toMatchObject({ type: 'Int', isRequired: true, default: 0 });
    expect(household.project.relationFromFields).toEqual(['projectId']);
    expect(household.project.relationOnDelete).toBe('Cascade');
    expect(byName.TenantHousehold.uniqueFields).toEqual([['projectId', 'householdBlindIndex']]);

    const tenant = fields('Tenant');
    for (const key of ['nameCipher', 'nameBlindIndex', 'idCardCipher', 'idCardBlindIndex', 'phoneCipher', 'phoneBlindIndex']) {
      expect(tenant[key]).toMatchObject({ type: 'String', isRequired: true });
    }
    expect(tenant.gender).toMatchObject({ type: 'String', isRequired: true });
    expect(tenant.birthDate).toMatchObject({ type: 'DateTime', isRequired: true });
    expect(tenant.maritalStatus).toMatchObject({ type: 'MaritalStatus', isRequired: true });
    for (const key of ['education', 'householdAddressCipher', 'employerCipher', 'contactAddressCipher', 'expectedMoveInDate']) {
      expect(tenant[key].isRequired).toBe(false);
    }
    expect(tenant.workCity).toMatchObject({ type: 'String', isRequired: true });
    expect(tenant.ownsHighTechZoneProperty).toMatchObject({ type: 'Boolean', isRequired: true });
    expect(tenant.stage).toMatchObject({ type: 'TenantQualificationStage', isRequired: true });
    expect(tenant.version).toMatchObject({ type: 'Int', isRequired: true, default: 0 });
    expect(tenant.household.relationFromFields).toEqual(['householdId']);
    expect(tenant.household.relationOnDelete).toBe('Cascade');
    expect(tenant.project.relationFromFields).toEqual(['projectId']);
    for (const plaintext of ['idCard', 'phone', 'name']) expect(tenant[plaintext]).toBeUndefined();

    const cohabitant = fields('Cohabitant');
    for (const key of ['nameCipher', 'nameBlindIndex', 'idCardCipher', 'idCardBlindIndex', 'phoneCipher', 'phoneBlindIndex']) {
      expect(cohabitant[key]).toMatchObject({ type: 'String', isRequired: true });
    }
    expect(cohabitant.relation).toMatchObject({ type: 'String', isRequired: true });
    expect(cohabitant.version).toMatchObject({ type: 'Int', isRequired: true, default: 0 });
    expect(cohabitant.tenant.relationFromFields).toEqual(['tenantRefId']);
    expect(cohabitant.tenant.relationOnDelete).toBe('Cascade');
    expect(cohabitant.project.relationFromFields).toEqual(['projectId']);
    expect(byName.Cohabitant.uniqueFields).toEqual([['projectId', 'idCardBlindIndex']]);
  });

  it('schema.prisma 应为日期列使用 @db.Date、敏感列全部加密/盲索引，且无门店/城市/多租户列', () => {
    const schemaCode = stripComments(readChecked(SCHEMA_PATH), '//');
    expect(/\bFloat\b/.test(schemaCode)).toBe(false);
    const blocks = {
      tenantHousehold: extractBlock(schemaCode, /model\s+TenantHousehold\b/),
      tenant: extractBlock(schemaCode, /model\s+Tenant\b/),
      cohabitant: extractBlock(schemaCode, /model\s+Cohabitant\b/),
    };
    for (const block of Object.values(blocks)) {
      expect(/\b(?:storeId|store_id|cityId|city_id|companyId|company_id|organizationId|organization_id|orgId|org_id)\b/.test(block)).toBe(false);
      expect(/^\s*(?:idCard|phone|name)\s+String/m.test(block)).toBe(false);
    }
    expect(/birthDate\s+DateTime\s+@map\("birth_date"\)\s+@db\.Date/.test(blocks.tenant)).toBe(true);
    expect(/expectedMoveInDate\s+DateTime\?\s+@map\("expected_move_in_date"\)\s+@db\.Date/.test(blocks.tenant)).toBe(true);
    expect(/maritalStatus\s+MaritalStatus\s+@map\("marital_status"\)/.test(blocks.tenant)).toBe(true);
    expect(/stage\s+TenantQualificationStage\b/.test(blocks.tenant)).toBe(true);
    expect(/@@index\(\[projectId,\s*stage\]\)/.test(blocks.tenant)).toBe(true);
    expect(/@@index\(\[householdId\]\)/.test(blocks.tenant)).toBe(true);
    expect(/@@unique\(\[projectId,\s*householdBlindIndex\]/.test(blocks.tenantHousehold)).toBe(true);
    expect(/@@index\(\[householdBlindIndex\]\)/.test(blocks.tenantHousehold)).toBe(true);
    expect(/@@unique\(\[projectId,\s*idCardBlindIndex\]/.test(blocks.cohabitant)).toBe(true);
    expect(/@@index\(\[tenantRefId\]\)/.test(blocks.cohabitant)).toBe(true);
    expect(/\btenantId\b|\btenant_id\b/.test(schemaCode)).toBe(false);
  });

  it('增量 migration.sql 只新增三张基础表、枚举、唯一索引和三级外键，不重建存量表', () => {
    const sqlCode = stripComments(readChecked(MIGRATION_SQL_PATH), '--');
    expect(sqlCode.trim() === '').toBe(false);
    expect(/\b(FLOAT|DOUBLE\s+PRECISION|REAL)\b/i.test(sqlCode)).toBe(false);
    expect(/\bDROP\s+(?:TABLE|TYPE)\b/i.test(sqlCode)).toBe(false);
    for (const existing of ['projects', 'buildings', 'rooms', 'file_assets', 'staff_accounts', 'audit_logs']) {
      expect(sqlCode.includes('CREATE TABLE "' + existing + '"')).toBe(false);
    }
    for (const required of [
      'CREATE TYPE "TenantQualificationStage" AS ENUM (\'PENDING_INITIAL\', \'PENDING_FINAL\', \'APPROVED\', \'REJECTED\');',
      'CREATE TYPE "MaritalStatus" AS ENUM (\'MARRIED\', \'DIVORCED\', \'UNMARRIED\');',
      'CREATE TABLE "tenant_households"',
      'CREATE TABLE "tenants"',
      'CREATE TABLE "tenant_cohabitants"',
      'CREATE UNIQUE INDEX "tenant_households_project_id_household_blind_index_key" ON "tenant_households"("project_id", "household_blind_index");',
      'CREATE INDEX "tenant_households_household_blind_index_idx" ON "tenant_households"("household_blind_index");',
      'CREATE INDEX "tenants_project_id_stage_idx" ON "tenants"("project_id", "stage");',
      'CREATE INDEX "tenants_household_id_idx" ON "tenants"("household_id");',
      'CREATE UNIQUE INDEX "tenant_cohabitants_project_id_id_card_blind_index_key" ON "tenant_cohabitants"("project_id", "id_card_blind_index");',
      'CREATE INDEX "tenant_cohabitants_tenant_ref_id_idx" ON "tenant_cohabitants"("tenant_ref_id");',
      'ALTER TABLE "tenant_households" ADD CONSTRAINT "tenant_households_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "tenants" ADD CONSTRAINT "tenants_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "tenants" ADD CONSTRAINT "tenants_household_id_fkey" FOREIGN KEY ("household_id") REFERENCES "tenant_households"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "tenant_cohabitants" ADD CONSTRAINT "tenant_cohabitants_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "tenant_cohabitants" ADD CONSTRAINT "tenant_cohabitants_tenant_ref_id_fkey" FOREIGN KEY ("tenant_ref_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
    ]) expect(sqlCode.includes(required)).toBe(true);
    for (const plaintext of ['"id_card"', '"phone"', '"name"']) {
      expect(new RegExp(plaintext + '\\s+(?:TEXT|VARCHAR)', 'i').test(sqlCode)).toBe(false);
    }
    for (const forbidden of ['"store_id"', '"city_id"', '"company_id"', '"organization_id"']) {
      expect(sqlCode.includes(forbidden)).toBe(false);
    }
    expect(/\btenant_id\b/i.test(sqlCode)).toBe(false);
    expect(/CREATE TABLE "tenants" \(\s*"id" UUID NOT NULL/.test(sqlCode)).toBe(true);
  });
});
