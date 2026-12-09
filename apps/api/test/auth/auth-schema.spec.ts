import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';

const PRISMA_DIR = path.resolve(__dirname, '../../prisma');
const SCHEMA_PATH = path.join(PRISMA_DIR, 'schema.prisma');
const MIGRATIONS_DIR = path.join(PRISMA_DIR, 'migrations');
const LOCK_PATH = path.join(MIGRATIONS_DIR, 'migration_lock.toml');
const MIGRATION_SQL_PATH = path.join(
  MIGRATIONS_DIR,
  '20261208000000_init_internal_auth_rbac',
  'migration.sql',
);
const MUST_CHANGE_PASSWORD_MIGRATION_SQL_PATH = path.join(
  MIGRATIONS_DIR,
  '20261209100000_add_staff_must_change_password',
  'migration.sql',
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

const AUTH_ENUM_NAMES = [
  'StaffAccountStatus',
  'DataScopeMode',
  'InternalRoleCode',
  'StaffSessionStatus',
] as const;
const AUTH_ENUM_SET = new Set<string>(AUTH_ENUM_NAMES);

const AUTH_MODEL_NAMES = [
  'StaffAccount',
  'StaffRoleBinding',
  'StaffProjectScope',
  'StaffSession',
] as const;
const AUTH_MODEL_SET = new Set<string>(AUTH_MODEL_NAMES);

function extractNamedBlockWithHeader(
  source: string,
  kind: 'enum' | 'model',
  name: string,
): string {
  const body = extractBlock(source, new RegExp(`\\b${kind}\\s+${name}\\b`));
  return `${kind} ${name} {${body}}`;
}

describe('内部员工认证与 RBAC Prisma Schema 与迁移校验', () => {
  it('DMMF 应包含 4 个枚举且禁止 ADMIN 与 PROPERTY', () => {
    const enums = Object.fromEntries(
      Prisma.dmmf.datamodel.enums
        .filter((e) => AUTH_ENUM_SET.has(e.name))
        .map((e) => [e.name, e.values.map((v) => v.name)]),
    );

    expect(enums).toEqual({
      StaffAccountStatus: ['ACTIVE', 'DISABLED', 'RESIGNED'],
      DataScopeMode: ['ALL_PROJECTS', 'ASSIGNED_PROJECTS'],
      InternalRoleCode: ['LEASING', 'FINANCE', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER'],
      StaffSessionStatus: ['ACTIVE', 'REVOKED', 'EXPIRED'],
    });
    expect(enums.InternalRoleCode.includes('ADMIN')).toBe(false);
    expect(enums.InternalRoleCode.includes('PROPERTY')).toBe(false);
  });

  it('DMMF 应按 P-01 §5 定义 4 张表及其核心字段、默认值与唯一约束', () => {
    const models = Prisma.dmmf.datamodel.models
      .filter((m) => AUTH_MODEL_SET.has(m.name))
      .sort(
        (a, b) =>
          AUTH_MODEL_NAMES.indexOf(a.name as (typeof AUTH_MODEL_NAMES)[number]) -
          AUTH_MODEL_NAMES.indexOf(b.name as (typeof AUTH_MODEL_NAMES)[number]),
      );
    expect(models.map((m) => [m.name, m.dbName])).toEqual([
      ['StaffAccount', 'staff_accounts'],
      ['StaffRoleBinding', 'staff_role_bindings'],
      ['StaffProjectScope', 'staff_project_scopes'],
      ['StaffSession', 'staff_sessions'],
    ]);

    const byName = Object.fromEntries(models.map((m) => [m.name, m]));
    const fieldMap = (name: string) =>
      Object.fromEntries(byName[name].fields.map((f) => [f.name, f]));

    const accountFields = fieldMap('StaffAccount');
    expect(Object.keys(accountFields)).toEqual([
      'id', 'username', 'passwordHash', 'nameCipher', 'nameBlindIndex',
      'phoneCipher', 'phoneBlindIndex', 'status', 'dataScopeMode',
      'tokenVersion', 'version', 'mustChangePassword', 'disabledAt', 'resignedAt', 'createdAt',
      'updatedAt', 'roleBindings', 'projectScopes', 'sessions',
    ]);
    expect(accountFields.id).toMatchObject({ isId: true, type: 'String' });
    expect(accountFields.username).toMatchObject({ isUnique: true, isRequired: true });
    expect(accountFields.phoneBlindIndex).toMatchObject({ isUnique: true, isRequired: true });
    expect(accountFields.status).toMatchObject({ type: 'StaffAccountStatus', default: 'ACTIVE' });
    expect(accountFields.dataScopeMode).toMatchObject({
      type: 'DataScopeMode',
      default: 'ASSIGNED_PROJECTS',
    });
    expect(accountFields.tokenVersion).toMatchObject({ type: 'Int', default: 0 });
    expect(accountFields.version).toMatchObject({ type: 'Int', default: 0 });
    expect(accountFields.mustChangePassword).toMatchObject({
      type: 'Boolean',
      isRequired: true,
      default: false,
      dbName: 'must_change_password',
    });
    expect(accountFields.disabledAt.isRequired).toBe(false);
    expect(accountFields.resignedAt.isRequired).toBe(false);

    const roleFields = fieldMap('StaffRoleBinding');
    expect(Object.keys(roleFields)).toEqual(['id', 'staffId', 'roleCode', 'createdAt', 'createdBy', 'staff']);
    expect(roleFields.roleCode).toMatchObject({ type: 'InternalRoleCode', isRequired: true });
    expect(roleFields.staff.relationFromFields).toEqual(['staffId']);
    expect(byName.StaffRoleBinding.uniqueFields).toEqual([['staffId', 'roleCode']]);

    const scopeFields = fieldMap('StaffProjectScope');
    expect(Object.keys(scopeFields)).toEqual(['id', 'staffId', 'projectId', 'createdAt', 'createdBy', 'staff']);
    expect(scopeFields.projectId).toMatchObject({ type: 'String', isRequired: true });
    expect(scopeFields.staff.relationFromFields).toEqual(['staffId']);
    expect(byName.StaffProjectScope.uniqueFields).toEqual([['staffId', 'projectId']]);

    const sessionFields = fieldMap('StaffSession');
    expect(Object.keys(sessionFields)).toEqual([
      'id', 'staffId', 'refreshTokenHash', 'previousTokenHash', 'status',
      'revokeReason', 'issuedAt', 'expiresAt', 'revokedAt', 'lastRefreshedAt', 'staff',
    ]);
    expect(sessionFields.refreshTokenHash).toMatchObject({ isUnique: true, isRequired: true });
    expect(sessionFields.previousTokenHash.isRequired).toBe(false);
    expect(sessionFields.revokeReason.isRequired).toBe(false);
    expect(sessionFields.status).toMatchObject({ type: 'StaffSessionStatus', default: 'ACTIVE' });
    expect(sessionFields.revokedAt.isRequired).toBe(false);
    expect(sessionFields.lastRefreshedAt.isRequired).toBe(false);
    expect(sessionFields.staff.relationFromFields).toEqual(['staffId']);
  });

  it('schema.prisma 应使用 UUID、Timestamptz、必要索引且无禁止维度或浮点', () => {
    const fullSchemaCode = stripLineComments(readCheckedFile(SCHEMA_PATH), '//');
    const schemaCode = [
      ...AUTH_ENUM_NAMES.map((name) => extractNamedBlockWithHeader(fullSchemaCode, 'enum', name)),
      ...AUTH_MODEL_NAMES.map((name) => extractNamedBlockWithHeader(fullSchemaCode, 'model', name)),
    ].join('\n\n');

    expect(/\bFloat\b/.test(schemaCode)).toBe(false);
    expect(/\b(store|city|tenant|company)\w*\b/i.test(schemaCode)).toBe(false);
    expect(/\b(ADMIN|PROPERTY)\b/.test(schemaCode)).toBe(false);

    const scopeBlock = extractBlock(schemaCode, /model\s+StaffProjectScope\b/);
    expect(/projectId\s+String\s+[^\n]*@db\.Uuid/.test(scopeBlock)).toBe(true);
    expect(/@@index\(\[projectId\]\)/.test(scopeBlock)).toBe(true);

    const sessionBlock = extractBlock(schemaCode, /model\s+StaffSession\b/);
    expect(/@@index\(\[staffId,\s*status\]\)/.test(sessionBlock)).toBe(true);

    expect((schemaCode.match(/@db\.Uuid\b/g) || []).length).toBe(8);
    expect((schemaCode.match(/@db\.Timestamptz\b/g) || []).length).toBe(10);
    expect(/\bFloat\b/.test(fullSchemaCode)).toBe(false);
    expect(/\b(store|city|company)_?id\b/i.test(fullSchemaCode)).toBe(false);
    expect(/@@map\("(?:[^"]*_)?(?:stores?|cit(?:y|ies)|compan(?:y|ies))(?:_[^"]*)?"\)/i.test(fullSchemaCode)).toBe(false);
  });

  it('migration_lock.toml 与 migration.sql 应完整落地 PostgreSQL 四表四枚举约束', () => {
    const lockContent = readCheckedFile(LOCK_PATH);
    expect(/^\s*provider\s*=\s*"postgresql"\s*$/m.test(lockContent)).toBe(true);

    const sqlCode = stripLineComments(readCheckedFile(MIGRATION_SQL_PATH), '--');
    expect(sqlCode.trim() === '').toBe(false);
    expect(/\b(FLOAT|DOUBLE\s+PRECISION|REAL)\b/i.test(sqlCode)).toBe(false);
    expect(/\b(store|city|tenant|company)\w*\b/i.test(sqlCode)).toBe(false);
    expect(/'(ADMIN|PROPERTY)'/.test(sqlCode)).toBe(false);

    for (const enumName of ['StaffAccountStatus', 'DataScopeMode', 'InternalRoleCode', 'StaffSessionStatus']) {
      expect(new RegExp(`CREATE\\s+TYPE\\s+"${enumName}"\\s+AS\\s+ENUM`).test(sqlCode)).toBe(true);
    }
    for (const tableName of ['staff_accounts', 'staff_role_bindings', 'staff_project_scopes', 'staff_sessions']) {
      expect(new RegExp(`CREATE\\s+TABLE\\s+"${tableName}"`).test(sqlCode)).toBe(true);
    }

    expect(/"version"\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+0/.test(sqlCode)).toBe(true);
    expect(/"token_version"\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+0/.test(sqlCode)).toBe(true);
    expect(/"name_cipher"\s+TEXT\s+NOT\s+NULL/.test(sqlCode)).toBe(true);
    expect(/"name_blind_index"\s+TEXT\s+NOT\s+NULL/.test(sqlCode)).toBe(true);
    expect(/"phone_cipher"\s+TEXT\s+NOT\s+NULL/.test(sqlCode)).toBe(true);
    expect(/"phone_blind_index"\s+TEXT\s+NOT\s+NULL/.test(sqlCode)).toBe(true);
    expect(/"refresh_token_hash"\s+TEXT\s+NOT\s+NULL/.test(sqlCode)).toBe(true);
    expect(/"previous_token_hash"\s+TEXT/.test(sqlCode)).toBe(true);
    expect(/\bTIMESTAMPTZ\b/i.test(sqlCode)).toBe(true);

    for (const uniquePattern of [
      /CREATE\s+UNIQUE\s+INDEX\s+"[^"]+"\s+ON\s+"staff_accounts"\("username"\)/,
      /CREATE\s+UNIQUE\s+INDEX\s+"[^"]+"\s+ON\s+"staff_accounts"\("phone_blind_index"\)/,
      /CREATE\s+UNIQUE\s+INDEX\s+"[^"]+"\s+ON\s+"staff_role_bindings"\("staff_id",\s*"role_code"\)/,
      /CREATE\s+UNIQUE\s+INDEX\s+"[^"]+"\s+ON\s+"staff_project_scopes"\("staff_id",\s*"project_id"\)/,
      /CREATE\s+UNIQUE\s+INDEX\s+"[^"]+"\s+ON\s+"staff_sessions"\("refresh_token_hash"\)/,
    ]) {
      expect(uniquePattern.test(sqlCode)).toBe(true);
    }
    expect(/CREATE\s+INDEX\s+"[^"]+"\s+ON\s+"staff_project_scopes"\("project_id"\)/.test(sqlCode)).toBe(true);
    expect(/CREATE\s+INDEX\s+"[^"]+"\s+ON\s+"staff_sessions"\("staff_id",\s*"status"\)/.test(sqlCode)).toBe(true);

    for (const childTable of ['staff_role_bindings', 'staff_project_scopes', 'staff_sessions']) {
      expect(
        new RegExp(
          `ALTER\\s+TABLE\\s+"${childTable}"\\s+ADD\\s+CONSTRAINT\\s+"[^"]+"\\s+FOREIGN\\s+KEY\\s*\\("staff_id"\\)\\s+REFERENCES\\s+"staff_accounts"\\("id"\\)\\s+ON\\s+DELETE\\s+CASCADE`,
        ).test(sqlCode),
      ).toBe(true);
    }
  });

  it('新增迁移应为 staff_accounts 增加 must_change_password 布尔列且默认 false（P-01 §5）', () => {
    const sqlCode = stripLineComments(
      readCheckedFile(MUST_CHANGE_PASSWORD_MIGRATION_SQL_PATH),
      '--',
    );
    expect(sqlCode.trim() === '').toBe(false);
    expect(
      /ALTER\s+TABLE\s+"staff_accounts"\s+ADD\s+COLUMN\s+"must_change_password"\s+BOOLEAN\s+NOT\s+NULL\s+DEFAULT\s+false/.test(
        sqlCode,
      ),
    ).toBe(true);
    expect(/\b(FLOAT|DOUBLE\s+PRECISION|REAL)\b/i.test(sqlCode)).toBe(false);
  });
});
