import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

const PRISMA_DIR = path.resolve(__dirname, '../../prisma');
const SCHEMA_PATH = path.join(PRISMA_DIR, 'schema.prisma');
const MIGRATION_SQL_PATH = path.join(
  PRISMA_DIR,
  'migrations/20261208120000_add_contract_filing_log_tables/migration.sql',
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

describe('RQ-006 住建备案/公安备案/合同生命周期留痕表 Prisma Schema 与迁移校验（§5.1 / §9.1 PR-3 第 3 组）', () => {
  it('DMMF 应包含三张只追加留痕表与合同生命周期动作枚举', () => {
    expect(enums.ContractLifecycleAction).toEqual([
      'CREATE',
      'AMEND',
      'RENEW',
      'TERMINATE',
      'RESCIND',
    ]);
    expect(byName.ContractHousingFilingLog.dbName).toBe('contract_housing_filing_logs');
    expect(byName.ContractPoliceFilingLog.dbName).toBe('contract_police_filing_logs');
    expect(byName.ContractLifecycleLog.dbName).toBe('contract_lifecycle_logs');
  });

  it('住建备案流水表应记录五态前后状态、备案号快照、操作者与发生时间', () => {
    expect(fieldsOf('ContractHousingFilingLog')).toMatchObject({
      projectId: { type: 'String', isRequired: true },
      contractId: { type: 'String', isRequired: true },
      fromStatus: { type: 'HousingFilingStatus', isRequired: true },
      toStatus: { type: 'HousingFilingStatus', isRequired: true },
      filingNoSnapshot: { type: 'String', isRequired: false },
      reason: { type: 'String', isRequired: false },
      actorType: { type: 'ActorType', isRequired: true, default: 'INTERNAL_STAFF' },
      actorId: { type: 'String', isRequired: true },
      actorNameMasked: { type: 'String', isRequired: true },
      occurredAt: { type: 'DateTime', isRequired: true },
      contract: { relationFromFields: ['contractId'], relationOnDelete: 'Cascade' },
    });
    expect(byName.ContractHousingFilingLog.uniqueFields).toEqual([]);
  });

  it('公安备案流水表应允许初始空状态、记录登记前后状态与操作者', () => {
    expect(fieldsOf('ContractPoliceFilingLog')).toMatchObject({
      projectId: { type: 'String', isRequired: true },
      contractId: { type: 'String', isRequired: true },
      fromStatus: { type: 'PoliceFilingStatus', isRequired: false },
      toStatus: { type: 'PoliceFilingStatus', isRequired: true },
      reason: { type: 'String', isRequired: false },
      actorType: { type: 'ActorType', isRequired: true, default: 'INTERNAL_STAFF' },
      actorId: { type: 'String', isRequired: true },
      actorNameMasked: { type: 'String', isRequired: true },
      occurredAt: { type: 'DateTime', isRequired: true },
      contract: { relationFromFields: ['contractId'], relationOnDelete: 'Cascade' },
    });
    expect(byName.ContractPoliceFilingLog.uniqueFields).toEqual([]);
  });

  it('合同生命周期流水表应记录动作、前后状态、目标合同、幂等键与唯一约束', () => {
    expect(fieldsOf('ContractLifecycleLog')).toMatchObject({
      projectId: { type: 'String', isRequired: true },
      contractId: { type: 'String', isRequired: true },
      action: { type: 'ContractLifecycleAction', isRequired: true },
      fromStatus: { type: 'ContractStatus', isRequired: false },
      toStatus: { type: 'ContractStatus', isRequired: true },
      targetContractId: { type: 'String', isRequired: false },
      reason: { type: 'String', isRequired: true },
      idempotencyKey: { type: 'String', isRequired: true },
      actorType: { type: 'ActorType', isRequired: true, default: 'INTERNAL_STAFF' },
      actorId: { type: 'String', isRequired: true },
      actorNameMasked: { type: 'String', isRequired: true },
      occurredAt: { type: 'DateTime', isRequired: true },
      contract: { relationFromFields: ['contractId'], relationOnDelete: 'Cascade' },
    });
    expect(byName.ContractLifecycleLog.uniqueFields).toEqual([['contractId', 'idempotencyKey']]);
  });

  it('schema.prisma 留痕表时间戳、只追加索引与红线应满足约定', () => {
    const schemaCode = stripComments(readChecked(SCHEMA_PATH), '//');
    expect(/\bFloat\b/.test(schemaCode)).toBe(false);
    expect(/\btenantId\b|\btenant_id\b/.test(schemaCode)).toBe(false);
    expect(/\b(?:store|city|company)(?:Id|Code|Name|_id|_code|_name)\b/.test(schemaCode)).toBe(false);
    for (const pattern of [
      /model\s+ContractHousingFilingLog\s*\{[\s\S]*?"occurred_at"\)\s+@db\.Timestamptz\(6\)[\s\S]*?@@index\(\[contractId, occurredAt\(sort: Asc\)\]\)[\s\S]*?@@map\("contract_housing_filing_logs"\)/,
      /model\s+ContractPoliceFilingLog\s*\{[\s\S]*?"occurred_at"\)\s+@db\.Timestamptz\(6\)[\s\S]*?@@index\(\[contractId, occurredAt\(sort: Asc\)\]\)[\s\S]*?@@map\("contract_police_filing_logs"\)/,
      /model\s+ContractLifecycleLog\s*\{[\s\S]*?@@unique\(\[contractId, idempotencyKey\]\)[\s\S]*?@@map\("contract_lifecycle_logs"\)/,
      /actorNameMasked\s+String\s+@map\("actor_name_masked"\)/,
    ]) {
      expect(pattern.test(schemaCode)).toBe(true);
    }
  });

  it('增量 migration.sql 只新增三张留痕表、枚举、索引与外键', () => {
    const sqlCode = stripComments(readChecked(MIGRATION_SQL_PATH), '--');
    expect(sqlCode.trim() === '').toBe(false);
    expect(/\b(FLOAT|DOUBLE\s+PRECISION|REAL)\b/i.test(sqlCode)).toBe(false);
    expect(/\bDROP\s+(?:TABLE|TYPE|INDEX)\b/i.test(sqlCode)).toBe(false);
    for (const required of [
      'CREATE TYPE "ContractLifecycleAction" AS ENUM (\'CREATE\', \'AMEND\', \'RENEW\', \'TERMINATE\', \'RESCIND\');',
      'CREATE TABLE "contract_housing_filing_logs"',
      'CREATE TABLE "contract_police_filing_logs"',
      'CREATE TABLE "contract_lifecycle_logs"',
      '"from_status" "HousingFilingStatus" NOT NULL',
      '"from_status" "PoliceFilingStatus",',
      '"from_status" "ContractStatus",',
      '"occurred_at" TIMESTAMPTZ(6) NOT NULL',
      'CREATE INDEX "contract_housing_filing_logs_contract_id_occurred_at_idx" ON "contract_housing_filing_logs"("contract_id", "occurred_at" ASC);',
      'CREATE INDEX "contract_police_filing_logs_contract_id_occurred_at_idx" ON "contract_police_filing_logs"("contract_id", "occurred_at" ASC);',
      'CREATE UNIQUE INDEX "contract_lifecycle_logs_contract_id_idempotency_key_key" ON "contract_lifecycle_logs"("contract_id", "idempotency_key");',
      'ALTER TABLE "contract_housing_filing_logs" ADD CONSTRAINT "contract_housing_filing_logs_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "contract_police_filing_logs" ADD CONSTRAINT "contract_police_filing_logs_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "contract_lifecycle_logs" ADD CONSTRAINT "contract_lifecycle_logs_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
    ]) {
      expect(sqlCode.includes(required)).toBe(true);
    }
  });
});
