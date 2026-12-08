import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

const PRISMA_DIR = path.resolve(__dirname, '../../prisma');
const SCHEMA_PATH = path.join(PRISMA_DIR, 'schema.prisma');
const MIGRATION_SQL_PATH = path.join(
  PRISMA_DIR,
  'migrations/20261208130000_add_bill_tables/migration.sql',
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

describe('RQ-008 账单与账单明细增量表 Prisma Schema 与迁移校验（§5.1 / §9.1 PR-3 第 1 组）', () => {
  it('DMMF 应包含账单、账单明细模型与账单类型、账单状态、明细科目枚举', () => {
    expect(enums.BillKind).toEqual(['RENT', 'DEPOSIT', 'OTHER']);
    expect(enums.BillStatus).toEqual(['UNPAID', 'PARTIAL', 'PAID', 'OVERDUE']);
    expect(enums.BillLineKind).toEqual(['RENT', 'DEPOSIT', 'LATE_FEE', 'PARKING_FEE', 'OTHER']);
    expect(byName.Bill.dbName).toBe('bills');
    expect(byName.BillLine.dbName).toBe('bill_lines');
  });

  it('账单与明细字段、必填性、唯一约束与外键删除策略应符合 Spec §5.1', () => {
    expect(fieldsOf('Bill')).toMatchObject({
      billNo: { type: 'String', isRequired: true, isUnique: true },
      projectId: { type: 'String', isRequired: true },
      contractId: { type: 'String', isRequired: true },
      roomId: { type: 'String', isRequired: true },
      tenantRefId: { type: 'String', isRequired: true },
      billKind: { type: 'BillKind', isRequired: true },
      periodNo: { type: 'Int', isRequired: true },
      periodStart: { type: 'DateTime', isRequired: true },
      periodEnd: { type: 'DateTime', isRequired: true },
      dueDate: { type: 'DateTime', isRequired: true },
      monthlyRent: { type: 'Decimal', isRequired: true },
      receivableAmount: { type: 'Decimal', isRequired: true },
      receivedAmount: { type: 'Decimal', isRequired: true },
      waivedAmount: { type: 'Decimal', isRequired: true },
      status: { type: 'BillStatus', isRequired: true },
      invoiceRequired: { type: 'Boolean', isRequired: true, default: false },
      invoiceType: { type: 'String', isRequired: false },
      invoiceIssued: { type: 'Boolean', isRequired: true, default: false },
      invoiceRecordId: { type: 'String', isRequired: false },
      terminated: { type: 'Boolean', isRequired: true, default: false },
      terminatedAt: { type: 'DateTime', isRequired: false },
      version: { type: 'Int', isRequired: true, default: 0 },
      project: { relationFromFields: ['projectId'], relationOnDelete: 'Cascade' },
      contract: { relationFromFields: ['contractId'], relationOnDelete: 'Cascade' },
      room: { relationFromFields: ['roomId'], relationOnDelete: 'Cascade' },
      tenant: { relationFromFields: ['tenantRefId'], relationOnDelete: 'Cascade' },
    });
    expect(byName.Bill.uniqueFields).toEqual([['contractId', 'billKind', 'periodNo']]);
    expect(fieldsOf('BillLine')).toMatchObject({
      projectId: { type: 'String', isRequired: true },
      billId: { type: 'String', isRequired: true },
      lineKind: { type: 'BillLineKind', isRequired: true },
      label: { type: 'String', isRequired: true },
      amount: { type: 'Decimal', isRequired: true },
      accruedForDate: { type: 'DateTime', isRequired: false },
      bill: { relationFromFields: ['billId'], relationOnDelete: 'Cascade' },
    });
    expect(byName.BillLine.uniqueFields).toEqual([]);
  });

  it('schema.prisma 金额精度、索引、默认值与红线应满足约定', () => {
    const schemaCode = stripComments(readChecked(SCHEMA_PATH), '//');
    expect(/\bFloat\b/.test(schemaCode)).toBe(false);
    expect(/\btenantId\b|\btenant_id\b/.test(schemaCode)).toBe(false);
    expect(/\b(?:store|city|company)(?:Id|Code|Name|_id|_code|_name)\b/.test(schemaCode)).toBe(
      false,
    );
    expect(/model\s+InvoiceRecord\b/.test(schemaCode)).toBe(false);
    for (const pattern of [
      /model\s+Bill\s*\{[\s\S]*?monthlyRent\s+Decimal\s+@map\("monthly_rent"\)\s+@db\.Decimal\(14, 2\)[\s\S]*?receivableAmount\s+Decimal\s+@map\("receivable_amount"\)\s+@db\.Decimal\(14, 2\)[\s\S]*?receivedAmount\s+Decimal\s+@default\(0\.00\)\s+@map\("received_amount"\)\s+@db\.Decimal\(14, 2\)/,
      /waivedAmount\s+Decimal\s+@default\(0\.00\)\s+@map\("waived_amount"\)\s+@db\.Decimal\(14, 2\)/,
      /invoiceRecordId\s+String\?\s+@map\("invoice_record_id"\)\s+@db\.Uuid/,
      /tenantRefId\s+String\s+@map\("tenant_ref_id"\)\s+@db\.Uuid/,
      /@@unique\(\[contractId, billKind, periodNo\]\)/,
      /@@index\(\[projectId, status, dueDate\]\)[\s\S]*?@@map\("bills"\)/,
      /model\s+BillLine\s*\{[\s\S]*?@@index\(\[billId, lineKind\]\)[\s\S]*?@@map\("bill_lines"\)/,
      /billLines\s+BillLine\[\]/,
    ]) {
      expect(pattern.test(schemaCode)).toBe(true);
    }
  });

  it('增量 migration.sql 只新增账单表、枚举、索引与检查约束', () => {
    const sqlCode = stripComments(readChecked(MIGRATION_SQL_PATH), '--');
    expect(sqlCode.trim() === '').toBe(false);
    expect(/\b(FLOAT|DOUBLE\s+PRECISION|REAL)\b/i.test(sqlCode)).toBe(false);
    expect(/\bDROP\s+(?:TABLE|TYPE|INDEX)\b/i.test(sqlCode)).toBe(false);
    for (const required of [
      'CREATE TYPE "BillKind" AS ENUM (\'RENT\', \'DEPOSIT\', \'OTHER\');',
      'CREATE TYPE "BillStatus" AS ENUM (\'UNPAID\', \'PARTIAL\', \'PAID\', \'OVERDUE\');',
      'CREATE TYPE "BillLineKind" AS ENUM (\'RENT\', \'DEPOSIT\', \'LATE_FEE\', \'PARKING_FEE\', \'OTHER\');',
      'CREATE TABLE "bills"',
      'CREATE TABLE "bill_lines"',
      '"monthly_rent" DECIMAL(14,2) NOT NULL',
      '"receivable_amount" DECIMAL(14,2) NOT NULL',
      '"received_amount" DECIMAL(14,2) NOT NULL DEFAULT 0.00',
      '"waived_amount" DECIMAL(14,2) NOT NULL DEFAULT 0.00',
      '"period_start" DATE NOT NULL',
      '"period_end" DATE NOT NULL',
      '"due_date" DATE NOT NULL',
      '"terminated_at" DATE',
      '"tenant_ref_id" UUID NOT NULL',
      '"invoice_record_id" UUID',
      '"invoice_required" BOOLEAN NOT NULL DEFAULT false',
      'CREATE UNIQUE INDEX "bills_bill_no_key" ON "bills"("bill_no");',
      'CREATE UNIQUE INDEX "bills_contract_id_bill_kind_period_no_key" ON "bills"("contract_id", "bill_kind", "period_no");',
      'CREATE INDEX "bills_project_id_status_due_date_idx" ON "bills"("project_id", "status", "due_date");',
      'CREATE INDEX "bill_lines_bill_id_line_kind_idx" ON "bill_lines"("bill_id", "line_kind");',
      'ALTER TABLE "bills" ADD CONSTRAINT "bills_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "bills" ADD CONSTRAINT "bills_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "bills" ADD CONSTRAINT "bills_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "bills" ADD CONSTRAINT "bills_tenant_ref_id_fkey" FOREIGN KEY ("tenant_ref_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "bill_lines" ADD CONSTRAINT "bill_lines_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'CONSTRAINT "bills_monthly_rent_non_negative_check" CHECK ("monthly_rent" >= 0)',
      'CONSTRAINT "bills_receivable_amount_non_negative_check" CHECK ("receivable_amount" >= 0)',
      'CONSTRAINT "bills_received_amount_non_negative_check" CHECK ("received_amount" >= 0)',
      'CONSTRAINT "bills_waived_amount_non_negative_check" CHECK ("waived_amount" >= 0)',
      'CONSTRAINT "bills_version_non_negative_check" CHECK ("version" >= 0)',
      'CONSTRAINT "bill_lines_amount_non_negative_check" CHECK ("amount" >= 0)',
    ]) {
      expect(sqlCode.includes(required)).toBe(true);
    }
  });
});
