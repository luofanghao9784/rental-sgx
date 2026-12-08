import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

const PRISMA_DIR = path.resolve(__dirname, '../../prisma');
const SCHEMA_PATH = path.join(PRISMA_DIR, 'schema.prisma');
const MIGRATION_SQL_PATH = path.join(
  PRISMA_DIR,
  'migrations/20261208180000_add_checkout_settlement_tables/migration.sql',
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

describe('RQ-011 退租结算、审批与退款增量表 Prisma Schema 与迁移校验（§5.1 / §9.1 PR-3 第 2 组）', () => {
  it('DMMF 应包含结算/审批节点/审批日志/退款记录模型与三个枚举', () => {
    expect(enums.CheckoutApprovalStatus).toEqual(['PENDING', 'APPROVED', 'REJECTED']);
    expect(enums.CheckoutApprovalAction).toEqual(['APPROVE', 'REJECT', 'RESUBMIT']);
    expect(enums.CheckoutRefundMode).toEqual(['ORIGINAL_ACCOUNT', 'EXCHANGE_TRANSFER']);
    expect(byName.CheckoutSettlement.dbName).toBe('checkout_settlements');
    expect(byName.CheckoutApprovalNode.dbName).toBe('checkout_approval_nodes');
    expect(byName.CheckoutApprovalLog.dbName).toBe('checkout_approval_logs');
    expect(byName.CheckoutRefundRecord.dbName).toBe('checkout_refund_records');
  });

  it('结算表应为一单一结算、金额 Decimal(14,2)、交换服务费默认 0', () => {
    expect(fieldsOf('CheckoutSettlement')).toMatchObject({
      projectId: { type: 'String', isRequired: true },
      checkoutId: { type: 'String', isRequired: true, isUnique: true },
      inspectionVersion: { type: 'Int', isRequired: true },
      depositAmount: { type: 'Decimal', isRequired: true },
      unpaidRentFee: { type: 'Decimal', isRequired: true },
      overdueFee: { type: 'Decimal', isRequired: true },
      cleaningFee: { type: 'Decimal', isRequired: true },
      damageFee: { type: 'Decimal', isRequired: true },
      exchangeServiceFee: { type: 'Decimal', isRequired: true, default: 0 },
      deductionTotal: { type: 'Decimal', isRequired: true },
      electricBalance: { type: 'Decimal', isRequired: true },
      unearnedRentRefund: { type: 'Decimal', isRequired: true },
      refundableAmount: { type: 'Decimal', isRequired: true },
      supplementAmount: { type: 'Decimal', isRequired: true },
      version: { type: 'Int', isRequired: true, default: 0 },
      checkout: { relationFromFields: ['checkoutId'], relationOnDelete: 'Cascade' },
    });
  });

  it('审批节点与审批日志应保留节点顺序唯一、幂等键唯一与角色枚举', () => {
    expect(fieldsOf('CheckoutApprovalNode')).toMatchObject({
      projectId: { type: 'String', isRequired: true },
      checkoutId: { type: 'String', isRequired: true },
      nodeOrder: { type: 'Int', isRequired: true },
      roleCode: { type: 'InternalRoleCode', isRequired: true },
      status: { type: 'CheckoutApprovalStatus', isRequired: true, default: 'PENDING' },
      actorId: { type: 'String', isRequired: false },
      actorNameMasked: { type: 'String', isRequired: false },
      comment: { type: 'String', isRequired: false },
      actedAt: { type: 'DateTime', isRequired: false },
      version: { type: 'Int', isRequired: true, default: 0 },
      checkout: { relationFromFields: ['checkoutId'], relationOnDelete: 'Cascade' },
    });
    expect(byName.CheckoutApprovalNode.uniqueFields).toEqual([['checkoutId', 'nodeOrder']]);

    expect(fieldsOf('CheckoutApprovalLog')).toMatchObject({
      projectId: { type: 'String', isRequired: true },
      checkoutId: { type: 'String', isRequired: true },
      nodeOrder: { type: 'Int', isRequired: true },
      action: { type: 'CheckoutApprovalAction', isRequired: true },
      actorId: { type: 'String', isRequired: true },
      actorNameMasked: { type: 'String', isRequired: true },
      comment: { type: 'String', isRequired: true },
      idempotencyKey: { type: 'String', isRequired: true },
      occurredAt: { type: 'DateTime', isRequired: true },
      checkout: { relationFromFields: ['checkoutId'], relationOnDelete: 'Cascade' },
    });
    expect(byName.CheckoutApprovalLog.uniqueFields).toEqual([['checkoutId', 'idempotencyKey']]);
  });

  it('退款记录应为一单一退款、幂等键唯一并保留原账户快照', () => {
    expect(fieldsOf('CheckoutRefundRecord')).toMatchObject({
      projectId: { type: 'String', isRequired: true },
      checkoutId: { type: 'String', isRequired: true, isUnique: true },
      refundMode: { type: 'CheckoutRefundMode', isRequired: true },
      refundAmount: { type: 'Decimal', isRequired: true },
      transferDepositAmount: { type: 'Decimal', isRequired: true },
      transferRentAmount: { type: 'Decimal', isRequired: true },
      actualCollectAmount: { type: 'Decimal', isRequired: true },
      originalAccountSnapshot: { type: 'String', isRequired: true },
      operatorId: { type: 'String', isRequired: true },
      operatorNameMasked: { type: 'String', isRequired: true },
      refundedAt: { type: 'DateTime', isRequired: true },
      idempotencyKey: { type: 'String', isRequired: true, isUnique: true },
      checkout: { relationFromFields: ['checkoutId'], relationOnDelete: 'Cascade' },
    });
  });

  it('schema.prisma 金额精度、时间戳时区与红线命名应满足约定', () => {
    const schemaCode = stripComments(readChecked(SCHEMA_PATH), '//');
    expect(/\bFloat\b/.test(schemaCode)).toBe(false);
    expect(/\btenantId\b|\btenant_id\b/.test(schemaCode)).toBe(false);
    for (const amountField of [
      'depositAmount',
      'unpaidRentFee',
      'overdueFee',
      'cleaningFee',
      'damageFee',
      'deductionTotal',
      'electricBalance',
      'unearnedRentRefund',
      'refundableAmount',
      'supplementAmount',
    ]) {
      expect(
        new RegExp(`\\s${amountField}\\s+Decimal\\s+@map\\([^)]*\\)\\s+@db\\.Decimal\\(14, 2\\)`).test(
          schemaCode,
        ),
      ).toBe(true);
    }
    expect(
      /model\s+CheckoutSettlement\s*\{[\s\S]*?exchangeServiceFee\s+Decimal\s+@default\(0\.00\)\s+@map\("exchange_service_fee"\)\s+@db\.Decimal\(14, 2\)[\s\S]*?version\s+Int\s+@default\(0\)[\s\S]*?@@map\("checkout_settlements"\)/.test(
        schemaCode,
      ),
    ).toBe(true);
    expect(
      /model\s+CheckoutApprovalLog\s*\{[\s\S]*?occurredAt\s+DateTime\s+@map\("occurred_at"\)\s+@db\.Timestamptz\(6\)[\s\S]*?@@unique\(\[checkoutId, idempotencyKey\]\)[\s\S]*?@@map\("checkout_approval_logs"\)/.test(
        schemaCode,
      ),
    ).toBe(true);
    expect(
      /model\s+CheckoutRefundRecord\s*\{[\s\S]*?refundedAt\s+DateTime\s+@map\("refunded_at"\)\s+@db\.Timestamptz\(6\)[\s\S]*?@@map\("checkout_refund_records"\)/.test(
        schemaCode,
      ),
    ).toBe(true);
  });

  it('增量 migration.sql 只新增结算/审批/退款表、枚举、索引、外键与必要 CHECK', () => {
    const sqlCode = stripComments(readChecked(MIGRATION_SQL_PATH), '--');
    expect(/\b(FLOAT|DOUBLE\s+PRECISION|REAL)\b/i.test(sqlCode)).toBe(false);
    expect(/\bDROP\s+(?:TABLE|TYPE|INDEX)\b/i.test(sqlCode)).toBe(false);
    for (const required of [
      'CREATE TYPE "CheckoutApprovalAction" AS ENUM (',
      'CREATE TYPE "CheckoutApprovalStatus" AS ENUM (',
      'CREATE TYPE "CheckoutRefundMode" AS ENUM (',
      'CREATE TABLE "checkout_settlements"',
      'CREATE TABLE "checkout_approval_nodes"',
      'CREATE TABLE "checkout_approval_logs"',
      'CREATE TABLE "checkout_refund_records"',
      '"exchange_service_fee" DECIMAL(14,2) NOT NULL DEFAULT 0.00',
      '"version" INTEGER NOT NULL DEFAULT 0',
      'CONSTRAINT "checkout_settlements_exchange_service_fee_zero_check" CHECK ("exchange_service_fee" = 0)',
      'CREATE UNIQUE INDEX "checkout_settlements_checkout_id_key" ON "checkout_settlements"("checkout_id");',
      'CREATE UNIQUE INDEX "checkout_approval_nodes_checkout_id_node_order_key" ON "checkout_approval_nodes"("checkout_id", "node_order");',
      'CREATE UNIQUE INDEX "checkout_approval_logs_checkout_id_idempotency_key_key" ON "checkout_approval_logs"("checkout_id", "idempotency_key");',
      'CREATE UNIQUE INDEX "checkout_refund_records_checkout_id_key" ON "checkout_refund_records"("checkout_id");',
      'CREATE UNIQUE INDEX "checkout_refund_records_idempotency_key_key" ON "checkout_refund_records"("idempotency_key");',
      'ALTER TABLE "checkout_settlements" ADD CONSTRAINT "checkout_settlements_checkout_id_fkey" FOREIGN KEY ("checkout_id") REFERENCES "checkout_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "checkout_approval_nodes" ADD CONSTRAINT "checkout_approval_nodes_checkout_id_fkey" FOREIGN KEY ("checkout_id") REFERENCES "checkout_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "checkout_approval_logs" ADD CONSTRAINT "checkout_approval_logs_checkout_id_fkey" FOREIGN KEY ("checkout_id") REFERENCES "checkout_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "checkout_refund_records" ADD CONSTRAINT "checkout_refund_records_checkout_id_fkey" FOREIGN KEY ("checkout_id") REFERENCES "checkout_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
    ]) {
      expect(sqlCode.includes(required)).toBe(true);
    }
  });
});
