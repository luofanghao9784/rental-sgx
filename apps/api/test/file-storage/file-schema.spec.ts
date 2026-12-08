import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

const PRISMA_DIR = path.resolve(__dirname, '../../prisma');
const SCHEMA_PATH = path.join(PRISMA_DIR, 'schema.prisma');
const MIGRATION_SQL_PATH = path.join(
  PRISMA_DIR,
  'migrations/20261208010000_add_file_storage_tables/migration.sql',
);

function stripLineComments(source: string, prefix: string): string {
  return source
    .split(/\r?\n/)
    .map((line) => {
      const idx = line.indexOf(prefix);
      return idx >= 0 ? line.slice(0, idx) : line;
    })
    .join('\n');
}

function readCheckedFile(filePath: string): string {
  expect(existsSync(filePath)).toBe(true);
  return readFileSync(filePath, 'utf8');
}

function extractBlock(source: string, headerPattern: RegExp): string {
  const match = headerPattern.exec(source);
  expect(match === null).toBe(false);
  if (!match) throw new Error(`Missing block for ${headerPattern.source}`);
  const openBrace = source.indexOf('{', match.index);
  let depth = 0;
  for (let i = openBrace; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(openBrace + 1, i);
    }
  }
  throw new Error(`Unclosed block for ${headerPattern.source}`);
}

describe('文件存储底座 Prisma Schema 与增量迁移校验 (P-02 §5.1)', () => {
  it('DMMF 应包含文件存储与主体类型所需的 6 个枚举', () => {
    const enums = Object.fromEntries(
      Prisma.dmmf.datamodel.enums.map((e) => [e.name, e.values.map((v) => v.name)]),
    );
    expect(enums.ActorType).toEqual(['INTERNAL_STAFF', 'EXTERNAL_SUBJECT', 'SYSTEM']);
    expect(enums.FileBizType).toEqual([
      'TENANT_ID_ORIGINAL', 'TENANT_QUALIFICATION_DOC', 'CONTRACT_SCAN',
      'REPAIR_PHOTO', 'CHECKOUT_INSPECTION_PHOTO', 'PROPERTY_ATTACHMENT',
    ]);
    expect(enums.FileSensitivity).toEqual(['GENERAL_ATTACHMENT', 'ORIGINAL_DOCUMENT']);
    expect(enums.FileScanStatus).toEqual(['PENDING_SCAN', 'CLEAN', 'INFECTED', 'QUARANTINED']);
    expect(enums.FileLifecycleStatus).toEqual(['ACTIVE', 'SOFT_DELETED', 'EXPIRED_ARCHIVED', 'PURGED']);
    expect(enums.OriginalGrantStatus).toEqual(['ACTIVE', 'CONSUMED', 'EXPIRED', 'REVOKED']);
  });

  it('DMMF 应按 P-02 §5.1 定义 FileAsset 与 FileOriginalAccessGrant 两张表', () => {
    const byName = Object.fromEntries(Prisma.dmmf.datamodel.models.map((m) => [m.name, m]));
    expect(byName.FileAsset?.dbName).toBe('file_assets');
    expect(byName.FileOriginalAccessGrant?.dbName).toBe('file_original_access_grants');

    const fieldMap = (name: string) =>
      Object.fromEntries(byName[name].fields.map((f) => [f.name, f]));

    const assetFields = fieldMap('FileAsset');
    expect(Object.keys(assetFields)).toEqual([
      'id', 'projectId', 'roomId', 'bizType', 'bizRefId', 'sensitivity',
      'originalFilenameCipher', 'safeDisplayName', 'storageProvider', 'objectKey',
      'quarantineObjectKey', 'mimeType', 'extension', 'sizeBytes', 'sha256',
      'encryptionMode', 'kmsKeyId', 'scanStatus', 'scanEngine', 'scannedAt',
      'scanDetailCode', 'lifecycleStatus', 'retentionExpiresAt', 'legalHold',
      'legalHoldReason', 'uploadedByActorType', 'uploadedByActorId', 'uploadedAt',
      'deletedAt', 'deletedByActorId', 'purgedAt', 'idempotencyKey', 'version',
      'createdAt', 'updatedAt', 'originalAccessGrants',
    ]);
    expect(assetFields.id).toMatchObject({ isId: true, type: 'String' });
    expect(assetFields.projectId).toMatchObject({ type: 'String', isRequired: true });
    expect(assetFields.roomId).toMatchObject({ type: 'String', isRequired: false });
    expect(assetFields.bizType).toMatchObject({ type: 'FileBizType', isRequired: true });
    expect(assetFields.bizRefId).toMatchObject({ type: 'String', isRequired: false });
    expect(assetFields.sensitivity).toMatchObject({ type: 'FileSensitivity', isRequired: true });
    expect(assetFields.objectKey).toMatchObject({ isUnique: true, isRequired: true });
    expect(assetFields.sizeBytes).toMatchObject({ type: 'BigInt', isRequired: true });
    expect(assetFields.scanStatus).toMatchObject({ type: 'FileScanStatus', default: 'PENDING_SCAN' });
    expect(assetFields.lifecycleStatus).toMatchObject({ type: 'FileLifecycleStatus', default: 'ACTIVE' });
    expect(assetFields.legalHold).toMatchObject({ type: 'Boolean', default: false });
    expect(assetFields.uploadedByActorType).toMatchObject({ type: 'ActorType', isRequired: true });
    expect(assetFields.version).toMatchObject({ type: 'Int', default: 0 });
    expect(byName.FileAsset.uniqueFields).toEqual([
      ['projectId', 'uploadedByActorType', 'uploadedByActorId', 'idempotencyKey'],
    ]);

    const grantFields = fieldMap('FileOriginalAccessGrant');
    expect(Object.keys(grantFields)).toEqual([
      'id', 'fileId', 'projectId', 'granteeActorType', 'granteeActorId',
      'grantedByStaffId', 'reason', 'status', 'expiresAt', 'consumedAt',
      'revokedAt', 'version', 'createdAt', 'updatedAt', 'file',
    ]);
    expect(grantFields.id).toMatchObject({ isId: true, type: 'String' });
    expect(grantFields.fileId).toMatchObject({ type: 'String', isRequired: true });
    expect(grantFields.projectId).toMatchObject({ type: 'String', isRequired: true });
    expect(grantFields.granteeActorType).toMatchObject({ type: 'ActorType', default: 'EXTERNAL_SUBJECT' });
    expect(grantFields.grantedByStaffId).toMatchObject({ type: 'String', isRequired: true });
    expect(grantFields.status).toMatchObject({ type: 'OriginalGrantStatus', default: 'ACTIVE' });
    expect(grantFields.consumedAt.isRequired).toBe(false);
    expect(grantFields.revokedAt.isRequired).toBe(false);
    expect(grantFields.version).toMatchObject({ type: 'Int', default: 0 });
    expect(grantFields.file.relationFromFields).toEqual(['fileId']);
  });

  it('schema.prisma 应使用 UUID、Timestamptz、Char(64)、必要索引且无禁止维度或浮点', () => {
    const schemaCode = stripLineComments(readCheckedFile(SCHEMA_PATH), '//');
    expect(/\bFloat\b/.test(schemaCode)).toBe(false);
    expect(/\b(store|city|company)\w*\b/i.test(schemaCode)).toBe(false);
    expect(/\btenant_?id\b/i.test(schemaCode)).toBe(false);

    const assetBlock = extractBlock(schemaCode, /model\s+FileAsset\b/);
    expect(/projectId\s+String\s+[^\n]*@db\.Uuid/.test(assetBlock)).toBe(true);
    expect(/roomId\s+String\?\s+[^\n]*@db\.Uuid/.test(assetBlock)).toBe(true);
    expect(/bizRefId\s+String\?\s+[^\n]*@db\.Uuid/.test(assetBlock)).toBe(true);
    expect(/sha256\s+String\s+[^\n]*@db\.Char\(64\)/.test(assetBlock)).toBe(true);
    expect(/@@unique\(\[projectId,\s*uploadedByActorType,\s*uploadedByActorId,\s*idempotencyKey\]\)/.test(assetBlock)).toBe(true);
    expect(/@@index\(\[projectId,\s*bizType,\s*lifecycleStatus\]\)/.test(assetBlock)).toBe(true);
    expect(/@@index\(\[projectId,\s*roomId\]\)/.test(assetBlock)).toBe(true);
    expect(/@@index\(\[lifecycleStatus,\s*legalHold,\s*retentionExpiresAt\]\)/.test(assetBlock)).toBe(true);
    expect(/@@index\(\[scanStatus,\s*uploadedAt\]\)/.test(assetBlock)).toBe(true);

    const grantBlock = extractBlock(schemaCode, /model\s+FileOriginalAccessGrant\b/);
    expect(/fileId\s+String\s+[^\n]*@db\.Uuid/.test(grantBlock)).toBe(true);
    expect(/projectId\s+String\s+[^\n]*@db\.Uuid/.test(grantBlock)).toBe(true);
    expect(/grantedByStaffId\s+String\s+[^\n]*@db\.Uuid/.test(grantBlock)).toBe(true);
    expect(/onDelete:\s*Cascade/.test(grantBlock)).toBe(true);
    expect(/@@index\(\[fileId,\s*granteeActorId,\s*status\]\)/.test(grantBlock)).toBe(true);
    expect(/@@index\(\[projectId,\s*status,\s*expiresAt\]\)/.test(grantBlock)).toBe(true);
  });

  it('增量 migration.sql 应仅包含新增 2 表与 6 枚举且不重复既有表 DDL', () => {
    const sqlCode = stripLineComments(readCheckedFile(MIGRATION_SQL_PATH), '--');
    expect(sqlCode.trim() === '').toBe(false);
    expect(/\b(FLOAT|DOUBLE\s+PRECISION|REAL)\b/i.test(sqlCode)).toBe(false);
    expect(/\b(store_id|city_id|tenant_id|company_id)\b/i.test(sqlCode)).toBe(false);

    for (const t of ['staff_accounts', 'staff_role_bindings', 'staff_project_scopes', 'staff_sessions']) {
      expect(new RegExp(`CREATE\\s+TABLE\\s+"${t}"`).test(sqlCode)).toBe(false);
    }
    for (const e of ['ActorType', 'FileBizType', 'FileSensitivity', 'FileScanStatus', 'FileLifecycleStatus', 'OriginalGrantStatus']) {
      expect(new RegExp(`CREATE\\s+TYPE\\s+"${e}"\\s+AS\\s+ENUM`).test(sqlCode)).toBe(true);
    }
    expect(/CREATE\s+TABLE\s+"file_assets"/.test(sqlCode)).toBe(true);
    expect(/CREATE\s+TABLE\s+"file_original_access_grants"/.test(sqlCode)).toBe(true);
    expect(/"size_bytes"\s+BIGINT\s+NOT\s+NULL/.test(sqlCode)).toBe(true);
    expect(/"sha256"\s+CHAR\(64\)\s+NOT\s+NULL/.test(sqlCode)).toBe(true);
    expect(/"legal_hold"\s+BOOLEAN\s+NOT\s+NULL\s+DEFAULT\s+false/.test(sqlCode)).toBe(true);
    expect(/"version"\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+0/.test(sqlCode)).toBe(true);
    expect(/\bTIMESTAMPTZ\b/i.test(sqlCode)).toBe(true);

    for (const idxPattern of [
      /CREATE\s+UNIQUE\s+INDEX\s+"[^"]+"\s+ON\s+"file_assets"\("object_key"\)/,
      /CREATE\s+UNIQUE\s+INDEX\s+"[^"]+"\s+ON\s+"file_assets"\("project_id",\s*"uploaded_by_actor_type",\s*"uploaded_by_actor_id",\s*"idempotency_key"\)/,
      /CREATE\s+INDEX\s+"[^"]+"\s+ON\s+"file_assets"\("project_id",\s*"biz_type",\s*"lifecycle_status"\)/,
      /CREATE\s+INDEX\s+"[^"]+"\s+ON\s+"file_assets"\("project_id",\s*"room_id"\)/,
      /CREATE\s+INDEX\s+"[^"]+"\s+ON\s+"file_assets"\("lifecycle_status",\s*"legal_hold",\s*"retention_expires_at"\)/,
      /CREATE\s+INDEX\s+"[^"]+"\s+ON\s+"file_assets"\("scan_status",\s*"uploaded_at"\)/,
      /CREATE\s+INDEX\s+"[^"]+"\s+ON\s+"file_original_access_grants"\("file_id",\s*"grantee_actor_id",\s*"status"\)/,
      /CREATE\s+INDEX\s+"[^"]+"\s+ON\s+"file_original_access_grants"\("project_id",\s*"status",\s*"expires_at"\)/,
    ]) {
      expect(idxPattern.test(sqlCode)).toBe(true);
    }
    expect(
      /ALTER\s+TABLE\s+"file_original_access_grants"\s+ADD\s+CONSTRAINT\s+"[^"]+"\s+FOREIGN\s+KEY\s*\("file_id"\)\s+REFERENCES\s+"file_assets"\("id"\)\s+ON\s+DELETE\s+CASCADE/.test(sqlCode),
    ).toBe(true);
  });
});
