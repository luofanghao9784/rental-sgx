import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

const PRISMA_DIR = path.resolve(__dirname, '../../prisma');
const SCHEMA_PATH = path.join(PRISMA_DIR, 'schema.prisma');
const MIGRATION_SQL_PATH = path.join(PRISMA_DIR, 'migrations', '20261208090000_add_room_lifecycle_tables', 'migration.sql');

const stripComments = (src: string, prefix: string) =>
  src.split(/\r?\n/).map((l) => (l.includes(prefix) ? l.slice(0, l.indexOf(prefix)) : l)).join('\n');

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

const LIFECYCLE_ENUMS: Record<string, string[]> = {
  EarnestDepositStatus: ['HELD', 'OFFSET', 'REFUNDED', 'FORFEITED'],
  EarnestOffsetMode: ['RENT', 'DEPOSIT'],
  HandoverDoorLockStatus: ['PROVISIONED', 'FAILED_WITH_REMARK'],
  HandoverItemCondition: ['INTACT', 'DAMAGED'],
  ExchangeReasonCategory: ['HOUSE_ISSUE'],
  ExchangeChainStatus: ['INITIATED', 'APPROVED', 'SETTLED', 'CANCELLED'],
  CheckoutSettlementBranch: ['CONTRACT_EXPIRY', 'EARLY_TENANT_REASON', 'EARLY_HOUSE_ISSUE'],
};

const LIFECYCLE_MODELS: Record<string, string[]> = {
  RoomStatusHistory: [
    'id', 'projectId', 'roomId', 'fromStatus', 'toStatus', 'eventType', 'contractId', 'checkoutId',
    'actorType', 'actorId', 'actorNameMasked', 'reason', 'idempotencyKey', 'occurredAt', 'project', 'room',
  ],
  RoomEarnestDeposit: [
    'id', 'projectId', 'roomId', 'tenantRefId', 'amount', 'status', 'offsetMode', 'offsetContractId',
    'forfeitReason', 'receivedAt', 'settledAt', 'version', 'project', 'room', 'tenant',
  ],
  MoveInHandover: [
    'id', 'projectId', 'contractId', 'roomId', 'signedDate', 'meterReading', 'doorLockStatus', 'gatewayRefId',
    'remark', 'attachmentFileId', 'signerId', 'signerNameMasked', 'signedAt', 'version', 'project', 'room', 'items',
  ],
  MoveInHandoverItem: [
    'id', 'handoverId', 'sourceItemId', 'name', 'category', 'quantity', 'brandModel', 'condition', 'note', 'handover',
  ],
  RoomExchangeChain: [
    'id', 'projectId', 'sourceContractId', 'sourceRoomId', 'targetRoomId', 'targetContractId', 'checkoutTriggerId',
    'reasonCategory', 'houseIssueReason', 'evidenceFileId', 'serviceFee', 'chainStatus', 'version', 'createdAt',
    'updatedAt', 'project',
  ],
  CheckoutTriggerRecord: [
    'id', 'projectId', 'contractId', 'roomId', 'applyDate', 'expectedDate', 'noticeDays', 'earlyTermination',
    'settlementBranch', 'houseIssueReason', 'amountPendingConfirm', 'triggeredByActorType', 'triggeredByActorId',
    'version', 'createdAt', 'project',
  ],
};

const LIFECYCLE_TABLE_NAMES: Record<string, string> = {
  RoomStatusHistory: 'room_status_histories',
  RoomEarnestDeposit: 'room_earnest_deposits',
  MoveInHandover: 'move_in_handovers',
  MoveInHandoverItem: 'move_in_handover_items',
  RoomExchangeChain: 'room_exchange_chains',
  CheckoutTriggerRecord: 'checkout_trigger_records',
};

describe('RQ-004 房态全流程 Prisma Schema 与增量迁移校验', () => {
  it('DMMF 应包含 7 个房态流程枚举且复用 RoomStatus/ActorType/FurnitureCategory', () => {
    const enums = Object.fromEntries(Prisma.dmmf.datamodel.enums.map((e) => [e.name, e.values.map((v) => v.name)]));
    for (const [name, expected] of Object.entries(LIFECYCLE_ENUMS)) expect(enums[name]).toEqual(expected);
    expect(enums.RoomStatus).toEqual(['UNCLEARED', 'AVAILABLE', 'OCCUPIED', 'CHECKING_OUT']);
    expect(enums.ActorType).toEqual(['INTERNAL_STAFF', 'EXTERNAL_SUBJECT', 'SYSTEM']);
    expect(enums.FurnitureCategory).toEqual(['FURNITURE', 'APPLIANCE']);
  });

  it('DMMF 应定义 6 张房态增量表、字段、唯一约束与外键关系', () => {
    const byName = Object.fromEntries(Prisma.dmmf.datamodel.models.map((m) => [m.name, m]));
    for (const [model, table] of Object.entries(LIFECYCLE_TABLE_NAMES)) expect(byName[model]?.dbName).toBe(table);
    for (const [model, expectedFields] of Object.entries(LIFECYCLE_MODELS)) {
      expect(byName[model].fields.map((f) => f.name)).toEqual(expectedFields);
    }
    const fields = (n: string) => Object.fromEntries(byName[n].fields.map((f) => [f.name, f]));
    const h = fields('RoomStatusHistory');
    expect(h.fromStatus).toMatchObject({ type: 'RoomStatus', isRequired: true });
    expect(h.toStatus).toMatchObject({ type: 'RoomStatus', isRequired: true });
    expect(h.actorType).toMatchObject({ type: 'ActorType', isRequired: true });
    expect(h.contractId).toMatchObject({ type: 'String', isRequired: false });
    expect(h.room.relationFromFields).toEqual(['roomId']);
    expect(byName.RoomStatusHistory.uniqueFields).toEqual([['roomId', 'idempotencyKey']]);
    const d = fields('RoomEarnestDeposit');
    expect(d.tenantRefId).toMatchObject({ type: 'String', isRequired: true });
    expect(d.amount).toMatchObject({ type: 'Decimal', isRequired: true });
    expect(d.status).toMatchObject({ type: 'EarnestDepositStatus', isRequired: true });
    expect(d.offsetMode).toMatchObject({ type: 'EarnestOffsetMode', isRequired: false });
    expect(d.offsetMode.dbName).toBe('offset_mode');
    expect(d.version).toMatchObject({ type: 'Int', default: 0 });
    expect(d.tenant.relationFromFields).toEqual(['tenantRefId']);
    expect(byName.RoomEarnestDeposit.fields.filter((f) => f.isUnique).map((f) => f.name)).toEqual(['offsetContractId']);
    const mh = fields('MoveInHandover');
    expect(mh.meterReading).toMatchObject({ type: 'Decimal', isRequired: true });
    expect(mh.doorLockStatus).toMatchObject({ type: 'HandoverDoorLockStatus', isRequired: true });
    expect(mh.attachmentFileId).toMatchObject({ isUnique: true, isRequired: false });
    expect(byName.MoveInHandover.fields.filter((f) => f.isUnique).map((f) => f.name)).toEqual(['contractId', 'attachmentFileId']);
    const mi = fields('MoveInHandoverItem');
    expect(mi.category).toMatchObject({ type: 'FurnitureCategory', isRequired: true });
    expect(mi.condition).toMatchObject({ type: 'HandoverItemCondition', isRequired: true });
    expect(mi.quantity).toMatchObject({ type: 'Int', isRequired: true });
    expect(mi.handover.relationFromFields).toEqual(['handoverId']);
    const ec = fields('RoomExchangeChain');
    expect(ec.reasonCategory).toMatchObject({ type: 'ExchangeReasonCategory', isRequired: true });
    expect(ec.chainStatus).toMatchObject({ type: 'ExchangeChainStatus', isRequired: true });
    expect(ec.serviceFee).toMatchObject({ type: 'Decimal', isRequired: true, default: 0 });
    expect(ec.project.relationFromFields).toEqual(['projectId']);
    expect(byName.RoomExchangeChain.fields.filter((f) => f.isUnique).map((f) => f.name)).toEqual(
      ['sourceContractId', 'targetContractId', 'evidenceFileId'],
    );
    const ct = fields('CheckoutTriggerRecord');
    expect(ct.settlementBranch).toMatchObject({ type: 'CheckoutSettlementBranch', isRequired: true });
    expect(ct.triggeredByActorType).toMatchObject({ type: 'ActorType', isRequired: true });
    expect(ct.triggeredByActorId).toMatchObject({ type: 'String', isRequired: true });
    expect(byName.CheckoutTriggerRecord.fields.filter((f) => f.isUnique).map((f) => f.name)).toEqual(['contractId']);
    expect(fields('Room').roomStatusHistories.type).toBe('RoomStatusHistory');
    expect(fields('Room').roomEarnestDeposits.type).toBe('RoomEarnestDeposit');
    expect(fields('Room').moveInHandovers.type).toBe('MoveInHandover');
    expect(fields('Tenant').earnestDeposits.type).toBe('RoomEarnestDeposit');
    expect(fields('Project').roomExchangeChains.type).toBe('RoomExchangeChain');
  });

  it('schema.prisma 应使用 Decimal(14,2)、禁 Float/门店城市多租户列与明文证件手机号列', () => {
    const schemaCode = stripComments(readChecked(SCHEMA_PATH), '//');
    expect(/\bFloat\b/.test(schemaCode)).toBe(false);
    expect(/\b(?:store|city|tenant|company)(?:Id|Code|Name|_id|_code|_name)\b/i.test(schemaCode)).toBe(false);
    expect(/\btenant_?id\b/i.test(schemaCode)).toBe(false);
    expect(/\b(?:idCardNo|idCardNumber|id_card_no|phoneNumber|phone_number|realName|real_name)\b/.test(schemaCode)).toBe(false);
    expect(/tenantRefId\s+String\s+@map\("tenant_ref_id"\)/.test(schemaCode)).toBe(true);
    const blocks = {
      deposit: extractBlock(schemaCode, /model\s+RoomEarnestDeposit\b/),
      handover: extractBlock(schemaCode, /model\s+MoveInHandover\b/),
      exchange: extractBlock(schemaCode, /model\s+RoomExchangeChain\b/),
    };
    expect(/amount\s+Decimal\s+[^\n]*@db\.Decimal\(14,\s*2\)/.test(blocks.deposit)).toBe(true);
    expect(/meterReading\s+Decimal\s+[^\n]*@db\.Decimal\(14,\s*2\)/.test(blocks.handover)).toBe(true);
    expect(/serviceFee\s+Decimal\s+[^\n]*@default\(0(?:\.0{1,2})?\)[^\n]*@db\.Decimal\(14,\s*2\)/.test(blocks.exchange)).toBe(true);
    expect(/@@unique\(\[roomId,\s*idempotencyKey\]\)/.test(extractBlock(schemaCode, /model\s+RoomStatusHistory\b/))).toBe(true);
    expect(/@@index\(\[projectId,\s*roomId,\s*occurredAt\(sort:\s*Asc\)\]\)/.test(extractBlock(schemaCode, /model\s+RoomStatusHistory\b/))).toBe(true);
    expect(/@@index\(\[projectId,\s*roomId,\s*status\]\)/.test(blocks.deposit)).toBe(true);
    expect(/@@index\(\[projectId,\s*chainStatus\]\)/.test(blocks.exchange)).toBe(true);
    expect(/@@index\(\[handoverId\]\)/.test(extractBlock(schemaCode, /model\s+MoveInHandoverItem\b/))).toBe(true);
    expect(/@@index\(\[projectId,\s*roomId\]\)/.test(extractBlock(schemaCode, /model\s+CheckoutTriggerRecord\b/))).toBe(true);
  });

  it('增量 migration.sql 应仅新增 6 张房态表与 7 个枚举，含部分唯一索引与 service_fee CHECK', () => {
    const sqlCode = stripComments(readChecked(MIGRATION_SQL_PATH), '--');
    expect(sqlCode.trim() === '').toBe(false);
    expect(/\b(FLOAT|DOUBLE\s+PRECISION|REAL)\b/i.test(sqlCode)).toBe(false);
    expect(/\bDROP\s+(?:TABLE|TYPE|INDEX)\b/i.test(sqlCode)).toBe(false);
    expect(/\btenant_id\b/i.test(sqlCode)).toBe(false);
    expect(/\b(?:store|city|tenant|company)(?:_id|_code|_name)\b/i.test(sqlCode)).toBe(false);
    const existingTables = [
      'projects', 'buildings', 'rooms', 'file_assets', 'staff_accounts', 'tenants', 'tenant_households',
      'tenant_cohabitants', 'pricing_rules', 'room_pricings', 'audit_logs',
    ];
    for (const t of existingTables) expect(new RegExp('CREATE\\s+TABLE\\s+"' + t + '"').test(sqlCode)).toBe(false);
    for (const e of Object.keys(LIFECYCLE_ENUMS)) expect(new RegExp('CREATE\\s+TYPE\\s+"' + e + '"\\s+AS\\s+ENUM').test(sqlCode)).toBe(true);
    for (const table of Object.values(LIFECYCLE_TABLE_NAMES)) {
      expect(new RegExp('CREATE\\s+TABLE\\s+"' + table + '"').test(sqlCode)).toBe(true);
    }
    expect(/"amount"\s+(?:DECIMAL|NUMERIC)\(14,\s*2\)\s+NOT\s+NULL/i.test(sqlCode)).toBe(true);
    expect(/"meter_reading"\s+(?:DECIMAL|NUMERIC)\(14,\s*2\)\s+NOT\s+NULL/i.test(sqlCode)).toBe(true);
    expect(/"service_fee"\s+(?:DECIMAL|NUMERIC)\(14,\s*2\)\s+NOT\s+NULL/i.test(sqlCode)).toBe(true);
    expect(/"occurred_at"\s+TIMESTAMPTZ\(6\)\s+NOT\s+NULL/i.test(sqlCode)).toBe(true);
    expect(/"signed_date"\s+DATE\s+NOT\s+NULL/i.test(sqlCode)).toBe(true);
    expect(/"tenant_ref_id"\s+UUID\s+NOT\s+NULL/i.test(sqlCode)).toBe(true);
    expect(/"version"\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+0/i.test(sqlCode)).toBe(true);
    const uniqueIndexes = [
      ['room_status_histories', '"room_id", "idempotency_key"'],
      ['room_earnest_deposits', '"offset_contract_id"'],
      ['move_in_handovers', '"contract_id"'],
      ['move_in_handovers', '"attachment_file_id"'],
      ['room_exchange_chains', '"source_contract_id"'],
      ['room_exchange_chains', '"target_contract_id"'],
      ['room_exchange_chains', '"evidence_file_id"'],
      ['checkout_trigger_records', '"contract_id"'],
    ];
    for (const [table, cols] of uniqueIndexes) {
      expect(new RegExp('CREATE\\s+UNIQUE\\s+INDEX\\s+"[^"]+"\\s+ON\\s+"' + table + '"\\(' + cols + '\\)').test(sqlCode)).toBe(true);
    }
    expect(/CREATE\s+UNIQUE\s+INDEX\s+"room_earnest_deposits_room_id_held_key"\s+ON\s+"room_earnest_deposits"\("room_id"\)\s+WHERE\s+"status"\s*=\s*'HELD'/.test(sqlCode)).toBe(true);
    expect(/CREATE\s+UNIQUE\s+INDEX\s+"room_exchange_chains_target_room_id_active_key"\s+ON\s+"room_exchange_chains"\("target_room_id"\)\s+WHERE\s+"chain_status"\s+IN\s+\('INITIATED',\s*'APPROVED'\)/.test(sqlCode)).toBe(true);
    expect(/CONSTRAINT\s+"room_exchange_chains_service_fee_non_negative_check"\s+CHECK\s*\(\s*"service_fee"\s*>=\s*0\s*\)/.test(sqlCode)).toBe(true);
    const foreignKeys = [
      ['room_status_histories', 'project_id', 'projects'],
      ['room_status_histories', 'room_id', 'rooms'],
      ['room_earnest_deposits', 'project_id', 'projects'],
      ['room_earnest_deposits', 'room_id', 'rooms'],
      ['room_earnest_deposits', 'tenant_ref_id', 'tenants'],
      ['move_in_handovers', 'project_id', 'projects'],
      ['move_in_handovers', 'room_id', 'rooms'],
      ['move_in_handover_items', 'handover_id', 'move_in_handovers'],
      ['room_exchange_chains', 'project_id', 'projects'],
      ['checkout_trigger_records', 'project_id', 'projects'],
    ];
    for (const [child, col, parent] of foreignKeys) {
      const fkPattern = 'ALTER\\s+TABLE\\s+"' + child + '"\\s+ADD\\s+CONSTRAINT\\s+"[^"]+"\\s+FOREIGN\\s+KEY\\s*\\("' + col + '"\\)\\s+REFERENCES\\s+"' + parent + '"\\("id"\\)';
      expect(new RegExp(fkPattern).test(sqlCode)).toBe(true);
    }
  });
});
