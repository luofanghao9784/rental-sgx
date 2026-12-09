import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { maskPerson } from '@sgx/domain-rules/masking';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encryptPii } from '../../src/auth/auth-crypto';
import { DomainHttpException } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { ContractReadService } from '../../src/contracts/contract-read.service';
import type { UnifiedActorContext } from '../../src/external-auth/external-auth.constants';

const MIGRATOR_URL = process.env.TEST_MIGRATOR_DATABASE_URL ?? 'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = 'sgx_test_contract_read_' + randomUUID().slice(0, 8);
const API_ROOT = path.resolve(__dirname, '../..');
const PROJECT_ID = '11111111-1111-4111-8111-111111111206';
const OTHER_PROJECT_ID = '11111111-1111-4111-8111-111111111207';
const BUILDING_ID = '22222222-2222-4222-8222-222222222206';
const OTHER_BUILDING_ID = '22222222-2222-4222-8222-222222222207';
const ROOM_ID = '33333333-3333-4333-8333-333333333206';
const OTHER_ROOM_ID = '33333333-3333-4333-8333-333333333207';
const HOUSEHOLD_ID = '44444444-4444-4444-8444-444444444206';
const OTHER_HOUSEHOLD_ID = '44444444-4444-4444-8444-444444444207';
const TENANT_ID = '55555555-5555-4555-8555-555555555206';
const OTHER_TENANT_ID = '55555555-5555-4555-8555-555555555207';
const STAFF_ID = '66666666-6666-4666-8666-666666666206';
const ENTRUST_PARTY_ID = '77777777-7777-4777-8777-777777777206';
const CONTRACT_ID = '88888888-8888-4888-8888-888888888206';
const OTHER_CONTRACT_ID = '88888888-8888-4888-8888-888888888207';
const TERMINATED_CONTRACT_ID = '88888888-8888-4888-8888-888888888208';
const MISSING_ID = '88888888-8888-4888-8888-888888888299';
const TENANT_NAME = '测试-勿用-详情租客';
const TENANT_ID_CARD = '110101199001011234';
const TENANT_PHONE = '13800138000';

const withSchema = (url: string, schema: string): string => {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', schema);
  return parsed.toString();
};

const actor = (overrides: Partial<UnifiedActorContext> = {}): UnifiedActorContext => ({
  actorType: 'INTERNAL_STAFF', actorId: STAFF_ID, staffId: STAFF_ID, sessionId: 'session-test-206',
  roles: ['LEASING'], projectScope: { mode: 'ALL_PROJECTS', projectIds: [] }, permissions: [], ...overrides,
});

const expectDomainError = async (promise: Promise<unknown>, status: number, code: string): Promise<void> => {
  const caught = await promise.then(
    () => { throw new Error('预期抛出 DomainHttpException，但实际成功'); },
    (error: unknown) => error,
  );
  expect(caught).toBeInstanceOf(DomainHttpException);
  expect((caught as DomainHttpException).getStatus()).toBe(status);
  expect((caught as DomainHttpException).errorCode).toBe(code);
};

let admin: PrismaClient;
let prisma: PrismaService;
let service: ContractReadService;

const contractData = (input: { id: string; contractNo: string; projectId: string; roomId: string; tenantRefId: string; status: 'ACTIVE' | 'TERMINATED' }) => ({
  id: input.id, contractNo: input.contractNo, projectId: input.projectId, roomId: input.roomId,
  tenantRefId: input.tenantRefId, entrustPartyId: ENTRUST_PARTY_ID, leaseMode: 'INDIVIDUAL' as const,
  lessorNameSnapshot: '美寓租行家', signDate: new Date('2026-12-08'), startDate: new Date('2026-12-08'),
  endDate: new Date('2027-12-08'), monthlyRent: new Prisma.Decimal('993.00'), unitPrice: new Prisma.Decimal('16.55'),
  leaseTermMonths: 12, paymentMethod: 'QUARTERLY' as const, payAheadDays: 15,
  depositAmount: new Prisma.Decimal('1000.00'), overdueDailyRate: new Prisma.Decimal('0.0200'),
  terminationOverdueDays: 10, depositRefundDays: 7, roundPartialMonthUp: true, parameterConfigVersion: 1,
  status: input.status, version: 0,
});

beforeAll(async () => {
  admin = new PrismaClient({ datasources: { db: { url: MIGRATOR_URL } } });
  await admin.$executeRawUnsafe('CREATE SCHEMA IF NOT EXISTS "' + SCHEMA_NAME + '"');
  await admin.$executeRawUnsafe('GRANT ALL ON SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: API_ROOT,
    env: { ...process.env, DATABASE_URL: withSchema(MIGRATOR_URL, SCHEMA_NAME) },
    stdio: 'pipe',
  });
  prisma = new PrismaService({ datasources: { db: { url: withSchema(MIGRATOR_URL, SCHEMA_NAME) } } });
  await prisma.$connect();
  service = new ContractReadService(prisma);
  await prisma.project.create({ data: { id: PROJECT_ID, code: '测试-勿用-P206', name: '测试-勿用-项目206', contractedAreaSqm: new Prisma.Decimal('1000.00'), handoverDate: new Date('2026-12-01') } });
  await prisma.project.create({ data: { id: OTHER_PROJECT_ID, code: '测试-勿用-P206B', name: '测试-勿用-项目206B', contractedAreaSqm: new Prisma.Decimal('1000.00'), handoverDate: new Date('2026-12-01') } });
  await prisma.building.create({ data: { id: BUILDING_ID, projectId: PROJECT_ID, code: '测试-勿用-B206', name: '测试-勿用-楼栋206', floorCount: 5, roomsPerFloor: 6 } });
  await prisma.building.create({ data: { id: OTHER_BUILDING_ID, projectId: OTHER_PROJECT_ID, code: '测试-勿用-B206B', name: '测试-勿用-楼栋206B', floorCount: 5, roomsPerFloor: 6 } });
  await prisma.room.create({ data: { id: ROOM_ID, projectId: PROJECT_ID, buildingId: BUILDING_ID, roomNumber: '测试-勿用-R206', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: new Prisma.Decimal('60.00') } });
  await prisma.room.create({ data: { id: OTHER_ROOM_ID, projectId: OTHER_PROJECT_ID, buildingId: OTHER_BUILDING_ID, roomNumber: '测试-勿用-R206B', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: new Prisma.Decimal('60.00') } });
  const tenantSeed = (id: string, householdId: string, projectId: string, suffix: string) => prisma.tenantHousehold.create({
    data: { id: householdId, projectId, householdKeyCipher: '测试-勿用-户口簿-cipher-' + suffix, householdBlindIndex: '测试-勿用-hh-206-' + suffix },
  }).then(() => prisma.tenant.create({
    data: {
      id, projectId, householdId, archiveLabel: '测试-勿用-租客-206-' + suffix,
      nameCipher: encryptPii(TENANT_NAME + suffix), nameBlindIndex: '测试-勿用-name-206-' + suffix,
      idCardCipher: encryptPii(TENANT_ID_CARD), idCardBlindIndex: '测试-勿用-idcard-206-' + suffix,
      phoneCipher: encryptPii(TENANT_PHONE), phoneBlindIndex: '测试-勿用-phone-206-' + suffix,
      gender: 'FEMALE', birthDate: new Date('1990-01-01'), maritalStatus: 'UNMARRIED', workCity: '测试-勿用-城市',
      ownsHighTechZoneProperty: false, emergencyNameCipher: encryptPii('测试-勿用-紧急联系人'),
      emergencyPhoneCipher: encryptPii('13900139000'), emergencyRelation: '父母', stage: 'APPROVED',
    },
  }));
  await tenantSeed(TENANT_ID, HOUSEHOLD_ID, PROJECT_ID, 'A');
  await tenantSeed(OTHER_TENANT_ID, OTHER_HOUSEHOLD_ID, OTHER_PROJECT_ID, 'B');
  await prisma.entrustParty.create({ data: { id: ENTRUST_PARTY_ID, oralName: '贵州科学城产业集团', agreementPartyName: '贵阳高新智慧运营管理有限公司' } });
  await prisma.contract.create({ data: contractData({ id: CONTRACT_ID, contractNo: '测试-勿用-C-206-0001', projectId: PROJECT_ID, roomId: ROOM_ID, tenantRefId: TENANT_ID, status: 'ACTIVE' }) });
  await prisma.contract.create({ data: contractData({ id: TERMINATED_CONTRACT_ID, contractNo: '测试-勿用-C-206-0002', projectId: PROJECT_ID, roomId: ROOM_ID, tenantRefId: TENANT_ID, status: 'TERMINATED' }) });
  await prisma.contract.create({ data: contractData({ id: OTHER_CONTRACT_ID, contractNo: '测试-勿用-C-206-0003', projectId: OTHER_PROJECT_ID, roomId: OTHER_ROOM_ID, tenantRefId: OTHER_TENANT_ID, status: 'ACTIVE' }) });
});

afterAll(async () => {
  await prisma?.$disconnect();
  if (admin) {
    await admin.$executeRawUnsafe('DROP SCHEMA IF EXISTS "' + SCHEMA_NAME + '" CASCADE');
    await admin.$disconnect();
  }
});

describe('RQ-006 §3.1/§6.2 合同详情读取真 PG 集成（AC-1 脱敏）', () => {
  it('内部 LEASING 读取合同详情：参数快照/日期/金额字符串/双名称与全量脱敏 PII', async () => {
    const payload = await service.getContractDetail(CONTRACT_ID, actor());
    expect(payload).toMatchObject({
      contractId: CONTRACT_ID, contractNo: '测试-勿用-C-206-0001', projectId: PROJECT_ID, roomId: ROOM_ID,
      tenantRefId: TENANT_ID, entrustPartyId: ENTRUST_PARTY_ID, leaseMode: 'INDIVIDUAL',
      lessorNameSnapshot: '美寓租行家', signDate: '2026-12-08', startDate: '2026-12-08', endDate: '2027-12-08',
      monthlyRent: '993.00', unitPrice: '16.55', leaseTermMonths: 12, paymentMethod: 'QUARTERLY',
      payAheadDays: 15, depositAmount: '1000.00', overdueDailyRate: '0.0200', terminationOverdueDays: 10,
      depositRefundDays: 7, roundPartialMonthUp: true, parameterConfigVersion: 1, status: 'ACTIVE',
      housingFilingStatus: 'PENDING_ENTRY', housingFilingNo: null, policeFilingStatus: null, version: 0,
      room: { id: ROOM_ID, roomNumber: '测试-勿用-R206' },
      entrustParty: { id: ENTRUST_PARTY_ID, oralName: '贵州科学城产业集团', agreementPartyName: '贵阳高新智慧运营管理有限公司', verificationStatus: 'PENDING_VERIFICATION' },
    });
    expect(payload.tenant).toEqual({ id: TENANT_ID, ...maskPerson({ name: TENANT_NAME + 'A', idCard: TENANT_ID_CARD, phone: TENANT_PHONE }) });
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain(TENANT_NAME + 'A');
    expect(serialized).not.toContain(TENANT_ID_CARD);
    expect(serialized).not.toContain(TENANT_PHONE);
  });

  it('权限矩阵 fail-closed 与项目范围：FINANCE 放行、BM/RM 403、只读委托方按项目范围放行/拒绝', async () => {
    await expect(service.getContractDetail(CONTRACT_ID, actor({ roles: ['FINANCE'] }))).resolves.toMatchObject({ contractId: CONTRACT_ID });
    await expectDomainError(service.getContractDetail(CONTRACT_ID, actor({ roles: ['BUSINESS_MANAGER'] })), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(service.getContractDetail(CONTRACT_ID, actor({ roles: ['REGIONAL_MANAGER'] })), 403, 'AUTH_FORBIDDEN');
    await expect(service.getContractDetail(CONTRACT_ID, actor({ projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [PROJECT_ID] } }))).resolves.toMatchObject({ projectId: PROJECT_ID });
    await expectDomainError(service.getContractDetail(CONTRACT_ID, actor({ projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [OTHER_PROJECT_ID] } })), 403, 'AUTH_FORBIDDEN');
    const readonly = actor({ actorType: 'EXTERNAL_SUBJECT', actorId: 'external-readonly-206', staffId: undefined, roles: ['CLIENT_READONLY'], externalSubjectType: 'CLIENT_READONLY', projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [PROJECT_ID] } });
    await expect(service.getContractDetail(CONTRACT_ID, readonly)).resolves.toMatchObject({ contractId: CONTRACT_ID });
    await expectDomainError(service.getContractDetail(CONTRACT_ID, { ...readonly, projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [OTHER_PROJECT_ID] } }), 403, 'AUTH_FORBIDDEN');
  });

  it('TENANT 仅可读本人有效合同；缺失 404、非法标识 400、未认证 401', async () => {
    const tenant = actor({ actorType: 'EXTERNAL_SUBJECT', actorId: 'external-tenant-206', staffId: undefined, roles: ['TENANT'], externalSubjectType: 'TENANT', tenantProfileId: TENANT_ID, projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [PROJECT_ID] } });
    await expect(service.getContractDetail(CONTRACT_ID, tenant)).resolves.toMatchObject({ contractId: CONTRACT_ID, tenantRefId: TENANT_ID });
    await expectDomainError(service.getContractDetail(CONTRACT_ID, { ...tenant, tenantProfileId: OTHER_TENANT_ID }), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(service.getContractDetail(TERMINATED_CONTRACT_ID, tenant), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(service.getContractDetail(MISSING_ID, actor()), 404, 'NOT_FOUND');
    await expectDomainError(service.getContractDetail('not-a-uuid', actor()), 400, 'VALIDATION_ERROR');
    await expectDomainError(service.getContractDetail(CONTRACT_ID, undefined), 401, 'AUTH_UNAUTHORIZED');
  });
});
