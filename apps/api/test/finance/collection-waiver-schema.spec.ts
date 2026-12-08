import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

const PRISMA_DIR = path.resolve(__dirname, '../../prisma');
const SCHEMA_PATH = path.join(PRISMA_DIR, 'schema.prisma');
const MIGRATION_SQL_PATH = path.join(
  PRISMA_DIR,
  'migrations/20261208140000_add_collection_waiver_tables/migration.sql',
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

describe('RQ-008 收款流水与账单减免增量表 Prisma Schema 与迁移校验（§5.1 / §9.1 PR-3 第 2 组）', () => {
  it('DMMF 应包含收款流水、账单减免模型与收款渠道枚举', () => {
    expect(enums.CollectionChannel).toEqual([
      'CORPORATE_TRANSFER',
      'ONLINE_PAYMENT',
      'CORPORATE_QR',
    ]);
    expect(byName.Collection.dbName).toBe('collections');
    expect(byName.BillWaiver.dbName).toBe('bill_waivers');
  });

  it('收款流水与减免字段、必填性、唯一约束与外键删除策略应符合 Spec §5.1', () => {
    expect(fieldsOf('Collection')).toMatchObject({
      projectId: { type: 'String', isRequired: true },
      contractId: { type: 'String', isRequired: true },
      billId: { type: 'String', isRequired: false },
      enterpriseBillId: { type: 'String', isRequired: false },
      amount: { type: 'Decimal', isRequired: true },
      collectionChannel: { type: 'CollectionChannel', isRequired: true },
      exemptApproval: { type: 'Boolean', isRequired: true, default: false },
      idempotencyKey: { type: 'String', isRequired: true },
      operatorType: { type: 'ActorType', isRequired: true },
      operatorId: { type: 'String', isRequired: true },
      operatorNameMasked: { type: 'String', isRequired: true },
      collectedAt: { type: 'DateTime', isRequired: true },
      project: { relationFromFields: ['projectId'], relationOnDelete: 'Cascade' },
      contract: { relationFromFields: ['contractId'], relationOnDelete: 'Cascade' },
      bill: { relationFromFields: ['billId'], relationOnDelete: 'SetNull' },
    });
    expect(byName.Collection.uniqueFields).toEqual([['projectId', 'idempotencyKey']]);
    expect(fieldsOf('BillWaiver')).toMatchObject({
      projectId: { type: 'String', isRequired: true },
      billId: { type: 'String', isRequired: true },
      amount: { type: 'Decimal', isRequired: true },
      reason: { type: 'String', isRequired: true },
      idempotencyKey: { type: 'String', isRequired: true },
      actorType: { type: 'ActorType', isRequired: true },
      actorId: { type: 'String', isRequired: true },
      actorNameMasked: { type: 'String', isRequired: true },
      waivedAt: { type: 'DateTime', isRequired: true },
      bill: { relationFromFields: ['billId'], relationOnDelete: 'Cascade' },
    });
    expect(byName.BillWaiver.uniqueFields).toEqual([['billId', 'idempotencyKey']]);
  });

  it('schema.prisma 金额精度、索引、收款渠道命名与红线应满足约定', () => {
    const schemaCode = stripComments(readChecked(SCHEMA_PATH), '//');
    expect(/\bFloat\b/.test(schemaCode)).toBe(false);
    expect(/\btenantId\b|\btenant_id\b/.test(schemaCode)).toBe(false);
    expect(/\b(?:store|city|company)(?:Id|Code|Name|_id|_code|_name)\b/.test(schemaCode)).toBe(
      false,
    );
    expect(schemaCode.includes('COMPANY_QR')).toBe(false);
    for (const pattern of [
      /model\s+Collection\s*\{[\s\S]*?amount\s+Decimal\s+@map\("amount"\)\s+@db\.Decimal\(14, 2\)/,
      /collectionChannel\s+CollectionChannel\s+@map\("collection_channel"\)/,
      /exemptApproval\s+Boolean\s+@default\(false\)\s+@map\("exempt_approval"\)/,
      /idempotencyKey\s+String\s+@map\("idempotency_key"\)/,
      /collectedAt\s+DateTime\s+@map\("collected_at"\)\s+@db\.Timestamptz\(6\)/,
      /@@unique\(\[projectId, idempotencyKey\]\)[\s\S]*?@@index\(\[contractId, collectedAt\]\)[\s\S]*?@@map\("collections"\)/,
      /model\s+BillWaiver\s*\{[\s\S]*?amount\s+Decimal\s+@map\("amount"\)\s+@db\.Decimal\(14, 2\)[\s\S]*?@@unique\(\[billId, idempotencyKey\]\)[\s\S]*?@@map\("bill_waivers"\)/,
    ]) {
      expect(pattern.test(schemaCode)).toBe(true);
    }
  });

  it('增量 migration.sql 只新增收款流水、减免表、枚举、索引与检查约束', () => {
    const sqlCode = stripComments(readChecked(MIGRATION_SQL_PATH), '--');
    expect(sqlCode.trim() === '').toBe(false);
    expect(/\b(FLOAT|DOUBLE\s+PRECISION|REAL)\b/i.test(sqlCode)).toBe(false);
    expect(/\bDROP\s+(?:TABLE|TYPE|INDEX)\b/i.test(sqlCode)).toBe(false);
    expect(sqlCode.includes('COMPANY_QR')).toBe(false);
    for (const required of [
      'CREATE TYPE "CollectionChannel" AS ENUM (\'CORPORATE_TRANSFER\', \'ONLINE_PAYMENT\', \'CORPORATE_QR\');',
      'CREATE TABLE "collections"',
      'CREATE TABLE "bill_waivers"',
      '"amount" DECIMAL(14,2) NOT NULL',
      '"exempt_approval" BOOLEAN NOT NULL DEFAULT false',
      '"idempotency_key" TEXT NOT NULL',
      '"operator_type" "ActorType" NOT NULL',
      '"operator_name_masked" TEXT NOT NULL',
      '"collected_at" TIMESTAMPTZ(6) NOT NULL',
      '"waived_at" TIMESTAMPTZ(6) NOT NULL',
      'CREATE UNIQUE INDEX "collections_project_id_idempotency_key_key" ON "collections"("project_id", "idempotency_key");',
      'CREATE INDEX "collections_contract_id_collected_at_idx" ON "collections"("contract_id", "collected_at");',
      'CREATE UNIQUE INDEX "bill_waivers_bill_id_idempotency_key_key" ON "bill_waivers"("bill_id", "idempotency_key");',
      'ALTER TABLE "collections" ADD CONSTRAINT "collections_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "collections" ADD CONSTRAINT "collections_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "collections" ADD CONSTRAINT "collections_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE SET NULL ON UPDATE CASCADE;',
      'ALTER TABLE "bill_waivers" ADD CONSTRAINT "bill_waivers_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'CONSTRAINT "collections_amount_positive_check" CHECK ("amount" > 0)',
      'CONSTRAINT "bill_waivers_amount_positive_check" CHECK ("amount" > 0)',
    ]) {
      expect(sqlCode.includes(required)).toBe(true);
    }
  });
});
