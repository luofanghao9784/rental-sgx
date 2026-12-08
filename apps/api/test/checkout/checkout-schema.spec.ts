import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

const PRISMA_DIR = path.resolve(__dirname, '../../prisma');
const SCHEMA_PATH = path.join(PRISMA_DIR, 'schema.prisma');
const MIGRATION_SQL_PATH = path.join(
  PRISMA_DIR,
  'migrations/20261208170000_add_checkout_order_tables/migration.sql',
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

describe('RQ-011 退租单与验房版本增量表 Prisma Schema 与迁移校验（§5.1 / §9.1 PR-3 第 1 组）', () => {
  it('DMMF 应包含退租单、验房版本与验房明细模型及退租类型/状态枚举', () => {
    expect(enums.CheckoutType).toEqual(['NORMAL', 'EARLY_TENANT', 'EARLY_HOUSE_ISSUE', 'EXCHANGE']);
    expect(enums.CheckoutOrderStatus).toEqual([
      'APPLIED',
      'INSPECTED',
      'SETTLED',
      'IN_APPROVAL',
      'APPROVED',
      'REJECTED',
      'REFUNDED',
      'CLOSED',
    ]);
    expect(byName.CheckoutOrder.dbName).toBe('checkout_orders');
    expect(byName.CheckoutInspection.dbName).toBe('checkout_inspections');
    expect(byName.CheckoutInspectionItem.dbName).toBe('checkout_inspection_items');
  });

  it('退租单应包含 1 合同至多 1 单、版本 CAS 与三级归属字段', () => {
    expect(fieldsOf('CheckoutOrder')).toMatchObject({
      checkoutNo: { type: 'String', isRequired: true, isUnique: true },
      projectId: { type: 'String', isRequired: true },
      roomId: { type: 'String', isRequired: true },
      contractId: { type: 'String', isRequired: true, isUnique: true },
      triggerRecordId: { type: 'String', isRequired: false },
      checkoutType: { type: 'CheckoutType', isRequired: true },
      applyDate: { type: 'DateTime', isRequired: true },
      expectedDate: { type: 'DateTime', isRequired: true },
      noticeDays: { type: 'Int', isRequired: true },
      earlyTermination: { type: 'Boolean', isRequired: true },
      amountPendingConfirm: { type: 'Boolean', isRequired: true },
      status: { type: 'CheckoutOrderStatus', isRequired: true, default: 'APPLIED' },
      currentApprovalNode: { type: 'Int', isRequired: false },
      currentInspectionId: { type: 'String', isRequired: false },
      refundDeadline: { type: 'DateTime', isRequired: false },
      replenishDeadline: { type: 'DateTime', isRequired: false },
      version: { type: 'Int', isRequired: true, default: 0 },
      project: { relationFromFields: ['projectId'], relationOnDelete: 'Cascade' },
      room: { relationFromFields: ['roomId'], relationOnDelete: 'Cascade' },
      contract: { relationFromFields: ['contractId'], relationOnDelete: 'Cascade' },
    });
    expect(byName.CheckoutOrder.uniqueFields).toEqual([]);
  });

  it('验房版本与明细应保留历史版本、双唯一键与裸 fileId 唯一', () => {
    expect(fieldsOf('CheckoutInspection')).toMatchObject({
      projectId: { type: 'String', isRequired: true },
      checkoutId: { type: 'String', isRequired: true },
      inspectionVersion: { type: 'Int', isRequired: true },
      inspectedDate: { type: 'DateTime', isRequired: true },
      meterReading: { type: 'Decimal', isRequired: true },
      isLatest: { type: 'Boolean', isRequired: true },
      reinspectReason: { type: 'String', isRequired: false },
      inspectorId: { type: 'String', isRequired: true },
      inspectorNameMasked: { type: 'String', isRequired: true },
      confirmedAt: { type: 'DateTime', isRequired: true },
      idempotencyKey: { type: 'String', isRequired: true },
      checkout: { relationFromFields: ['checkoutId'], relationOnDelete: 'Cascade' },
    });
    expect(byName.CheckoutInspection.uniqueFields).toEqual([
      ['checkoutId', 'inspectionVersion'],
      ['checkoutId', 'idempotencyKey'],
    ]);

    expect(fieldsOf('CheckoutInspectionItem')).toMatchObject({
      inspectionId: { type: 'String', isRequired: true },
      handoverItemId: { type: 'String', isRequired: false },
      itemName: { type: 'String', isRequired: true },
      isIntact: { type: 'Boolean', isRequired: true },
      damageAmount: { type: 'Decimal', isRequired: true },
      evidenceFileId: { type: 'String', isRequired: false, isUnique: true },
      remark: { type: 'String', isRequired: false },
      inspection: { relationFromFields: ['inspectionId'], relationOnDelete: 'Cascade' },
    });
  });

  it('schema.prisma 金额精度、时区与红线命名应满足约定', () => {
    const schemaCode = stripComments(readChecked(SCHEMA_PATH), '//');
    expect(/\bFloat\b/.test(schemaCode)).toBe(false);
    expect(/\btenantId\b|\btenant_id\b/.test(schemaCode)).toBe(false);
    expect(
      /\b(?:store|city|company)(?:Id|Code|Name|_id|_code|_name)\b/i.test(schemaCode),
    ).toBe(false);
    for (const pattern of [
      /model\s+CheckoutOrder\s*\{[\s\S]*?applyDate\s+DateTime\s+@map\("apply_date"\)\s+@db\.Date[\s\S]*?version\s+Int\s+@default\(0\)[\s\S]*?@@index\(\[projectId, status\]\)[\s\S]*?@@map\("checkout_orders"\)/,
      /model\s+CheckoutInspection\s*\{[\s\S]*?meterReading\s+Decimal\s+@map\("meter_reading"\)\s+@db\.Decimal\(14, 2\)[\s\S]*?confirmedAt\s+DateTime\s+@map\("confirmed_at"\)\s+@db\.Timestamptz\(6\)[\s\S]*?@@unique\(\[checkoutId, inspectionVersion\]\)[\s\S]*?@@unique\(\[checkoutId, idempotencyKey\]\)[\s\S]*?@@map\("checkout_inspections"\)/,
      /model\s+CheckoutInspectionItem\s*\{[\s\S]*?damageAmount\s+Decimal\s+@map\("damage_amount"\)\s+@db\.Decimal\(14, 2\)[\s\S]*?evidenceFileId\s+String\?\s+@unique\s+@map\("evidence_file_id"\)\s+@db\.Uuid[\s\S]*?@@map\("checkout_inspection_items"\)/,
    ]) {
      expect(pattern.test(schemaCode)).toBe(true);
    }
  });

  it('增量 migration.sql 只新增退租单/验房表、枚举、索引与外键', () => {
    const sqlCode = stripComments(readChecked(MIGRATION_SQL_PATH), '--');
    expect(sqlCode.trim() === '').toBe(false);
    expect(/\b(FLOAT|DOUBLE\s+PRECISION|REAL)\b/i.test(sqlCode)).toBe(false);
    expect(/\bDROP\s+(?:TABLE|TYPE|INDEX)\b/i.test(sqlCode)).toBe(false);
    for (const required of [
      'CREATE TYPE "CheckoutOrderStatus" AS ENUM (',
      'CREATE TYPE "CheckoutType" AS ENUM (',
      'CREATE TABLE "checkout_orders"',
      'CREATE TABLE "checkout_inspections"',
      'CREATE TABLE "checkout_inspection_items"',
      '"meter_reading" DECIMAL(14,2) NOT NULL',
      '"damage_amount" DECIMAL(14,2) NOT NULL',
      '"version" INTEGER NOT NULL DEFAULT 0',
      'CREATE UNIQUE INDEX "checkout_orders_checkout_no_key" ON "checkout_orders"("checkout_no");',
      'CREATE UNIQUE INDEX "checkout_orders_contract_id_key" ON "checkout_orders"("contract_id");',
      'CREATE UNIQUE INDEX "checkout_inspections_checkout_id_inspection_version_key" ON "checkout_inspections"("checkout_id", "inspection_version");',
      'CREATE UNIQUE INDEX "checkout_inspections_checkout_id_idempotency_key_key" ON "checkout_inspections"("checkout_id", "idempotency_key");',
      'CREATE UNIQUE INDEX "checkout_inspection_items_evidence_file_id_key" ON "checkout_inspection_items"("evidence_file_id");',
      'CREATE INDEX "checkout_orders_project_id_status_idx" ON "checkout_orders"("project_id", "status");',
      'ALTER TABLE "checkout_orders" ADD CONSTRAINT "checkout_orders_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "checkout_orders" ADD CONSTRAINT "checkout_orders_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "checkout_orders" ADD CONSTRAINT "checkout_orders_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "checkout_orders" ADD CONSTRAINT "checkout_orders_trigger_record_id_fkey" FOREIGN KEY ("trigger_record_id") REFERENCES "checkout_trigger_records"("id") ON DELETE SET NULL ON UPDATE CASCADE;',
      'ALTER TABLE "checkout_inspections" ADD CONSTRAINT "checkout_inspections_checkout_id_fkey" FOREIGN KEY ("checkout_id") REFERENCES "checkout_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "checkout_inspection_items" ADD CONSTRAINT "checkout_inspection_items_inspection_id_fkey" FOREIGN KEY ("inspection_id") REFERENCES "checkout_inspections"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "checkout_inspection_items" ADD CONSTRAINT "checkout_inspection_items_handover_item_id_fkey" FOREIGN KEY ("handover_item_id") REFERENCES "move_in_handover_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;',
    ]) {
      expect(sqlCode.includes(required)).toBe(true);
    }
  });
});
