import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Prisma, PrismaClient } from '@prisma/client';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { maskName } from '@sgx/domain-rules/masking';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLogWriter } from '../../src/audit/audit-log.writer';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { InMemoryIdempotencyStore } from '../../src/common/concurrency';
import { DomainHttpException } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { HousingFilingService } from '../../src/contracts/housing-filing.service';

const MIGRATOR_URL = process.env.TEST_MIGRATOR_DATABASE_URL ?? 'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = 'sgx_test_filing_' + randomUUID().slice(0, 8);
const API_ROOT = path.resolve(__dirname, '../..');
const PROJECT_ID = '11111111-2222-4333-8444-555555555207';
const OTHER_PROJECT_ID = '11111111-2222-4333-8444-555555555208';
const BUILDING_ID = '22222222-3333-4444-8555-666666666207';
const OTHER_BUILDING_ID = '22222222-3333-4444-8555-666666666208';
const ROOM_IDS = ['33333333-4444-4555-8666-777777777207', '33333333-4444-4555-8666-777777777208', '33333333-4444-4555-8666-777777777209', '33333333-4444-4555-8666-777777777210'];
const HOUSEHOLD_IDS = ['44444444-5555-4666-8777-888888888207', '44444444-5555-4666-8777-888888888208'];
const TENANT_IDS = ['55555555-6666-4777-8888-999999999207', '55555555-6666-4777-8888-999999999208'];
const STAFF_ID = '66666666-7777-4888-8999-111111111207';
const ENTRUST_PARTY_ID = '77777777-8888-4999-8111-222222222207';
const CONTRACT_IDS = ['88888888-9999-4111-8222-333333333207', '88888888-9999-4111-8222-333333333208', '88888888-9999-4111-8222-333333333209'];
const MISSING_ID = '88888888-9999-4111-8222-333333333299';
const FILING_NO = '黔建备测试-勿用-2026-0001';

const withSchema = (url: string, schema: string): string => {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', schema);
  return parsed.toString();
};

const actor = (overrides: Partial<InternalActorContext> = {}): InternalActorContext => ({
  actorType: 'INTERNAL_STAFF', staffId: STAFF_ID, sessionId: 'session-test-207', roles: ['LEASING'],
  projectScope: { mode: 'ALL_PROJECTS', projectIds: [] }, permissions: ['contract:housing_filing'], ...overrides,
});
const idem = (suffix: string): string => `测试-勿用-住建备案幂等键-${suffix}-207207`;
const command = (overrides: Record<string, unknown> = {}) => ({ toStatus: 'ENTERED' as const, filingNo: FILING_NO, reason: '测试-勿用-住建录入', expectedVersion: 0, ...overrides });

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
let service: HousingFilingService;
const clock = createFixedClock('2026-12-08');

const contractData = (index: number, projectId: string, roomId: string, tenantRefId: string) => ({
  id: CONTRACT_IDS[index], contractNo: '测试-勿用-C-207-000' + (index + 1), projectId, roomId, tenantRefId,
  entrustPartyId: ENTRUST_PARTY_ID, leaseMode: 'INDIVIDUAL' as const, lessorNameSnapshot: '美寓租行家',
  signDate: new Date('2026-12-08'), startDate: new Date('2026-12-08'), endDate: new Date('2027-12-08'),
  monthlyRent: new Prisma.Decimal('993.00'), unitPrice: new Prisma.Decimal('16.55'), leaseTermMonths: 12,
  paymentMethod: 'QUARTERLY' as const, payAheadDays: 15, depositAmount: new Prisma.Decimal('1000.00'),
  overdueDailyRate: new Prisma.Decimal('0.0200'), terminationOverdueDays: 10, depositRefundDays: 7,
  roundPartialMonthUp: true, parameterConfigVersion: 1, status: 'ACTIVE' as const, housingFilingStatus: 'PENDING_ENTRY' as const, version: 0,
});

beforeAll(async () => {
  admin = new PrismaClient({ datasources: { db: { url: MIGRATOR_URL } } });
  await admin.$executeRawUnsafe('CREATE SCHEMA IF NOT EXISTS "' + SCHEMA_NAME + '"');
  await admin.$executeRawUnsafe('GRANT ALL ON SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: API_ROOT, env: { ...process.env, DATABASE_URL: withSchema(MIGRATOR_URL, SCHEMA_NAME) }, stdio: 'pipe',
  });
  prisma = new PrismaService({ datasources: { db: { url: withSchema(MIGRATOR_URL, SCHEMA_NAME) } } });
  await prisma.$connect();
  service = new HousingFilingService(prisma, new AuditLogWriter(prisma, clock), new InMemoryIdempotencyStore(), clock);
  await prisma.project.create({ data: { id: PROJECT_ID, code: '测试-勿用-P207', name: '测试-勿用-项目207', contractedAreaSqm: new Prisma.Decimal('1000.00'), handoverDate: new Date('2026-12-01') } });
  await prisma.project.create({ data: { id: OTHER_PROJECT_ID, code: '测试-勿用-P207B', name: '测试-勿用-项目207B', contractedAreaSqm: new Prisma.Decimal('1000.00'), handoverDate: new Date('2026-12-01') } });
  await prisma.building.create({ data: { id: BUILDING_ID, projectId: PROJECT_ID, code: '测试-勿用-B207', name: '测试-勿用-楼栋207', floorCount: 5, roomsPerFloor: 6 } });
  await prisma.building.create({ data: { id: OTHER_BUILDING_ID, projectId: OTHER_PROJECT_ID, code: '测试-勿用-B207B', name: '测试-勿用-楼栋207B', floorCount: 5, roomsPerFloor: 6 } });
  for (let i = 0; i < 4; i += 1) {
    const other = i === 3;
    await prisma.room.create({ data: { id: ROOM_IDS[i], projectId: other ? OTHER_PROJECT_ID : PROJECT_ID, buildingId: other ? OTHER_BUILDING_ID : BUILDING_ID, roomNumber: '测试-勿用-R207-' + i, floor: 1, unitNo: i + 1, layoutType: 'TWO_BEDROOM', areaSqm: new Prisma.Decimal('60.00') } });
  }
  for (let i = 0; i < 2; i += 1) {
    await prisma.tenantHousehold.create({ data: { id: HOUSEHOLD_IDS[i], projectId: PROJECT_ID, householdKeyCipher: '测试-勿用-户口簿-cipher-207-' + i, householdBlindIndex: '测试-勿用-hh-207-' + i } });
    await prisma.tenant.create({ data: {
      id: TENANT_IDS[i], projectId: PROJECT_ID, householdId: HOUSEHOLD_IDS[i], archiveLabel: '测试-勿用-租客-207-' + i,
      nameCipher: 'cipher-name-207-' + i, nameBlindIndex: '测试-勿用-name-207-' + i, idCardCipher: 'cipher-idcard-207-' + i,
      idCardBlindIndex: '测试-勿用-idcard-207-' + i, phoneCipher: 'cipher-phone-207-' + i, phoneBlindIndex: '测试-勿用-phone-207-' + i,
      gender: 'FEMALE', birthDate: new Date('1990-01-01'), maritalStatus: 'UNMARRIED', workCity: '测试-勿用-城市',
      ownsHighTechZoneProperty: false, emergencyNameCipher: 'cipher-emergency-207', emergencyPhoneCipher: 'cipher-emergency-phone-207',
      emergencyRelation: '父母', stage: 'APPROVED',
    } });
  }
  await prisma.entrustParty.create({ data: { id: ENTRUST_PARTY_ID, oralName: '贵州科学城产业集团', agreementPartyName: '贵阳高新智慧运营管理有限公司' } });
  await prisma.contract.create({ data: contractData(0, PROJECT_ID, ROOM_IDS[0], TENANT_IDS[0]) });
  await prisma.contract.create({ data: contractData(1, PROJECT_ID, ROOM_IDS[1], TENANT_IDS[1]) });
  await prisma.contract.create({ data: contractData(2, OTHER_PROJECT_ID, ROOM_IDS[2], TENANT_IDS[0]) });
});

afterAll(async () => {
  await prisma?.$disconnect();
  if (admin) {
    await admin.$executeRawUnsafe('DROP SCHEMA IF EXISTS "' + SCHEMA_NAME + '" CASCADE');
    await admin.$disconnect();
  }
});

beforeEach(async () => {
  clock.reset();
  await prisma.contractHousingFilingLog.deleteMany({});
  await prisma.contract.updateMany({ data: { housingFilingStatus: 'PENDING_ENTRY', housingFilingNo: null, version: 0 } });
});

describe('RQ-006 §4.2/§5.2 住建备案五态流转真 PG 集成（AC-2）', () => {
  it('五态逐步流转：备案号必填、流水与审计逐条落库、终态与跳态 409', async () => {
    const entered = await service.transitionHousingFiling(CONTRACT_IDS[0], command(), idem('step1'), actor(), 'req-f1');
    expect(entered).toMatchObject({
      contractId: CONTRACT_IDS[0], housingFilingStatus: 'ENTERED', housingFilingNo: FILING_NO, version: 1,
      log: { fromStatus: 'PENDING_ENTRY', toStatus: 'ENTERED', filingNoSnapshot: FILING_NO, reason: '测试-勿用-住建录入', actorType: 'INTERNAL_STAFF', actorId: STAFF_ID, actorNameMasked: maskName(STAFF_ID), occurredAt: clock.now().toISOString() },
    });
    const review = await service.transitionHousingFiling(CONTRACT_IDS[0], command({ toStatus: 'UNDER_FINAL_REVIEW', filingNo: undefined, expectedVersion: 1 }), idem('step2'), actor(), 'req-f2');
    expect(review).toMatchObject({ housingFilingStatus: 'UNDER_FINAL_REVIEW', housingFilingNo: FILING_NO, version: 2, log: { fromStatus: 'ENTERED', toStatus: 'UNDER_FINAL_REVIEW', filingNoSnapshot: null } });
    const filed = await service.transitionHousingFiling(CONTRACT_IDS[0], command({ toStatus: 'FILED', filingNo: undefined, expectedVersion: 2 }), idem('step3'), actor(), 'req-f3');
    expect(filed).toMatchObject({ housingFilingStatus: 'FILED', version: 3, log: { fromStatus: 'UNDER_FINAL_REVIEW', toStatus: 'FILED' } });
    await expectDomainError(service.transitionHousingFiling(CONTRACT_IDS[0], command({ toStatus: 'UNDER_FINAL_REVIEW', filingNo: undefined, expectedVersion: 3 }), idem('step4'), actor(), 'req-f4'), 409, 'FILING_TRANSITION_INVALID');
    const logs = await prisma.contractHousingFilingLog.findMany({ where: { contractId: CONTRACT_IDS[0] }, orderBy: { occurredAt: 'asc' } });
    expect(logs.map((row) => [row.fromStatus, row.toStatus])).toEqual([['PENDING_ENTRY', 'ENTERED'], ['ENTERED', 'UNDER_FINAL_REVIEW'], ['UNDER_FINAL_REVIEW', 'FILED']]);
    const audits = await prisma.auditLog.findMany({ where: { actionCode: 'contract:filing_status_change', resourceId: CONTRACT_IDS[0] }, orderBy: { seqNo: 'asc' } });
    expect(audits).toHaveLength(3);
    expect(audits[0]).toMatchObject({ projectId: PROJECT_ID, roomId: ROOM_IDS[0], resourceType: 'CONTRACT', outcome: 'SUCCESS' });
    expect(audits[0].beforeSnapshot).toMatchObject({ housingFilingStatus: 'PENDING_ENTRY', housingFilingNo: null, version: 0 });
    expect(audits[0].afterSnapshot).toMatchObject({ housingFilingStatus: 'ENTERED', housingFilingNo: FILING_NO, version: 1 });
  });

  it('幂等重放不重复写流水/审计；空备案号、跳态、旧版本、越权与缺失合同全部拒绝且零写入', async () => {
    await expectDomainError(service.transitionHousingFiling(CONTRACT_IDS[1], command({ filingNo: undefined }), idem('empty'), actor(), 'req-e1'), 400, 'FILING_NO_REQUIRED');
    await expectDomainError(service.transitionHousingFiling(CONTRACT_IDS[1], command({ toStatus: 'FILED', filingNo: undefined }), idem('jump'), actor(), 'req-e2'), 409, 'FILING_TRANSITION_INVALID');
    await expectDomainError(service.transitionHousingFiling(CONTRACT_IDS[1], command(), idem('finance'), actor({ roles: ['FINANCE'] }), 'req-e3'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(service.transitionHousingFiling(CONTRACT_IDS[1], command(), idem('bm'), actor({ roles: ['BUSINESS_MANAGER'] }), 'req-e4'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(service.transitionHousingFiling(CONTRACT_IDS[1], command(), idem('wrongproj'), actor({ projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [OTHER_PROJECT_ID] } }), 'req-e5'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(service.transitionHousingFiling(CONTRACT_IDS[2], command(), idem('otherproj'), actor({ projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [PROJECT_ID] } }), 'req-e6'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(service.transitionHousingFiling(MISSING_ID, command(), idem('missing'), actor(), 'req-e7'), 404, 'NOT_FOUND');
    expect(await prisma.contractHousingFilingLog.count()).toBe(0);
    const first = await service.transitionHousingFiling(CONTRACT_IDS[1], command(), idem('replay'), actor(), 'req-r1');
    const replay = await service.transitionHousingFiling(CONTRACT_IDS[1], command(), idem('replay'), actor(), 'req-r2');
    expect(replay).toEqual(first);
    await expectDomainError(service.transitionHousingFiling(CONTRACT_IDS[1], command({ filingNo: FILING_NO + '-X', expectedVersion: 1 }), idem('replay'), actor(), 'req-r3'), 409, 'IDEMPOTENCY_KEY_CONFLICT');
    await expectDomainError(service.transitionHousingFiling(CONTRACT_IDS[1], command({ toStatus: 'UNDER_FINAL_REVIEW', filingNo: undefined, expectedVersion: 0 }), idem('stale'), actor(), 'req-r4'), 409, 'VERSION_CONFLICT');
    expect(await prisma.contractHousingFilingLog.count({ where: { contractId: CONTRACT_IDS[1] } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { actionCode: 'contract:filing_status_change', idempotencyKey: idem('replay') } })).toBe(1);
  });
});
