import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

const PRISMA_DIR = path.resolve(__dirname, '../../prisma');
const SCHEMA_PATH = path.join(PRISMA_DIR, 'schema.prisma');
const MIGRATION_SQL_PATH = path.join(
  PRISMA_DIR,
  'migrations/20261208110000_add_contract_core_tables/migration.sql',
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

describe('RQ-006 合同主数据增量表 Prisma Schema 与迁移校验（§5.1 / §9.1 PR-3 第 2 组）', () => {
  it('DMMF 应包含合同主表与租赁方式、合同状态、住建备案、公安备案枚举', () => {
    expect(enums.ContractLeaseMode).toEqual(['INDIVIDUAL', 'ENTERPRISE']);
    expect(enums.ContractStatus).toEqual(['ACTIVE', 'RENEWED', 'TERMINATED', 'RESCINDED']);
    expect(enums.HousingFilingStatus).toEqual([
      'PENDING_ENTRY',
      'ENTERED',
      'UNDER_FINAL_REVIEW',
      'FILED',
      'FINAL_REVIEW_REJECTED',
    ]);
    expect(enums.PoliceFilingStatus).toEqual([
      'REGISTERED',
      'PENDING_ENTRY',
      'ENTERED',
      'UNDER_FINAL_REVIEW',
      'FILED',
      'FINAL_REVIEW_REJECTED',
    ]);
    expect(byName.Contract.dbName).toBe('contracts');
  });

  it('合同主表字段、默认状态、唯一约束与外键删除策略应符合 Spec §5.1', () => {
    expect(fieldsOf('Contract')).toMatchObject({
      contractNo: { type: 'String', isRequired: true, isUnique: true },
      projectId: { type: 'String', isRequired: true },
      roomId: { type: 'String', isRequired: true },
      tenantRefId: { type: 'String', isRequired: true },
      entrustPartyId: { type: 'String', isRequired: true },
      leaseMode: { type: 'ContractLeaseMode', isRequired: true },
      enterpriseName: { type: 'String', isRequired: false },
      lessorNameSnapshot: { type: 'String', isRequired: true },
      signDate: { type: 'DateTime', isRequired: true },
      startDate: { type: 'DateTime', isRequired: true },
      endDate: { type: 'DateTime', isRequired: true },
      monthlyRent: { type: 'Decimal', isRequired: true },
      unitPrice: { type: 'Decimal', isRequired: false },
      leaseTermMonths: { type: 'Int', isRequired: true },
      paymentMethod: { type: 'ContractPaymentMethod', isRequired: true },
      payAheadDays: { type: 'Int', isRequired: true },
      depositAmount: { type: 'Decimal', isRequired: true },
      overdueDailyRate: { type: 'Decimal', isRequired: true },
      terminationOverdueDays: { type: 'Int', isRequired: true },
      depositRefundDays: { type: 'Int', isRequired: true },
      roundPartialMonthUp: { type: 'Boolean', isRequired: true },
      parameterConfigVersion: { type: 'Int', isRequired: true },
      parentContractId: { type: 'String', isRequired: false },
      status: { type: 'ContractStatus', isRequired: true, default: 'ACTIVE' },
      housingFilingStatus: {
        type: 'HousingFilingStatus',
        isRequired: true,
        default: 'PENDING_ENTRY',
      },
      housingFilingNo: { type: 'String', isRequired: false },
      policeFilingStatus: { type: 'PoliceFilingStatus', isRequired: false },
      scanFileId: { type: 'String', isRequired: false, isUnique: true },
      version: { type: 'Int', isRequired: true, default: 0 },
      project: { relationFromFields: ['projectId'], relationOnDelete: 'Cascade' },
      room: { relationFromFields: ['roomId'], relationOnDelete: 'Cascade' },
      tenant: { relationFromFields: ['tenantRefId'], relationOnDelete: 'Cascade' },
      entrustParty: { relationFromFields: ['entrustPartyId'], relationOnDelete: 'Cascade' },
      parentContract: { relationFromFields: ['parentContractId'], relationOnDelete: 'SetNull' },
    });
    expect(byName.Contract.uniqueFields).toEqual([]);
  });

  it('schema.prisma 金额比率精度、日期类型、租客字段命名与红线应满足约定', () => {
    const schemaCode = stripComments(readChecked(SCHEMA_PATH), '//');
    expect(/\bFloat\b/.test(schemaCode)).toBe(false);
    expect(/\btenantId\b|\btenant_id\b/.test(schemaCode)).toBe(false);
    expect(/\b(?:store|city|company)(?:Id|Code|Name|_id|_code|_name)\b/.test(schemaCode)).toBe(false);
    for (const pattern of [
      /model\s+Contract\s*\{[\s\S]*?"monthly_rent"\)\s+@db\.Decimal\(14, 2\)[\s\S]*?"deposit_amount"\)\s+@db\.Decimal\(14, 2\)[\s\S]*?"overdue_daily_rate"\)\s+@db\.Decimal\(14, 4\)/,
      /"sign_date"\)\s+@db\.Date[\s\S]*?"start_date"\)\s+@db\.Date[\s\S]*?"end_date"\)\s+@db\.Date/,
      /tenantRefId\s+String\s+@map\("tenant_ref_id"\)\s+@db\.Uuid/,
      /scanFileId\s+String\?\s+@unique\s+@map\("scan_file_id"\)\s+@db\.Uuid/,
      /@@index\(\[projectId, status, housingFilingStatus\]\)[\s\S]*?@@index\(\[roomId, status\]\)[\s\S]*?@@map\("contracts"\)/,
    ]) {
      expect(pattern.test(schemaCode)).toBe(true);
    }
  });

  it('增量 migration.sql 只新增合同表、枚举、索引、部分唯一索引与检查约束', () => {
    const sqlCode = stripComments(readChecked(MIGRATION_SQL_PATH), '--');
    expect(sqlCode.trim() === '').toBe(false);
    expect(/\b(FLOAT|DOUBLE\s+PRECISION|REAL)\b/i.test(sqlCode)).toBe(false);
    expect(/\bDROP\s+(?:TABLE|TYPE|INDEX)\b/i.test(sqlCode)).toBe(false);
    for (const required of [
      'CREATE TYPE "ContractLeaseMode" AS ENUM (\'INDIVIDUAL\', \'ENTERPRISE\');',
      'CREATE TYPE "ContractStatus" AS ENUM (\'ACTIVE\', \'RENEWED\', \'TERMINATED\', \'RESCINDED\');',
      'CREATE TYPE "HousingFilingStatus" AS ENUM (\'PENDING_ENTRY\', \'ENTERED\', \'UNDER_FINAL_REVIEW\', \'FILED\', \'FINAL_REVIEW_REJECTED\');',
      'CREATE TYPE "PoliceFilingStatus" AS ENUM (\'REGISTERED\', \'PENDING_ENTRY\', \'ENTERED\', \'UNDER_FINAL_REVIEW\', \'FILED\', \'FINAL_REVIEW_REJECTED\');',
      'CREATE TABLE "contracts"',
      '"monthly_rent" DECIMAL(14,2) NOT NULL',
      '"unit_price" DECIMAL(14,2)',
      '"deposit_amount" DECIMAL(14,2) NOT NULL',
      '"overdue_daily_rate" DECIMAL(14,4) NOT NULL',
      '"sign_date" DATE NOT NULL',
      '"start_date" DATE NOT NULL',
      '"end_date" DATE NOT NULL',
      '"tenant_ref_id" UUID NOT NULL',
      'CREATE UNIQUE INDEX "contracts_contract_no_key" ON "contracts"("contract_no");',
      'CREATE UNIQUE INDEX "contracts_scan_file_id_key" ON "contracts"("scan_file_id");',
      'CREATE UNIQUE INDEX "contracts_active_room_id_key" ON "contracts"("room_id") WHERE "status" = \'ACTIVE\';',
      'CREATE INDEX "contracts_project_id_status_housing_filing_status_idx" ON "contracts"("project_id", "status", "housing_filing_status");',
      'CREATE INDEX "contracts_room_id_status_idx" ON "contracts"("room_id", "status");',
      'ALTER TABLE "contracts" ADD CONSTRAINT "contracts_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "contracts" ADD CONSTRAINT "contracts_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "contracts" ADD CONSTRAINT "contracts_tenant_ref_id_fkey" FOREIGN KEY ("tenant_ref_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "contracts" ADD CONSTRAINT "contracts_entrust_party_id_fkey" FOREIGN KEY ("entrust_party_id") REFERENCES "entrust_parties"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "contracts" ADD CONSTRAINT "contracts_parent_contract_id_fkey" FOREIGN KEY ("parent_contract_id") REFERENCES "contracts"("id") ON DELETE SET NULL ON UPDATE CASCADE;',
      'CONSTRAINT "contracts_monthly_rent_non_negative_check" CHECK ("monthly_rent" >= 0)',
      'CONSTRAINT "contracts_overdue_daily_rate_non_negative_check" CHECK ("overdue_daily_rate" >= 0)',
      'CONSTRAINT "contracts_lease_term_months_positive_check" CHECK ("lease_term_months" > 0)',
    ]) {
      expect(sqlCode.includes(required)).toBe(true);
    }
  });
});
