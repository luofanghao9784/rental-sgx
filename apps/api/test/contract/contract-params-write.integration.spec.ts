import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLogWriter } from '../../src/audit/audit-log.writer';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { InMemoryIdempotencyStore } from '../../src/common/concurrency';
import { DomainHttpException } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { ContractParamsService } from '../../src/contracts/contract-params.service';
import { ContractParamsWriteService } from '../../src/contracts/contract-params-write.service';

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || 'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = 'sgx_test_contract_params_write_' + randomUUID().slice(0, 8);
const API_ROOT = path.resolve(__dirname, '../..');
const withSchema = (rawUrl: string, schema: string) => {
  const url = new URL(rawUrl);
  url.searchParams.set('schema', schema);
  return url.toString();
};
const SCHEMA_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
const MIGRATOR_SCHEMA_URL = withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME);
const PROJECT_ID = '55555555-5555-4555-8555-555555555207';
const ENTRUST_PARTY_ID = '66666666-6666-4666-8666-666666666207';
const STAFF_ID = '88888888-8888-4888-8888-888888888207';
const clock = createFixedClock('2026-12-08');
const ACTOR: InternalActorContext = {
  actorType: 'INTERNAL_STAFF',
  staffId: STAFF_ID,
  sessionId: 'session-test-197-params',
  roles: ['LEASING'],
  projectScope: { mode: 'ALL_PROJECTS', projectIds: [] },
  permissions: ['contract:write'],
};
const paramsCommand = (overrides: Record<string, unknown> = {}) => ({
  lessorName: '测试-勿用-出租方甲',
  entrustPartyId: ENTRUST_PARTY_ID,
  leaseTermMonths: 12,
  paymentMethod: 'QUARTERLY',
  payAheadDays: 15,
  depositAmount: '1000.00',
  overdueDailyRate: '0.0200',
  terminationOverdueDays: 10,
  depositRefundDays: 7,
  roundPartialMonthUp: true,
  reason: '测试-勿用-参数配置',
  expectedVersion: null as number | null,
  ...overrides,
});
const captureDomainError = async (promise: Promise<unknown>): Promise<DomainHttpException> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainHttpException) return error;
    throw error;
  }
  throw new Error('预期抛出 DomainHttpException，但实际成功返回');
};

let prisma: PrismaService;
let readService: ContractParamsService;
let writeService: ContractParamsWriteService;

describe('RQ-006 合同参数配置写入（真 PG 服务级）', () => {
  beforeAll(async () => {
    const admin = new PrismaService({ datasources: { db: { url: BASE_MIGRATOR_DB_URL } } });
    await admin.$connect();
    await admin.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${SCHEMA_NAME}"`);
    await admin.$executeRawUnsafe(`GRANT ALL ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
    execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: API_ROOT, env: { ...process.env, DATABASE_URL: MIGRATOR_SCHEMA_URL }, stdio: 'pipe' });
    await admin.$executeRawUnsafe(`GRANT USAGE ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
    await admin.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
    await admin.$disconnect();
    prisma = new PrismaService({ datasources: { db: { url: SCHEMA_URL } } });
    await prisma.$connect();
    readService = new ContractParamsService(prisma);
    writeService = new ContractParamsWriteService(prisma, new AuditLogWriter(prisma, clock), readService, new InMemoryIdempotencyStore(), clock);
    await prisma.project.create({
      data: {
        id: PROJECT_ID,
        code: '测试-勿用-P197W',
        name: '测试-勿用-项目197W',
        contractedAreaSqm: new Prisma.Decimal('1000.00'),
        handoverDate: new Date('2026-12-01T00:00:00.000Z'),
      },
    });
    await prisma.entrustParty.create({ data: { id: ENTRUST_PARTY_ID, oralName: '测试-勿用-口述委托方', agreementPartyName: '测试-勿用-协议委托方' } });
  });

  beforeEach(async () => {
    clock.reset();
    await prisma.contractParameterConfig.deleteMany({});
  });

  afterAll(async () => {
    await prisma.$disconnect();
    const admin = new PrismaService({ datasources: { db: { url: BASE_MIGRATOR_DB_URL } } });
    await admin.$connect();
    await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA_NAME}" CASCADE`);
    await admin.$disconnect();
  });

  it('首次创建配置（expectedVersion:null）落库 version 0 与版本流水，并写同事务审计；同键同载荷重放不重复写流水/审计', async () => {
    const key = 'idem-create-params-0001';
    const created = await writeService.updateProjectContractParams(PROJECT_ID, paramsCommand() as never, key, ACTOR, '测试-勿用-request-create');
    expect(created.config).toMatchObject({ projectId: PROJECT_ID, lessorName: '测试-勿用-出租方甲', entrustPartyId: ENTRUST_PARTY_ID, version: 0, depositAmount: '1000.00', overdueDailyRate: '0.0200' });
    expect(created.revisions).toHaveLength(1);
    expect(created.revisions[0]).toMatchObject({ version: 1, reason: '测试-勿用-参数配置', actorType: 'INTERNAL_STAFF', actorId: STAFF_ID });
    expect(created.revisions[0]?.snapshot).toMatchObject({ leaseTermMonths: 12, paymentMethod: 'QUARTERLY', depositAmount: '1000.00', parameterConfigVersion: 1 });
    const config = await prisma.contractParameterConfig.findUniqueOrThrow({ where: { projectId: PROJECT_ID } });
    const audits = await prisma.auditLog.findMany({ where: { actionCode: 'contract:param_update', idempotencyKey: key } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ resourceType: 'CONTRACT', resourceId: config.id, projectId: PROJECT_ID, beforeSnapshot: null, outcome: 'SUCCESS', reason: '测试-勿用-参数配置' });

    const replayed = await writeService.updateProjectContractParams(PROJECT_ID, paramsCommand() as never, key, ACTOR, '测试-勿用-request-create-replay');
    expect(replayed).toEqual(created);
    expect(await prisma.contractParameterRevision.count()).toBe(1);
    expect(await prisma.auditLog.count({ where: { actionCode: 'contract:param_update', idempotencyKey: key } })).toBe(1);
    const conflict = await captureDomainError(writeService.updateProjectContractParams(PROJECT_ID, paramsCommand({ depositAmount: '1200.00' }) as never, key, ACTOR, '测试-勿用-request-create-conflict'));
    expect(conflict.getStatus()).toBe(409);
    expect(conflict.errorCode).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });

  it('更新配置（expectedVersion:0）version+1 并追加流水与审计；旧版本与已存在再新建均 409 VERSION_CONFLICT', async () => {
    await writeService.updateProjectContractParams(PROJECT_ID, paramsCommand() as never, 'idem-update-params-0001', ACTOR, '测试-勿用-request-seed');
    const updated = await writeService.updateProjectContractParams(PROJECT_ID, paramsCommand({ payAheadDays: 20, expectedVersion: 0 }) as never, 'idem-update-params-0002', ACTOR, '测试-勿用-request-update');
    expect(updated.config).toMatchObject({ payAheadDays: 20, version: 1 });
    expect(updated.revisions.map((revision) => revision.version)).toEqual([2, 1]);
    // append-only 审计表不随 beforeEach 清理，按本用例幂等键过滤，避免混入前一用例记录。
    const audits = await prisma.auditLog.findMany({ where: { actionCode: 'contract:param_update', idempotencyKey: { in: ['idem-update-params-0001', 'idem-update-params-0002'] } }, orderBy: { occurredAt: 'asc' } });
    expect(audits).toHaveLength(2);
    const updateAudit = audits.find((audit) => audit.idempotencyKey === 'idem-update-params-0002');
    expect(updateAudit?.beforeSnapshot).toMatchObject({ payAheadDays: 15 });
    expect(updateAudit?.afterSnapshot).toMatchObject({ payAheadDays: 20 });

    const stale = await captureDomainError(writeService.updateProjectContractParams(PROJECT_ID, paramsCommand({ payAheadDays: 25, expectedVersion: 0 }) as never, 'idem-update-params-0003', ACTOR, '测试-勿用-request-stale'));
    expect(stale.getStatus()).toBe(409);
    expect(stale.errorCode).toBe('VERSION_CONFLICT');
    const duplicateCreate = await captureDomainError(writeService.updateProjectContractParams(PROJECT_ID, paramsCommand({ expectedVersion: null }) as never, 'idem-update-params-0004', ACTOR, '测试-勿用-request-duplicate'));
    expect(duplicateCreate.getStatus()).toBe(409);
    expect(duplicateCreate.errorCode).toBe('VERSION_CONFLICT');
    expect(await prisma.contractParameterConfig.count()).toBe(1);
    expect(await prisma.contractParameterRevision.count()).toBe(2);
  });

  it('非季付、非法金额/比率、委托方不存在与缺失项目分别拒绝且零写入', async () => {
    const nonQuarterly = await captureDomainError(writeService.updateProjectContractParams(PROJECT_ID, paramsCommand({ paymentMethod: 'MONTHLY' }) as never, 'idem-invalid-params-0001', ACTOR, '测试-勿用-request-monthly'));
    expect(nonQuarterly.getStatus()).toBe(400);
    expect(nonQuarterly.errorCode).toBe('PAYMENT_METHOD_UNSUPPORTED');
    const badAmount = await captureDomainError(writeService.updateProjectContractParams(PROJECT_ID, paramsCommand({ depositAmount: 'abc' }) as never, 'idem-invalid-params-0002', ACTOR, '测试-勿用-request-amount'));
    expect(badAmount.getStatus()).toBe(400);
    expect(badAmount.errorCode).toBe('CONTRACT_PARAM_REQUIRED');
    const missingParty = await captureDomainError(writeService.updateProjectContractParams(PROJECT_ID, paramsCommand({ entrustPartyId: randomUUID() }) as never, 'idem-invalid-params-0003', ACTOR, '测试-勿用-request-party'));
    expect(missingParty.getStatus()).toBe(400);
    expect(missingParty.errorCode).toBe('CONTRACT_PARAM_REQUIRED');
    const missingProject = await captureDomainError(writeService.updateProjectContractParams(randomUUID(), paramsCommand() as never, 'idem-invalid-params-0004', ACTOR, '测试-勿用-request-project'));
    expect(missingProject.getStatus()).toBe(404);
    expect(missingProject.errorCode).toBe('PROJECT_NOT_FOUND');
    expect(await prisma.contractParameterConfig.count()).toBe(0);
    expect(await prisma.contractParameterRevision.count()).toBe(0);
  });
});
