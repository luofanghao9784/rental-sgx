import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

const PRISMA_DIR = path.resolve(__dirname, '../../prisma');
const SCHEMA_PATH = path.join(PRISMA_DIR, 'schema.prisma');
const MIGRATION_SQL_PATH = path.join(
  PRISMA_DIR,
  'migrations/20261208160000_add_enterprise_billing_tables/migration.sql',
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
const fieldsOf = (name: string) =>
  Object.fromEntries((byName[name].fields ?? []).map((field) => [field.name, field]));

describe('RQ-008 企业结算主体与合并账单增量表 Prisma Schema 与迁移校验（§5.1 / §9.1 PR-3 第 4 组）', () => {
  it('DMMF 应包含企业结算主体、企业合并账单、合并账单明细模型', () => {
    expect(byName.EnterpriseSettlementSubject.dbName).toBe('enterprise_settlement_subjects');
    expect(byName.EnterpriseConsolidatedBill.dbName).toBe('enterprise_consolidated_bills');
    expect(byName.EnterpriseConsolidatedBillItem.dbName).toBe(
      'enterprise_consolidated_bill_items',
    );
  });

  it('企业结算主体、合并账单与明细字段、必填性与外键删除策略应符合 Spec §5.1', () => {
    expect(fieldsOf('EnterpriseSettlementSubject')).toMatchObject({
      projectId: { type: 'String', isRequired: true },
      subjectName: { type: 'String', isRequired: true },
      billingCycle: { type: 'String', isRequired: true },
      version: { type: 'Int', isRequired: true, default: 0 },
      project: { relationFromFields: ['projectId'], relationOnDelete: 'Cascade' },
    });
    expect(byName.EnterpriseSettlementSubject.uniqueFields).toEqual([]);
    expect(fieldsOf('EnterpriseConsolidatedBill')).toMatchObject({
      projectId: { type: 'String', isRequired: true },
      subjectId: { type: 'String', isRequired: true },
      periodStart: { type: 'DateTime', isRequired: true },
      periodEnd: { type: 'DateTime', isRequired: true },
      dueDate: { type: 'DateTime', isRequired: true },
      totalRent: { type: 'Decimal', isRequired: true },
      totalDeposit: { type: 'Decimal', isRequired: true },
      totalAmount: { type: 'Decimal', isRequired: true },
      receivedAmount: { type: 'Decimal', isRequired: true },
      version: { type: 'Int', isRequired: true, default: 0 },
      project: { relationFromFields: ['projectId'], relationOnDelete: 'Cascade' },
      subject: { relationFromFields: ['subjectId'], relationOnDelete: 'Cascade' },
    });
    expect(byName.EnterpriseConsolidatedBill.uniqueFields).toEqual([]);
    expect(fieldsOf('EnterpriseConsolidatedBillItem')).toMatchObject({
      consolidatedBillId: { type: 'String', isRequired: true },
      roomId: { type: 'String', isRequired: true },
      contractId: { type: 'String', isRequired: true },
      tenantRefId: { type: 'String', isRequired: true },
      employeeNameMasked: { type: 'String', isRequired: true },
      rentAmount: { type: 'Decimal', isRequired: true },
      depositAmount: { type: 'Decimal', isRequired: true },
      receivedAmount: { type: 'Decimal', isRequired: true },
      consolidatedBill: {
        relationFromFields: ['consolidatedBillId'],
        relationOnDelete: 'Cascade',
      },
    });
    const itemRelationFields = (byName.EnterpriseConsolidatedBillItem.fields ?? [])
      .filter((field) => field.kind === 'object')
      .map((field) => field.name);
    expect(itemRelationFields).toEqual(['consolidatedBill']);
  });

  it('schema.prisma 企业字段命名、金额精度、外键列与红线应满足约定', () => {
    const schemaCode = stripComments(readChecked(SCHEMA_PATH), '//');
    expect(/\bFloat\b/.test(schemaCode)).toBe(false);
    expect(/\btenantId\b|\btenant_id\b/.test(schemaCode)).toBe(false);
    expect(/\b(?:store|city|company)(?:Id|Code|Name|_id|_code|_name)\b/.test(schemaCode)).toBe(
      false,
    );
    for (const pattern of [
      /billingCycle\s+String\s+@map\("billing_cycle"\)/,
      /model\s+EnterpriseConsolidatedBill\s*\{[\s\S]*?totalRent\s+Decimal\s+@map\("total_rent"\)\s+@db\.Decimal\(14, 2\)[\s\S]*?totalDeposit\s+Decimal\s+@map\("total_deposit"\)\s+@db\.Decimal\(14, 2\)[\s\S]*?totalAmount\s+Decimal\s+@map\("total_amount"\)\s+@db\.Decimal\(14, 2\)[\s\S]*?receivedAmount\s+Decimal\s+@map\("received_amount"\)\s+@db\.Decimal\(14, 2\)/,
      /periodStart\s+DateTime\s+@map\("period_start"\)\s+@db\.Date[\s\S]*?dueDate\s+DateTime\s+@map\("due_date"\)\s+@db\.Date/,
      /tenantRefId\s+String\s+@map\("tenant_ref_id"\)\s+@db\.Uuid/,
      /rentAmount\s+Decimal\s+@map\("rent_amount"\)\s+@db\.Decimal\(14, 2\)[\s\S]*?depositAmount\s+Decimal\s+@map\("deposit_amount"\)\s+@db\.Decimal\(14, 2\)\s+receivedAmount\s+Decimal\s+@map\("received_amount"\)\s+@db\.Decimal\(14, 2\)/,
      /enterpriseConsolidatedBills\s+EnterpriseConsolidatedBill\[\]/,
      /consolidatedBills\s+EnterpriseConsolidatedBill\[\]/,
    ]) {
      expect(pattern.test(schemaCode)).toBe(true);
    }
  });

  it('增量 migration.sql 只新增企业结算三表、索引与检查约束', () => {
    const sqlCode = stripComments(readChecked(MIGRATION_SQL_PATH), '--');
    expect(sqlCode.trim() === '').toBe(false);
    expect(/\b(FLOAT|DOUBLE\s+PRECISION|REAL)\b/i.test(sqlCode)).toBe(false);
    expect(/\bDROP\s+(?:TABLE|TYPE|INDEX)\b/i.test(sqlCode)).toBe(false);
    expect(sqlCode.includes('CREATE UNIQUE INDEX')).toBe(false);
    for (const required of [
      'CREATE TABLE "enterprise_settlement_subjects"',
      'CREATE TABLE "enterprise_consolidated_bills"',
      'CREATE TABLE "enterprise_consolidated_bill_items"',
      '"billing_cycle" TEXT NOT NULL',
      '"total_rent" DECIMAL(14,2) NOT NULL',
      '"total_deposit" DECIMAL(14,2) NOT NULL',
      '"total_amount" DECIMAL(14,2) NOT NULL',
      '"received_amount" DECIMAL(14,2) NOT NULL',
      '"employee_name_masked" TEXT NOT NULL',
      '"rent_amount" DECIMAL(14,2) NOT NULL',
      '"deposit_amount" DECIMAL(14,2) NOT NULL',
      '"consolidated_bill_id" UUID NOT NULL',
      '"tenant_ref_id" UUID NOT NULL',
      'ALTER TABLE "enterprise_settlement_subjects" ADD CONSTRAINT "enterprise_settlement_subjects_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "enterprise_consolidated_bills" ADD CONSTRAINT "enterprise_consolidated_bills_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "enterprise_consolidated_bills" ADD CONSTRAINT "enterprise_consolidated_bills_subject_id_fkey" FOREIGN KEY ("subject_id") REFERENCES "enterprise_settlement_subjects"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "enterprise_consolidated_bill_items" ADD CONSTRAINT "enterprise_consolidated_bill_items_consolidated_bill_id_fkey" FOREIGN KEY ("consolidated_bill_id") REFERENCES "enterprise_consolidated_bills"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'CONSTRAINT "enterprise_settlement_subjects_version_non_negative_check" CHECK ("version" >= 0)',
      'CONSTRAINT "enterprise_consolidated_bills_total_rent_non_negative_check" CHECK ("total_rent" >= 0)',
      'CONSTRAINT "enterprise_consolidated_bills_total_deposit_non_negative_check" CHECK ("total_deposit" >= 0)',
      'CONSTRAINT "enterprise_consolidated_bills_total_amount_non_negative_check" CHECK ("total_amount" >= 0)',
      'CONSTRAINT "enterprise_consolidated_bills_received_non_negative_check" CHECK ("received_amount" >= 0)',
      'CONSTRAINT "enterprise_consolidated_bills_version_non_negative_check" CHECK ("version" >= 0)',
      'CONSTRAINT "enterprise_consolidated_bill_items_rent_non_negative_check" CHECK ("rent_amount" >= 0)',
      'CONSTRAINT "enterprise_consolidated_bill_items_deposit_non_negative_check" CHECK ("deposit_amount" >= 0)',
      'CONSTRAINT "enterprise_consolidated_bill_items_received_non_negative_check" CHECK ("received_amount" >= 0)',
    ]) {
      expect(sqlCode.includes(required)).toBe(true);
    }
  });
});
