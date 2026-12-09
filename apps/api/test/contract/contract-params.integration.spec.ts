import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DomainHttpException } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { ContractParamsService } from '../../src/contracts/contract-params.service';

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || 'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = 'sgx_test_contract_params_' + randomUUID().slice(0, 8);
const API_ROOT = path.resolve(__dirname, '../..');
const withSchema = (rawUrl: string, schema: string) => {
  const url = new URL(rawUrl);
  url.searchParams.set('schema', schema);
  return url.toString();
};
const SCHEMA_URL = withSchema(BASE_TEST_DB_URL, SCHEMA_NAME);
const MIGRATOR_SCHEMA_URL = withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME);
const projectDbId = (suffix: string) => '55555555-5555-4555-8555-55555555519' + suffix;

const OTHER_PROJECT_ID = projectDbId('8');
const PROJECT_ID = projectDbId('7');
const ENTRUST_PARTY_ID = '66666666-6666-4666-8666-666666666197';
const REVISION_ID_V1 = '77777777-7777-4777-8777-777777777191';
const REVISION_ID_V2 = '77777777-7777-4777-8777-777777777192';
const STAFF_ID = '88888888-8888-4888-8888-888888888197';
const OCCURRED_AT_V1 = new Date('2026-12-08T02:00:00.000Z');
const OCCURRED_AT_V2 = new Date('2026-12-08T03:00:00.000Z');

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
let service: ContractParamsService;

describe('RQ-006 合同参数配置读取（真 PG 服务级）', () => {
  beforeAll(async () => {
    const admin = new PrismaService({ datasources: { db: { url: BASE_MIGRATOR_DB_URL } } });
    await admin.$connect();
    await admin.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${SCHEMA_NAME}"`);
    await admin.$executeRawUnsafe(`GRANT ALL ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
    execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
      cwd: API_ROOT,
      env: { ...process.env, DATABASE_URL: MIGRATOR_SCHEMA_URL },
      stdio: 'pipe',
    });
    await admin.$executeRawUnsafe(`GRANT USAGE ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
    await admin.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
    await admin.$disconnect();
    prisma = new PrismaService({ datasources: { db: { url: SCHEMA_URL } } });
    await prisma.$connect();
    service = new ContractParamsService(prisma);
    await prisma.project.createMany({
      data: [PROJECT_ID, OTHER_PROJECT_ID].map((id, index) => ({
        id,
        code: '测试-勿用-P197' + String.fromCharCode(65 + index),
        name: '测试-勿用-项目197' + String.fromCharCode(65 + index),
        contractedAreaSqm: new Prisma.Decimal('1000.00'),
        handoverDate: new Date('2026-12-01T00:00:00.000Z'),
      })),
    });
    await prisma.entrustParty.create({ data: { id: ENTRUST_PARTY_ID, oralName: '测试-勿用-口述委托方', agreementPartyName: '测试-勿用-协议委托方' } });
    await prisma.contractParameterConfig.create({
      data: {
        projectId: PROJECT_ID,
        lessorName: '测试-勿用-出租方',
        entrustPartyId: ENTRUST_PARTY_ID,
        leaseTermMonths: 12,
        paymentMethod: 'QUARTERLY',
        payAheadDays: 15,
        depositAmount: new Prisma.Decimal('1000.00'),
        overdueDailyRate: new Prisma.Decimal('0.0200'),
        terminationOverdueDays: 10,
        depositRefundDays: 7,
        roundPartialMonthUp: true,
        earnestAmount: new Prisma.Decimal('500.00'),
        version: 2,
      },
    });
    const config = await prisma.contractParameterConfig.findUniqueOrThrow({ where: { projectId: PROJECT_ID } });
    await prisma.contractParameterRevision.createMany({
      data: [
        {
          id: REVISION_ID_V1,
          configId: config.id,
          version: 1,
          snapshot: { leaseTermMonths: 12, paymentMethod: 'QUARTERLY', depositAmount: '1000.00' },
          reason: '测试-勿用-初始配置',
          actorType: 'INTERNAL_STAFF',
          actorId: STAFF_ID,
          occurredAt: OCCURRED_AT_V1,
        },
        {
          id: REVISION_ID_V2,
          configId: config.id,
          version: 2,
          snapshot: { leaseTermMonths: 12, paymentMethod: 'QUARTERLY', depositAmount: '1000.00', payAheadDays: 15 },
          reason: '测试-勿用-参数变更',
          actorType: 'INTERNAL_STAFF',
          actorId: STAFF_ID,
          occurredAt: OCCURRED_AT_V2,
        },
      ],
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
    const admin = new PrismaService({ datasources: { db: { url: BASE_MIGRATOR_DB_URL } } });
    await admin.$connect();
    await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA_NAME}" CASCADE`);
    await admin.$disconnect();
  });

  it('项目未配置参数时返回 config:null 与空版本流水，不报错', async () => {
    const payload = await service.getProjectContractParams(OTHER_PROJECT_ID);
    expect(payload.projectId).toBe(OTHER_PROJECT_ID);
    expect(payload.config).toBeNull();
    expect(payload.revisions).toEqual([]);
  });

  it('返回最新参数配置：金额/比率字符串化、委托方双名称与待核状态、版本号透传', async () => {
    const payload = await service.getProjectContractParams(PROJECT_ID);
    expect(payload.config).toMatchObject({
      projectId: PROJECT_ID,
      lessorName: '测试-勿用-出租方',
      entrustPartyId: ENTRUST_PARTY_ID,
      leaseTermMonths: 12,
      paymentMethod: 'QUARTERLY',
      payAheadDays: 15,
      depositAmount: '1000.00',
      overdueDailyRate: '0.0200',
      terminationOverdueDays: 10,
      depositRefundDays: 7,
      roundPartialMonthUp: true,
      earnestAmount: '500.00',
      version: 2,
    });
    expect(payload.config?.entrustParty).toEqual({
      id: ENTRUST_PARTY_ID,
      oralName: '测试-勿用-口述委托方',
      agreementPartyName: '测试-勿用-协议委托方',
      verificationStatus: 'PENDING_VERIFICATION',
    });
  });

  it('版本流水按 version 倒序返回，含快照、原因、操作者与时间', async () => {
    const payload = await service.getProjectContractParams(PROJECT_ID);
    expect(payload.revisions.map((revision) => revision.version)).toEqual([2, 1]);
    expect(payload.revisions[0]).toMatchObject({
      id: REVISION_ID_V2,
      version: 2,
      reason: '测试-勿用-参数变更',
      actorType: 'INTERNAL_STAFF',
      actorId: STAFF_ID,
      occurredAt: OCCURRED_AT_V2.toISOString(),
    });
    expect(payload.revisions[0]?.snapshot).toMatchObject({ payAheadDays: 15 });
    expect(payload.revisions[1]).toMatchObject({ id: REVISION_ID_V1, version: 1, reason: '测试-勿用-初始配置' });
  });

  it('项目不存在时返回 404 PROJECT_NOT_FOUND', async () => {
    const error = await captureDomainError(service.getProjectContractParams(randomUUID()));
    expect(error.getStatus()).toBe(404);
    expect(error.errorCode).toBe('PROJECT_NOT_FOUND');
  });
});
