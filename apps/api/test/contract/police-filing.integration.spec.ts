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
import { PoliceFilingService } from '../../src/contracts/police-filing.service';

const MIGRATOR_URL = process.env.TEST_MIGRATOR_DATABASE_URL ?? 'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = 'sgx_test_police_' + randomUUID().slice(0, 8);
const API_ROOT = path.resolve(__dirname, '../..');
const PROJECT_ID = '11111111-2222-4333-8444-555555555217';
const OTHER_PROJECT_ID = '11111111-2222-4333-8444-555555555218';
const BUILDING_ID = '22222222-3333-4444-8555-666666666217';
const OTHER_BUILDING_ID = '22222222-3333-4444-8555-666666666218';
const ROOM_IDS = ['33333333-4444-4555-8666-777777777217', '33333333-4444-4555-8666-777777777218'];
const HOUSEHOLD_IDS = ['44444444-5555-4666-8777-888888888217', '44444444-5555-4666-8777-888888888218'];
const TENANT_IDS = ['55555555-6666-4777-8888-999999999217', '55555555-6666-4777-8888-999999999218'];
const STAFF_ID = '66666666-7777-4888-8999-111111111217';
const ENTRUST_PARTY_ID = '77777777-8888-4999-8111-222222222217';
const CONTRACT_IDS = ['88888888-9999-4111-8222-333333333217', '88888888-9999-4111-8222-333333333218'];
const MISSING_ID = '88888888-9999-4111-8222-333333333299';

const withSchema = (url: string, schema: string): string => {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', schema);
  return parsed.toString();
};

const actor = (overrides: Partial<InternalActorContext> = {}): InternalActorContext => ({
  actorType: 'INTERNAL_STAFF', staffId: STAFF_ID, sessionId: 'session-test-217', roles: ['LEASING'],
  projectScope: { mode: 'ALL_PROJECTS', projectIds: [] }, permissions: ['contract:police_filing'], ...overrides,
});
const idem = (suffix: string): string => `测试-勿用-公安备案幂等键-${suffix}-217217`;
const command = (overrides: Record<string, unknown> = {}) => ({ status: 'REGISTERED' as const, reason: '测试-勿用-公安登记', expectedVersion: 0, ...overrides });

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
let service: PoliceFilingService;
const clock = createFixedClock('2026-12-08');

const contractData = (index: number, projectId: string, roomId: string, tenantRefId: string) => ({
  id: CONTRACT_IDS[index], contractNo: '测试-勿用-C-217-000' + (index + 1), projectId, roomId, tenantRefId,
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
  service = new PoliceFilingService(prisma, new AuditLogWriter(prisma, clock), new InMemoryIdempotencyStore(), clock);
  await prisma.project.create({ data: { id: PROJECT_ID, code: '测试-勿用-P217', name: '测试-勿用-项目217', contractedAreaSqm: new Prisma.Decimal('1000.00'), handoverDate: new Date('2026-12-01') } });
  await prisma.project.create({ data: { id: OTHER_PROJECT_ID, code: '测试-勿用-P217B', name: '测试-勿用-项目217B', contractedAreaSqm: new Prisma.Decimal('1000.00'), handoverDate: new Date('2026-12-01') } });
  await prisma.building.create({ data: { id: BUILDING_ID, projectId: PROJECT_ID, code: '测试-勿用-B217', name: '测试-勿用-楼栋217', floorCount: 5, roomsPerFloor: 6 } });
  await prisma.building.create({ data: { id: OTHER_BUILDING_ID, projectId: OTHER_PROJECT_ID, code: '测试-勿用-B217B', name: '测试-勿用-楼栋217B', floorCount: 5, roomsPerFloor: 6 } });
  for (let i = 0; i < 2; i += 1) {
    const other = i === 1;
    await prisma.room.create({ data: { id: ROOM_IDS[i], projectId: other ? OTHER_PROJECT_ID : PROJECT_ID, buildingId: other ? OTHER_BUILDING_ID : BUILDING_ID, roomNumber: '测试-勿用-R217-' + i, floor: 1, unitNo: i + 1, layoutType: 'TWO_BEDROOM', areaSqm: new Prisma.Decimal('60.00') } });
    await prisma.tenantHousehold.create({ data: { id: HOUSEHOLD_IDS[i], projectId: PROJECT_ID, householdKeyCipher: '测试-勿用-户口簿-cipher-217-' + i, householdBlindIndex: '测试-勿用-hh-217-' + i } });
    await prisma.tenant.create({ data: {
      id: TENANT_IDS[i], projectId: PROJECT_ID, householdId: HOUSEHOLD_IDS[i], archiveLabel: '测试-勿用-租客-217-' + i,
      nameCipher: 'cipher-name-217-' + i, nameBlindIndex: '测试-勿用-name-217-' + i, idCardCipher: 'cipher-idcard-217-' + i,
      idCardBlindIndex: '测试-勿用-idcard-217-' + i, phoneCipher: 'cipher-phone-217-' + i, phoneBlindIndex: '测试-勿用-phone-217-' + i,
      gender: 'FEMALE', birthDate: new Date('1990-01-01'), maritalStatus: 'UNMARRIED', workCity: '测试-勿用-城市',
      ownsHighTechZoneProperty: false, emergencyNameCipher: 'cipher-emergency-217', emergencyPhoneCipher: 'cipher-emergency-phone-217',
      emergencyRelation: '父母', stage: 'APPROVED',
    } });
  }
  await prisma.entrustParty.create({ data: { id: ENTRUST_PARTY_ID, oralName: '贵州科学城产业集团', agreementPartyName: '贵阳高新智慧运营管理有限公司' } });
  await prisma.contract.create({ data: contractData(0, PROJECT_ID, ROOM_IDS[0], TENANT_IDS[0]) });
  await prisma.contract.create({ data: contractData(1, OTHER_PROJECT_ID, ROOM_IDS[1], TENANT_IDS[1]) });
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
  await prisma.contractPoliceFilingLog.deleteMany({});
  await prisma.contract.updateMany({ data: { policeFilingStatus: null, version: 0 } });
});

describe('RQ-006 §4.2/§5.2 公安备案只记状态真 PG 集成（AC-4 上半）', () => {
  it('初始 null 记录 REGISTERED 与后续状态：流水与审计逐条落库，重复同状态 409', async () => {
    const first = await service.updatePoliceFiling(CONTRACT_IDS[0], command(), idem('first'), actor(), 'req-p1');
    expect(first).toMatchObject({
      contractId: CONTRACT_IDS[0], policeFilingStatus: 'REGISTERED', version: 1,
      log: { fromStatus: null, toStatus: 'REGISTERED', reason: '测试-勿用-公安登记', actorType: 'INTERNAL_STAFF', actorId: STAFF_ID, actorNameMasked: maskName(STAFF_ID), occurredAt: clock.now().toISOString() },
    });
    await expectDomainError(service.updatePoliceFiling(CONTRACT_IDS[0], command({ expectedVersion: 1 }), idem('dup'), actor(), 'req-p2'), 409, 'POLICE_FILING_ALREADY_SET');
    const second = await service.updatePoliceFiling(CONTRACT_IDS[0], command({ status: 'ENTERED', expectedVersion: 1 }), idem('second'), actor(), 'req-p3');
    expect(second).toMatchObject({ policeFilingStatus: 'ENTERED', version: 2, log: { fromStatus: 'REGISTERED', toStatus: 'ENTERED' } });
    const logs = await prisma.contractPoliceFilingLog.findMany({ where: { contractId: CONTRACT_IDS[0] }, orderBy: { occurredAt: 'asc' } });
    expect(logs.map((row) => [row.fromStatus, row.toStatus])).toEqual([[null, 'REGISTERED'], ['REGISTERED', 'ENTERED']]);
    const audits = await prisma.auditLog.findMany({ where: { actionCode: 'contract:police_filing_change', resourceId: CONTRACT_IDS[0] }, orderBy: { seqNo: 'asc' } });
    expect(audits).toHaveLength(2);
    expect(audits[0]).toMatchObject({ projectId: PROJECT_ID, roomId: ROOM_IDS[0], resourceType: 'CONTRACT', outcome: 'SUCCESS' });
    expect(audits[0].beforeSnapshot).toMatchObject({ policeFilingStatus: null, version: 0 });
    expect(audits[0].afterSnapshot).toMatchObject({ policeFilingStatus: 'REGISTERED', version: 1 });
  });

  it('幂等重放不重复写流水/审计；非法枚举值、越权、跨项目、缺失合同与旧版本全部拒绝且零写入', async () => {
    await expectDomainError(service.updatePoliceFiling(CONTRACT_IDS[0], command({ status: 'VALIDATED' }), idem('bad'), actor(), 'req-q1'), 400, 'POLICE_FILING_STATUS_INVALID');
    await expectDomainError(service.updatePoliceFiling(CONTRACT_IDS[0], command(), idem('finance'), actor({ roles: ['FINANCE'] }), 'req-q2'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(service.updatePoliceFiling(CONTRACT_IDS[0], command(), idem('bm'), actor({ roles: ['BUSINESS_MANAGER'] }), 'req-q3'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(service.updatePoliceFiling(CONTRACT_IDS[0], command(), idem('wrongproj'), actor({ projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [OTHER_PROJECT_ID] } }), 'req-q4'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(service.updatePoliceFiling(CONTRACT_IDS[1], command(), idem('otherproj'), actor({ projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [PROJECT_ID] } }), 'req-q5'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(service.updatePoliceFiling(MISSING_ID, command(), idem('missing'), actor(), 'req-q6'), 404, 'NOT_FOUND');
    expect(await prisma.contractPoliceFilingLog.count()).toBe(0);
    const first = await service.updatePoliceFiling(CONTRACT_IDS[0], command(), idem('replay'), actor(), 'req-r1');
    const replay = await service.updatePoliceFiling(CONTRACT_IDS[0], command(), idem('replay'), actor(), 'req-r2');
    expect(replay).toEqual(first);
    await expectDomainError(service.updatePoliceFiling(CONTRACT_IDS[0], command({ status: 'ENTERED', expectedVersion: 1 }), idem('replay'), actor(), 'req-r3'), 409, 'IDEMPOTENCY_KEY_CONFLICT');
    await expectDomainError(service.updatePoliceFiling(CONTRACT_IDS[0], command({ status: 'ENTERED', expectedVersion: 0 }), idem('stale'), actor(), 'req-r4'), 409, 'VERSION_CONFLICT');
    expect(await prisma.contractPoliceFilingLog.count({ where: { contractId: CONTRACT_IDS[0] } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { actionCode: 'contract:police_filing_change', idempotencyKey: idem('replay') } })).toBe(1);
  });
});
