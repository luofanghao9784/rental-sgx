import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

const PRISMA_DIR = path.resolve(__dirname, '../../prisma');
const MIGRATION_SQL_PATH = path.join(PRISMA_DIR, 'migrations', '20261208200000_add_work_order_tables', 'migration.sql');

const readChecked = (filePath: string): string => {
  expect(existsSync(filePath)).toBe(true);
  return readFileSync(filePath, 'utf8');
};

const WORK_ORDER_ENUMS: Record<string, string[]> = {
  WorkOrderCategory: ['REPAIR'],
  WorkOrderSource: ['WECHAT_TENANT', 'INTERNAL_STAFF'],
  WorkOrderStatus: ['PENDING_ACCEPTANCE', 'IN_PROGRESS', 'COMPLETED'],
  WorkOrderResponsibility: ['TENANT_LIABILITY', 'LANDLORD_LIABILITY'],
  WorkOrderAttachmentStage: ['REPORT', 'COMPLETION'],
};

describe('RQ-010 报修工单 Prisma Schema 与增量迁移校验', () => {
  it('DMMF 应包含报修工单 5 个枚举且取值与规格一致', () => {
    const enums = Object.fromEntries(Prisma.dmmf.datamodel.enums.map((e) => [e.name, e.values.map((v) => v.name)]));
    for (const [name, expected] of Object.entries(WORK_ORDER_ENUMS)) expect(enums[name]).toEqual(expected);
  });

  it('DMMF 应定义 work_orders 与 work_order_attachments 两张增量表', () => {
    const byName = Object.fromEntries(Prisma.dmmf.datamodel.models.map((m) => [m.name, m]));
    expect([
      ['WorkOrder', byName.WorkOrder?.dbName],
      ['WorkOrderAttachment', byName.WorkOrderAttachment?.dbName],
    ]).toEqual([
      ['WorkOrder', 'work_orders'],
      ['WorkOrderAttachment', 'work_order_attachments'],
    ]);
  });

  it('work_orders 字段约束：三级 UUID 归属、状态默认值、责任判定与维修费可空、版本与幂等唯一键', () => {
    const model = Prisma.dmmf.datamodel.models.find((m) => m.name === 'WorkOrder');
    expect(model === undefined).toBe(false);
    if (!model) throw new Error('WorkOrder model missing');
    const fields = Object.fromEntries(model.fields.map((f) => [f.name, f]));
    expect(fields.orderNo).toMatchObject({ type: 'String', isRequired: true, isUnique: true });
    expect(fields.orderCategory).toMatchObject({ type: 'WorkOrderCategory', isRequired: true, default: 'REPAIR' });
    expect(fields.status).toMatchObject({ type: 'WorkOrderStatus', isRequired: true, default: 'PENDING_ACCEPTANCE' });
    for (const field of ['projectId', 'buildingId', 'roomId']) expect(fields[field]).toMatchObject({ type: 'String', isRequired: true });
    expect(fields.contractId).toMatchObject({ type: 'String', isRequired: false });
    expect(fields.description).toMatchObject({ type: 'String', isRequired: true });
    expect(fields.responsibilityType).toMatchObject({ type: 'WorkOrderResponsibility', isRequired: false });
    expect(fields.judgedByNameMasked).toMatchObject({ type: 'String', isRequired: false });
    expect(fields.judgedAt).toMatchObject({ type: 'DateTime', isRequired: false });
    expect(fields.repairFeeAmount).toMatchObject({ type: 'Decimal', isRequired: false });
    expect(fields.version).toMatchObject({ type: 'Int', isRequired: true, default: 0 });
    expect(fields.updatedAt).toMatchObject({ type: 'DateTime', isRequired: true, isUpdatedAt: true });
    expect(model.uniqueFields).toContainEqual(['projectId', 'submittedByActorType', 'submittedByActorId', 'idempotencyKey']);
  });

  it('work_order_attachments 通过外键级联绑定工单，fileId 全局唯一', () => {
    const model = Prisma.dmmf.datamodel.models.find((m) => m.name === 'WorkOrderAttachment');
    expect(model === undefined).toBe(false);
    if (!model) throw new Error('WorkOrderAttachment model missing');
    const fields = Object.fromEntries(model.fields.map((f) => [f.name, f]));
    expect(fields.fileId).toMatchObject({ type: 'String', isRequired: true, isUnique: true });
    expect(fields.stage).toMatchObject({ type: 'WorkOrderAttachmentStage', isRequired: true });
    expect(fields.workOrder).toMatchObject({ kind: 'object', isRequired: true, relationFromFields: ['workOrderId'] });
  });

  it('迁移 SQL 应创建枚举/两张表/索引/外键与维修费非负 CHECK 约束', () => {
    const sql = readChecked(MIGRATION_SQL_PATH);
    expect(sql).toContain('CREATE TYPE "WorkOrderCategory" AS ENUM');
    expect(sql).toContain('CREATE TYPE "WorkOrderStatus" AS ENUM');
    expect(sql).toContain('CREATE TYPE "WorkOrderSource" AS ENUM');
    expect(sql).toContain('CREATE TYPE "WorkOrderResponsibility" AS ENUM');
    expect(sql).toContain('CREATE TYPE "WorkOrderAttachmentStage" AS ENUM');
    expect(sql).toContain('CREATE TABLE "work_orders"');
    expect(sql).toContain('CREATE TABLE "work_order_attachments"');
    expect(sql).toMatch(/"repair_fee_amount" DECIMAL\(14,2\)/);
    expect(sql).toContain('CONSTRAINT "work_orders_repair_fee_amount_non_negative_check" CHECK ("repair_fee_amount" IS NULL OR "repair_fee_amount" >= 0)');
    expect(sql).toContain('CONSTRAINT "work_orders_version_non_negative_check" CHECK ("version" >= 0)');
    expect(sql).toMatch(/CREATE UNIQUE INDEX "work_orders_[a-z_]+_key"/);
    expect(sql).toMatch(/CREATE INDEX "work_orders_project_id_status_submitted_at_idx"/);
    expect(sql).toMatch(/CREATE INDEX "work_orders_room_id_status_idx"/);
    expect(sql).toContain('CREATE UNIQUE INDEX "work_order_attachments_file_id_key"');
    expect(sql).toContain('CONSTRAINT "work_order_attachments_work_order_id_fkey" FOREIGN KEY ("work_order_id") REFERENCES "work_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE');
    expect(sql.includes('work_orders_project_id_fkey')).toBe(false);
  });
});
