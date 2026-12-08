import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

const PRISMA_DIR = path.resolve(__dirname, '../../prisma');
const SCHEMA_PATH = path.join(PRISMA_DIR, 'schema.prisma');
const MIGRATION_SQL_PATH = path.join(PRISMA_DIR, 'migrations', '20261208030000_add_property_archive_tables', 'migration.sql');

const stripComments = (src: string, prefix: string) =>
  src.split(/\r?\n/).map((l) => (l.includes(prefix) ? l.slice(0, l.indexOf(prefix)) : l)).join('\n');

const readChecked = (filePath: string): string => {
  expect(existsSync(filePath)).toBe(true);
  return readFileSync(filePath, 'utf8');
};

function extractBlock(source: string, headerPattern: RegExp): string {
  const match = headerPattern.exec(source);
  expect(match === null).toBe(false);
  if (!match) throw new Error(`Missing block for ${headerPattern.source}`);
  const openBrace = source.indexOf('{', match.index);
  for (let i = openBrace, depth = 0; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}' && --depth === 0) return source.slice(openBrace + 1, i);
  }
  throw new Error(`Unclosed block for ${headerPattern.source}`);
}

const PROPERTY_ENUMS: Record<string, string[]> = {
  RoomLayoutType: ['TWO_BEDROOM', 'THREE_BEDROOM'],
  RoomStatus: ['UNCLEARED', 'AVAILABLE', 'OCCUPIED', 'CHECKING_OUT'],
  BroadbandPaymentMethod: ['UNIFIED', 'TENANT_SELF'],
  BroadbandStatus: ['NOT_OPENED', 'ACTIVE', 'SUSPENDED', 'CANCELLED'],
  DoorLockStatus: ['NOT_PROVISIONED', 'ACTIVE', 'REVOKED'],
  FurnitureCategory: ['FURNITURE', 'APPLIANCE'],
  FurnitureItemStatus: ['PENDING', 'CONFIGURED'],
  BroadbandAction: ['OPEN', 'SUSPEND', 'CANCEL'],
  DoorLockAction: ['GRANT', 'REVOKE'],
  DoorLockGatewayResult: ['SUCCESS', 'TIMEOUT', 'FAILED'],
};

describe('RQ-002 房源三级档案 Prisma Schema 与增量迁移校验', () => {
  it('DMMF 应包含房源档案 10 个枚举且 RoomStatus 预留 CHECKING_OUT', () => {
    const enums = Object.fromEntries(Prisma.dmmf.datamodel.enums.map((e) => [e.name, e.values.map((v) => v.name)]));
    for (const [name, expected] of Object.entries(PROPERTY_ENUMS)) expect(enums[name]).toEqual(expected);
    expect(enums.RoomStatus.includes('CHECKING_OUT')).toBe(true);
  });

  it('DMMF 应定义 7 张房源档案表、外键、唯一约束且 Room 严禁存在 vacantDays/vacant_days', () => {
    const byName = Object.fromEntries(Prisma.dmmf.datamodel.models.map((m) => [m.name, m]));
    expect(['Project', 'Building', 'Room', 'RoomFurnitureItem', 'RoomBroadbandEvent', 'RoomDoorLockEvent', 'ProjectHandoverBatch'].map((n) => [n, byName[n]?.dbName])).toEqual([
      ['Project', 'projects'], ['Building', 'buildings'], ['Room', 'rooms'], ['RoomFurnitureItem', 'room_furniture_items'],
      ['RoomBroadbandEvent', 'room_broadband_events'], ['RoomDoorLockEvent', 'room_door_lock_events'], ['ProjectHandoverBatch', 'project_handover_batches'],
    ]);
    const fields = (n: string) => Object.fromEntries(byName[n].fields.map((f) => [f.name, f]));

    const p = fields('Project');
    expect(p.code).toMatchObject({ isUnique: true, isRequired: true });
    expect(p.contractedAreaSqm).toMatchObject({ type: 'Decimal', isRequired: true });
    expect(p.cumulativeHandoverAreaSqm).toMatchObject({ type: 'Decimal', default: 0 });
    expect(p.occupancyTarget).toMatchObject({ type: 'Decimal', isRequired: false });
    expect(p.version).toMatchObject({ type: 'Int', default: 0 });

    const b = fields('Building');
    expect(b.version).toMatchObject({ type: 'Int', default: 0 });
    expect(b.project.relationFromFields).toEqual(['projectId']);
    expect(byName.Building.uniqueFields).toEqual([['projectId', 'code']]);

    const r = fields('Room');
    expect(Object.keys(r).includes('vacantDays')).toBe(false);
    expect(Object.keys(r).includes('vacant_days')).toBe(false);
    expect(r.areaSqm).toMatchObject({ type: 'Decimal', isRequired: true });
    expect(r.areaPending).toMatchObject({ type: 'Boolean', default: true });
    expect(r.isFurnishedDecoration).toMatchObject({ type: 'Boolean', default: true });
    expect(r.status).toMatchObject({ type: 'RoomStatus', default: 'UNCLEARED' });
    expect(r.readiness).toMatchObject({ type: 'Boolean', default: false });
    expect(r.furnitureVersion).toMatchObject({ type: 'Int', default: 0 });
    expect(r.broadbandPaymentMethod).toMatchObject({ type: 'BroadbandPaymentMethod', isRequired: false });
    expect(r.broadbandStatus).toMatchObject({ type: 'BroadbandStatus', default: 'NOT_OPENED' });
    expect(r.doorLockStatus).toMatchObject({ type: 'DoorLockStatus', default: 'NOT_PROVISIONED' });
    expect(r.version).toMatchObject({ type: 'Int', default: 0 });
    expect(r.project.relationFromFields).toEqual(['projectId']);
    expect(r.building.relationFromFields).toEqual(['buildingId']);
    expect(byName.Room.uniqueFields).toEqual([['projectId', 'roomNumber'], ['buildingId', 'floor', 'unitNo']]);

    const f = fields('RoomFurnitureItem');
    expect(f.status).toMatchObject({ type: 'FurnitureItemStatus', default: 'PENDING' });
    expect(f.referenceValue).toMatchObject({ type: 'Decimal', isRequired: false });
    expect(f.isDraftSample).toMatchObject({ type: 'Boolean', default: true });
    expect(f.room.relationFromFields).toEqual(['roomId']);
    expect(byName.RoomFurnitureItem.uniqueFields).toEqual([['roomId', 'name']]);

    const bb = fields('RoomBroadbandEvent');
    expect(bb.action).toMatchObject({ type: 'BroadbandAction', isRequired: true });
    expect(bb.paymentMethod).toMatchObject({ type: 'BroadbandPaymentMethod', isRequired: true });
    expect(bb.room.relationFromFields).toEqual(['roomId']);

    const dl = fields('RoomDoorLockEvent');
    expect(dl.action).toMatchObject({ type: 'DoorLockAction', isRequired: true });
    expect(dl.gatewayResult).toMatchObject({ type: 'DoorLockGatewayResult', isRequired: true });
    expect(dl.room.relationFromFields).toEqual(['roomId']);

    const hb = fields('ProjectHandoverBatch');
    expect(hb.areaSqm).toMatchObject({ type: 'Decimal', isRequired: true });
    expect(hb.cumulativeAreaSqm).toMatchObject({ type: 'Decimal', isRequired: true });
    expect(hb.attachmentFileId).toMatchObject({ isUnique: true, isRequired: false });
    expect(hb.project.relationFromFields).toEqual(['projectId']);
    expect(byName.ProjectHandoverBatch.uniqueFields).toEqual([['projectId', 'handoverDate'], ['projectId', 'batchNo']]);
  });

  it('schema.prisma 应严格使用 Decimal(14,2)/(14,4)、禁止 Float 与门店/城市/多租户列及 vacant_days', () => {
    const schemaCode = stripComments(readChecked(SCHEMA_PATH), '//');
    expect(/\bFloat\b/.test(schemaCode)).toBe(false);
    expect(/\bvacant_days\b|\bvacantDays\b/i.test(schemaCode)).toBe(false);
    expect(/\b(?:store|city|tenant|company)(?:Id|Code|Name|_id|_code|_name)\b/i.test(schemaCode)).toBe(false);

    const pBlock = extractBlock(schemaCode, /model\s+Project\b/);
    for (const col of ['contractedAreaSqm', 'cumulativeHandoverAreaSqm', 'firstBatchPriceLow', 'firstBatchPriceHigh', 'electricityUnitPrice']) {
      expect(new RegExp(`${col}\\s+Decimal\\??\\s+[^\\n]*@db\\.Decimal\\(14,\\s*2\\)`).test(pBlock)).toBe(true);
    }
    expect(/occupancyTarget\s+Decimal\?\s+[^\n]*@db\.Decimal\(14,\s*4\)/.test(pBlock)).toBe(true);
    const rBlock = extractBlock(schemaCode, /model\s+Room\b/);
    expect(/areaSqm\s+Decimal\s+[^\n]*@db\.Decimal\(14,\s*2\)/.test(rBlock)).toBe(true);
    expect(/@@index\(\[projectId,\s*buildingId\]\)/.test(rBlock)).toBe(true);
    expect(/referenceValue\s+Decimal\?\s+[^\n]*@db\.Decimal\(14,\s*2\)/.test(extractBlock(schemaCode, /model\s+RoomFurnitureItem\b/))).toBe(true);
    const hbBlock = extractBlock(schemaCode, /model\s+ProjectHandoverBatch\b/);
    expect(/areaSqm\s+Decimal\s+[^\n]*@db\.Decimal\(14,\s*2\)/.test(hbBlock)).toBe(true);
    expect(/cumulativeAreaSqm\s+Decimal\s+[^\n]*@db\.Decimal\(14,\s*2\)/.test(hbBlock)).toBe(true);
    expect(/attachmentFileId\s+String\?\s+[^\n]*@unique[^\n]*@db\.Uuid/.test(hbBlock)).toBe(true);
  });

  it('增量 migration.sql 应仅包含 7 张房源新表与 10 个枚举且不重复 init_internal_auth_rbac', () => {
    const sqlCode = stripComments(readChecked(MIGRATION_SQL_PATH), '--');
    expect(sqlCode.trim() === '').toBe(false);
    expect(/\b(FLOAT|DOUBLE\s+PRECISION|REAL)\b/i.test(sqlCode)).toBe(false);
    expect(/\bDROP\s+(?:TABLE|TYPE)\b/i.test(sqlCode)).toBe(false);
    expect(/\bvacant_days\b/i.test(sqlCode)).toBe(false);
    expect(/\b(?:store|city|tenant|company)(?:_id|_code|_name)\b/i.test(sqlCode)).toBe(false);
    for (const t of ['staff_accounts', 'staff_role_bindings', 'staff_project_scopes', 'staff_sessions']) {
      expect(new RegExp(`CREATE\\s+TABLE\\s+"${t}"`).test(sqlCode)).toBe(false);
    }
    for (const e of Object.keys(PROPERTY_ENUMS)) expect(new RegExp(`CREATE\\s+TYPE\\s+"${e}"\\s+AS\\s+ENUM`).test(sqlCode)).toBe(true);
    for (const t of ['projects', 'buildings', 'rooms', 'room_furniture_items', 'room_broadband_events', 'room_door_lock_events', 'project_handover_batches']) {
      expect(new RegExp(`CREATE\\s+TABLE\\s+"${t}"`).test(sqlCode)).toBe(true);
    }
    expect(/"contracted_area_sqm"\s+(?:DECIMAL|NUMERIC)\(14,\s*2\)\s+NOT\s+NULL/i.test(sqlCode)).toBe(true);
    expect(/"occupancy_target"\s+(?:DECIMAL|NUMERIC)\(14,\s*4\)/i.test(sqlCode)).toBe(true);
    expect(/"area_sqm"\s+(?:DECIMAL|NUMERIC)\(14,\s*2\)\s+NOT\s+NULL/i.test(sqlCode)).toBe(true);
    expect(/"reference_value"\s+(?:DECIMAL|NUMERIC)\(14,\s*2\)/i.test(sqlCode)).toBe(true);
    for (const u of [
      /CREATE\s+UNIQUE\s+INDEX\s+"[^"]+"\s+ON\s+"projects"\("code"\)/,
      /CREATE\s+UNIQUE\s+INDEX\s+"[^"]+"\s+ON\s+"buildings"\("project_id",\s*"code"\)/,
      /CREATE\s+UNIQUE\s+INDEX\s+"[^"]+"\s+ON\s+"rooms"\("project_id",\s*"room_number"\)/,
      /CREATE\s+UNIQUE\s+INDEX\s+"[^"]+"\s+ON\s+"rooms"\("building_id",\s*"floor",\s*"unit_no"\)/,
      /CREATE\s+UNIQUE\s+INDEX\s+"[^"]+"\s+ON\s+"room_furniture_items"\("room_id",\s*"name"\)/,
      /CREATE\s+UNIQUE\s+INDEX\s+"[^"]+"\s+ON\s+"project_handover_batches"\("attachment_file_id"\)/,
      /CREATE\s+UNIQUE\s+INDEX\s+"[^"]+"\s+ON\s+"project_handover_batches"\("project_id",\s*"handover_date"\)/,
      /CREATE\s+UNIQUE\s+INDEX\s+"[^"]+"\s+ON\s+"project_handover_batches"\("project_id",\s*"batch_no"\)/,
    ]) expect(u.test(sqlCode)).toBe(true);
    for (const [child, col, parent] of [
      ['buildings', 'project_id', 'projects'], ['rooms', 'project_id', 'projects'], ['rooms', 'building_id', 'buildings'],
      ['room_furniture_items', 'room_id', 'rooms'], ['room_broadband_events', 'room_id', 'rooms'],
      ['room_door_lock_events', 'room_id', 'rooms'], ['project_handover_batches', 'project_id', 'projects'],
    ]) {
      expect(new RegExp(`ALTER\\s+TABLE\\s+"${child}"\\s+ADD\\s+CONSTRAINT\\s+"[^"]+"\\s+FOREIGN\\s+KEY\\s*\\("${col}"\\)\\s+REFERENCES\\s+"${parent}"\\("id"\\)`).test(sqlCode)).toBe(true);
    }
  });
});
