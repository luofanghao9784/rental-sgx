import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

const PRISMA_DIR = path.resolve(__dirname, '../../prisma');
const SCHEMA_PATH = path.join(PRISMA_DIR, 'schema.prisma');
const MIGRATION_SQL_PATH = path.join(
  PRISMA_DIR,
  'migrations/20261208100000_add_contract_parameter_tables/migration.sql',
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

describe('RQ-006 合同参数配置与参数版本留痕增量表 Prisma Schema 与迁移校验（§5.1 / §9.1 PR-3 第 1 组）', () => {
  it('DMMF 应包含合同参数配置、参数版本留痕模型与付款方式枚举', () => {
    expect(enums.ContractPaymentMethod).toEqual(['QUARTERLY']);
    expect(byName.ContractParameterConfig.dbName).toBe('contract_parameter_configs');
    expect(byName.ContractParameterRevision.dbName).toBe('contract_parameter_revisions');
  });

  it('参数配置表应包含全部可配置业务参数、version 乐观锁与项目唯一约束', () => {
    expect(fieldsOf('ContractParameterConfig')).toMatchObject({
      projectId: { type: 'String', isRequired: true, isUnique: true },
      lessorName: { type: 'String', isRequired: true },
      entrustPartyId: { type: 'String', isRequired: false },
      leaseTermMonths: { type: 'Int', isRequired: true },
      paymentMethod: { type: 'ContractPaymentMethod', isRequired: true },
      payAheadDays: { type: 'Int', isRequired: true },
      depositAmount: { type: 'Decimal', isRequired: true },
      overdueDailyRate: { type: 'Decimal', isRequired: true },
      terminationOverdueDays: { type: 'Int', isRequired: true },
      depositRefundDays: { type: 'Int', isRequired: true },
      roundPartialMonthUp: { type: 'Boolean', isRequired: true },
      earnestAmount: { type: 'Decimal', isRequired: true },
      version: { type: 'Int', isRequired: true, default: 0 },
      project: { relationFromFields: ['projectId'], relationOnDelete: 'Cascade' },
      entrustParty: { relationFromFields: ['entrustPartyId'], relationOnDelete: 'SetNull' },
    });
    expect(byName.ContractParameterConfig.uniqueFields).toEqual([]);

    expect(fieldsOf('ContractParameterRevision')).toMatchObject({
      configId: { type: 'String', isRequired: true },
      version: { type: 'Int', isRequired: true },
      snapshot: { type: 'Json', isRequired: true },
      occurredAt: { type: 'DateTime', isRequired: true },
      config: { relationFromFields: ['configId'], relationOnDelete: 'Cascade' },
    });
    expect(byName.ContractParameterRevision.uniqueFields).toEqual([['configId', 'version']]);
  });

  it('schema.prisma 金额比率精度与红线命名应满足约定', () => {
    const schemaCode = stripComments(readChecked(SCHEMA_PATH), '//');
    expect(/\bFloat\b/.test(schemaCode)).toBe(false);
    expect(/\btenantId\b|\btenant_id\b/.test(schemaCode)).toBe(false);
    for (const pattern of [
      /model\s+ContractParameterConfig\s*\{[\s\S]*?depositAmount\s+Decimal\s+@map\("deposit_amount"\)\s+@db\.Decimal\(14, 2\)[\s\S]*?overdueDailyRate\s+Decimal\s+@map\("overdue_daily_rate"\)\s+@db\.Decimal\(14, 4\)[\s\S]*?earnestAmount\s+Decimal\s+@map\("earnest_amount"\)\s+@db\.Decimal\(14, 2\)[\s\S]*?@@map\("contract_parameter_configs"\)/,
      /model\s+ContractParameterRevision\s*\{[\s\S]*?snapshot\s+Json[\s\S]*?@@unique\(\[configId, version\]\)[\s\S]*?@@map\("contract_parameter_revisions"\)/,
    ]) {
      expect(pattern.test(schemaCode)).toBe(true);
    }
  });

  it('增量 migration.sql 只新增参数配置与版本留痕表、枚举、索引与检查约束', () => {
    const sqlCode = stripComments(readChecked(MIGRATION_SQL_PATH), '--');
    expect(sqlCode.trim() === '').toBe(false);
    expect(/\b(FLOAT|DOUBLE\s+PRECISION|REAL)\b/i.test(sqlCode)).toBe(false);
    expect(/\bDROP\s+(?:TABLE|TYPE|INDEX)\b/i.test(sqlCode)).toBe(false);
    for (const required of [
      'CREATE TYPE "ContractPaymentMethod" AS ENUM (\'QUARTERLY\');',
      'CREATE TABLE "contract_parameter_configs"',
      'CREATE TABLE "contract_parameter_revisions"',
      '"deposit_amount" DECIMAL(14,2) NOT NULL',
      '"overdue_daily_rate" DECIMAL(14,4) NOT NULL',
      '"earnest_amount" DECIMAL(14,2) NOT NULL',
      '"version" INTEGER NOT NULL DEFAULT 0',
      'CREATE UNIQUE INDEX "contract_parameter_configs_project_id_key" ON "contract_parameter_configs"("project_id");',
      'CREATE UNIQUE INDEX "contract_parameter_revisions_config_id_version_key" ON "contract_parameter_revisions"("config_id", "version");',
      'ALTER TABLE "contract_parameter_configs" ADD CONSTRAINT "contract_parameter_configs_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "contract_parameter_configs" ADD CONSTRAINT "contract_parameter_configs_entrust_party_id_fkey" FOREIGN KEY ("entrust_party_id") REFERENCES "entrust_parties"("id") ON DELETE SET NULL ON UPDATE CASCADE;',
      'CONSTRAINT "contract_parameter_configs_deposit_amount_non_negative_check" CHECK ("deposit_amount" >= 0)',
      'CONSTRAINT "contract_parameter_configs_overdue_daily_rate_check" CHECK ("overdue_daily_rate" >= 0)',
    ]) {
      expect(sqlCode.includes(required)).toBe(true);
    }
  });
});
