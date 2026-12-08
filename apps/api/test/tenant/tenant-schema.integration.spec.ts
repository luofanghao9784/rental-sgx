import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MIGRATOR_URL =
  process.env.TEST_MIGRATOR_DATABASE_URL ??
  'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = 'sgx_test_tenant_' + randomUUID().slice(0, 8);
const API_ROOT = path.resolve(__dirname, '../..');

const withSchema = (url: string, schema: string): string => {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', schema);
  return parsed.toString();
};

let admin: PrismaClient;
let client: PrismaClient;

const PROJECT_ID = '22222222-2222-4222-8222-222222222181';
const PROJECT_2_ID = '22222222-2222-4222-8222-222222222182';
const OPERATOR_ID = '11111111-1111-4111-8111-111111111181';
let householdId = '';
let tenantRefId = '';
let tenant2Id = '';
let fileId = '';

interface ColumnRow {
  table_name: string;
  column_name: string;
  data_type: string;
  udt_name: string;
  is_nullable: string;
  column_default: string | null;
}

interface IndexRow {
  indexname: string;
  indexdef: string;
}

const expectPrismaError = async (promise: Promise<unknown>, code: string): Promise<void> => {
  const caught = await promise.then(
    () => {
      expect.unreachable("预期 Prisma 写入被拒绝，但实际成功");
      return null;
    },
    (error: unknown) => error,
  );
  expect(caught).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
  expect((caught as Prisma.PrismaClientKnownRequestError).code).toBe(code);
};

const createTenantWithHousehold = async (projectId: string, suffix: string) => {
  const household = await client.tenantHousehold.create({
    data: {
      projectId,
      householdKeyCipher: '测试-勿用-户口簿-cipher',
      householdBlindIndex: '测试-勿用-hh-' + suffix,
    },
  });
  const tenant = await client.tenant.create({
    data: {
      projectId,
      householdId: household.id,
      archiveLabel: '测试-勿用-租客-' + suffix,
      nameCipher: '测试-勿用-姓名-cipher',
      nameBlindIndex: '测试-勿用-name-' + suffix,
      idCardCipher: '测试-勿用-证件-cipher',
      idCardBlindIndex: '测试-勿用-idcard-' + suffix,
      phoneCipher: '测试-勿用-手机-cipher',
      phoneBlindIndex: '测试-勿用-phone-' + suffix,
      gender: 'FEMALE',
      birthDate: new Date('1990-01-01T00:00:00.000Z'),
      maritalStatus: 'UNMARRIED',
      workCity: '测试-勿用-城市',
      ownsHighTechZoneProperty: false,
      emergencyNameCipher: '测试-勿用-紧急姓名-cipher',
      emergencyPhoneCipher: '测试-勿用-紧急手机-cipher',
      emergencyRelation: '父母',
      stage: 'PENDING_INITIAL',
    },
  });
  return { household, tenant };
};

beforeAll(async () => {
  admin = new PrismaClient({ datasources: { db: { url: MIGRATOR_URL } } });
  await admin.$executeRawUnsafe('CREATE SCHEMA IF NOT EXISTS "' + SCHEMA_NAME + '"');
  await admin.$executeRawUnsafe('GRANT ALL ON SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: API_ROOT,
    env: { ...process.env, DATABASE_URL: withSchema(MIGRATOR_URL, SCHEMA_NAME) },
    stdio: 'pipe',
  });
  client = new PrismaClient({
    datasources: { db: { url: withSchema(MIGRATOR_URL, SCHEMA_NAME) } },
  });
  await client.project.create({
    data: {
      id: PROJECT_ID,
      code: '测试-勿用-P181',
      name: '测试-勿用-项目181',
      contractedAreaSqm: new Prisma.Decimal('1000.00'),
      handoverDate: new Date('2026-12-01T00:00:00.000Z'),
    },
  });
  await client.project.create({
    data: {
      id: PROJECT_2_ID,
      code: '测试-勿用-P181B',
      name: '测试-勿用-项目181B',
      contractedAreaSqm: new Prisma.Decimal('800.00'),
      handoverDate: new Date('2026-12-02T00:00:00.000Z'),
    },
  });
  const first = await createTenantWithHousehold(PROJECT_ID, '181');
  householdId = first.household.id;
  tenantRefId = first.tenant.id;
  const second = await createTenantWithHousehold(PROJECT_2_ID, '181B');
  tenant2Id = second.tenant.id;
  const file = await client.fileAsset.create({
    data: {
      projectId: PROJECT_ID,
      bizType: 'TENANT_ID_ORIGINAL',
      sensitivity: 'ORIGINAL_DOCUMENT',
      originalFilenameCipher: '测试-勿用-文件-cipher',
      safeDisplayName: '测试-勿用-证件原件.pdf',
      storageProvider: 'local-test',
      objectKey: '测试-勿用/objects/' + randomUUID() + '.pdf',
      mimeType: 'application/pdf',
      extension: 'pdf',
      sizeBytes: BigInt(1024),
      sha256: 'a'.repeat(64),
      encryptionMode: 'SSE-KMS',
      uploadedByActorType: 'INTERNAL_STAFF',
      uploadedByActorId: OPERATOR_ID,
      idempotencyKey: '测试-勿用-idem-' + randomUUID(),
    },
  });
  fileId = file.id;
});

afterAll(async () => {
  await client?.$disconnect();
  if (admin) {
    await admin.$executeRawUnsafe('DROP SCHEMA IF EXISTS "' + SCHEMA_NAME + '" CASCADE');
    await admin.$disconnect();
  }
});

describe('RQ-005 租客材料/审核/盲索引增量迁移真 PG 约束（§5.1 / §9.2 PR-3）', () => {
  it('迁移回放后六张表列类型、枚举与默认值符合 Spec，且不含明文 PII 与组织维度列', async () => {
    const rows = await client.$queryRawUnsafe<ColumnRow[]>(
      "SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default FROM information_schema.columns WHERE table_schema = current_schema() AND table_name IN ('tenants', 'tenant_households', 'tenant_cohabitants', 'tenant_materials', 'tenant_review_records', 'identity_card_registries')",
    );
    const columns = new Map(rows.map((row) => [row.table_name + '.' + row.column_name, row]));
    expect(columns.get('tenants.id')).toMatchObject({ data_type: 'uuid', is_nullable: 'NO' });
    expect(columns.get('tenants.birth_date')).toMatchObject({ data_type: 'date', is_nullable: 'NO' });
    expect(columns.get('tenants.expected_move_in_date')).toMatchObject({ data_type: 'date', is_nullable: 'YES' });
    expect(columns.get('tenants.stage')?.udt_name).toBe('TenantQualificationStage');
    expect(columns.get('tenants.marital_status')?.udt_name).toBe('MaritalStatus');
    expect(columns.get('tenant_materials.file_id')).toMatchObject({ data_type: 'uuid', is_nullable: 'NO' });
    expect(columns.get('tenant_materials.seal_verified')).toMatchObject({
      data_type: 'boolean',
      is_nullable: 'NO',
      column_default: 'false',
    });
    expect(columns.get('tenant_review_records.reviewed_at')).toMatchObject({
      data_type: 'timestamp with time zone',
      is_nullable: 'NO',
    });
    expect(columns.get('tenant_review_records.reviewer_role')?.udt_name).toBe('InternalRoleCode');
    expect(columns.get('tenant_review_records.conclusion')?.udt_name).toBe('ReviewConclusion');
    expect(columns.get('identity_card_registries.id_card_blind_index')).toMatchObject({
      data_type: 'text',
      is_nullable: 'NO',
    });
    expect(columns.get('identity_card_registries.holder_type')?.udt_name).toBe('IdentityCardHolderType');
    expect(columns.get('tenant_materials.tenant_ref_id')).toMatchObject({ data_type: 'uuid', is_nullable: 'NO' });
    expect(columns.get('tenant_review_records.tenant_ref_id')).toMatchObject({ data_type: 'uuid', is_nullable: 'NO' });
    expect(columns.get('identity_card_registries.tenant_ref_id')).toMatchObject({ data_type: 'uuid', is_nullable: 'NO' });
    const columnNames = rows.map((row) => row.column_name);
    expect(columnNames).not.toContain('tenant_id');
    for (const plaintext of ['id_card', 'phone', 'name']) {
      expect(columnNames).not.toContain(plaintext);
    }
    for (const forbidden of ['store_id', 'city_id', 'company_id', 'organization_id']) {
      expect(columnNames).not.toContain(forbidden);
    }
    const materialForeignKeys = await client.$queryRawUnsafe<{ count: number }[]>(
      "SELECT COUNT(*)::int AS count FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid WHERE c.contype = 'f' AND t.relnamespace = current_schema()::regnamespace AND t.relname = 'tenant_materials'",
    );
    // tenant_materials 只有 projects 与 tenants 两条外键，file_id 不建跨域外键（Spec 仅要求 UUID UNIQUE 引用）。
    expect(materialForeignKeys[0]?.count).toBe(2);
    const materialFileForeignKey = await client.$queryRawUnsafe<{ count: number }[]>(
      "SELECT COUNT(*)::int AS count FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid WHERE c.contype = 'f' AND t.relnamespace = current_schema()::regnamespace AND t.relname = 'tenant_materials' AND c.confrelid = (SELECT oid FROM pg_class WHERE relname = 'file_assets' AND relnamespace = current_schema()::regnamespace)",
    );
    expect(materialFileForeignKey[0]?.count).toBe(0);
    const indexes = await client.$queryRawUnsafe<IndexRow[]>(
      "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname IN ('tenant_households_project_id_household_blind_index_key', 'tenant_cohabitants_project_id_id_card_blind_index_key', 'tenant_materials_file_id_key', 'identity_card_registries_id_card_blind_index_key', 'tenant_review_records_tenant_ref_id_reviewed_at_idx')",
    );
    expect(indexes).toHaveLength(5);
    for (const index of indexes) {
      if (index.indexname.endsWith('_key')) {
        expect(index.indexdef).toContain('UNIQUE INDEX');
      }
    }
  });

  it('家庭、同住人、盲索引与材料文件的唯一约束应真实生效', async () => {
    await expectPrismaError(
      client.tenantHousehold.create({
        data: {
          projectId: PROJECT_ID,
          householdKeyCipher: '测试-勿用-户口簿-cipher',
          householdBlindIndex: '测试-勿用-hh-181',
        },
      }),
      'P2002',
    );
    await client.cohabitant.create({
      data: {
        projectId: PROJECT_ID,
        tenantRefId,
        nameCipher: '测试-勿用-同住人-cipher',
        nameBlindIndex: '测试-勿用-cohab-name-181',
        idCardCipher: '测试-勿用-同住人证件-cipher',
        idCardBlindIndex: '测试-勿用-cohab-idcard-181',
        phoneCipher: '测试-勿用-同住人手机-cipher',
        phoneBlindIndex: '测试-勿用-cohab-phone-181',
        relation: '配偶',
      },
    });
    await expectPrismaError(
      client.cohabitant.create({
        data: {
          projectId: PROJECT_ID,
          tenantRefId,
          nameCipher: '测试-勿用-同住人-cipher',
          nameBlindIndex: '测试-勿用-cohab-name-181-b',
          idCardCipher: '测试-勿用-同住人证件-cipher',
          idCardBlindIndex: '测试-勿用-cohab-idcard-181',
          phoneCipher: '测试-勿用-同住人手机-cipher',
          phoneBlindIndex: '测试-勿用-cohab-phone-181-b',
          relation: '配偶',
        },
      }),
      'P2002',
    );
    await client.cohabitant.create({
      data: {
        projectId: PROJECT_2_ID,
        tenantRefId: tenant2Id,
        nameCipher: '测试-勿用-同住人-cipher',
        nameBlindIndex: '测试-勿用-cohab-name-181-c',
        idCardCipher: '测试-勿用-同住人证件-cipher',
        idCardBlindIndex: '测试-勿用-cohab-idcard-181',
        phoneCipher: '测试-勿用-同住人手机-cipher',
        phoneBlindIndex: '测试-勿用-cohab-phone-181-c',
        relation: '子女',
      },
    });
    await client.identityCardRegistry.create({
      data: {
        projectId: PROJECT_ID,
        idCardBlindIndex: '测试-勿用-registry-181',
        holderType: 'TENANT',
        holderId: tenantRefId,
        tenantRefId,
      },
    });
    await expectPrismaError(
      client.identityCardRegistry.create({
        data: {
          projectId: PROJECT_2_ID,
          idCardBlindIndex: '测试-勿用-registry-181',
          holderType: 'COHABITANT',
          holderId: tenant2Id,
          tenantRefId: tenant2Id,
        },
      }),
      'P2002',
    );
    await client.tenantMaterial.create({
      data: {
        projectId: PROJECT_ID,
        tenantRefId,
        materialType: 'ID_CARD_FRONT',
        fileId,
        fileBizType: 'TENANT_ID_ORIGINAL',
        sealVerified: true,
      },
    });
    await expectPrismaError(
      client.tenantMaterial.create({
        data: {
          projectId: PROJECT_ID,
          tenantRefId,
          materialType: 'ID_CARD_BACK',
          fileId,
          fileBizType: 'TENANT_ID_ORIGINAL',
        },
      }),
      'P2002',
    );
  });

  it('租客与项目外键违约被拒、fileId 不建跨域外键、删除项目级联清理租客数据', async () => {
    await expectPrismaError(
      client.tenantMaterial.create({
        data: {
          projectId: PROJECT_ID,
          tenantRefId: randomUUID(),
          materialType: 'HOUSEHOLD_COVER',
          fileId: randomUUID(),
          fileBizType: 'TENANT_QUALIFICATION_DOC',
        },
      }),
      'P2003',
    );
    await expectPrismaError(
      client.tenantReviewRecord.create({
        data: {
          projectId: PROJECT_ID,
          tenantRefId: randomUUID(),
          reviewStage: 'INITIAL',
          conclusion: 'PASS',
          opinion: '测试-勿用-审核意见',
          reviewerId: OPERATOR_ID,
          reviewerRole: 'LEASING',
          reviewerNameMasked: '测试-勿用-审',
          reviewedAt: new Date('2026-12-08T02:00:00.000Z'),
        },
      }),
      'P2003',
    );
    await expectPrismaError(
      client.identityCardRegistry.create({
        data: {
          projectId: randomUUID(),
          idCardBlindIndex: '测试-勿用-registry-fk-181',
          holderType: 'TENANT',
          holderId: tenantRefId,
          tenantRefId,
        },
      }),
      'P2003',
    );
    const deletedFile = await client.fileAsset.delete({ where: { id: fileId } });
    expect(deletedFile.id).toBe(fileId);
    await client.project.delete({ where: { id: PROJECT_ID } });
    expect(await client.tenantHousehold.count({ where: { projectId: PROJECT_ID } })).toBe(0);
    expect(await client.tenant.count({ where: { projectId: PROJECT_ID } })).toBe(0);
    expect(await client.cohabitant.count({ where: { projectId: PROJECT_ID } })).toBe(0);
    expect(await client.tenantMaterial.count({ where: { projectId: PROJECT_ID } })).toBe(0);
    expect(await client.identityCardRegistry.count({ where: { projectId: PROJECT_ID } })).toBe(0);
    expect(await client.tenantReviewRecord.count({ where: { projectId: PROJECT_ID } })).toBe(0);
    expect(await client.tenantHousehold.count({ where: { id: householdId } })).toBe(0);
  });
});
