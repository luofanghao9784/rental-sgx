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
import { ContractLifecycleService } from '../../src/contracts/contract-lifecycle.service';

const MIGRATOR_URL = process.env.TEST_MIGRATOR_DATABASE_URL ?? 'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = 'sgx_test_lifecycle_' + randomUUID().slice(0, 8);
const API_ROOT = path.resolve(__dirname, '../..');
const PROJECT_ID = '11111111-2222-4333-8444-555555555229';
const OTHER_PROJECT_ID = '11111111-2222-4333-8444-555555555230';
const BUILDING_ID = '22222222-3333-4444-8555-666666666229';
const OTHER_BUILDING_ID = '22222222-3333-4444-8555-666666666230';
const ROOM_IDS = ['33333333-4444-4555-8666-777777777229', '33333333-4444-4555-8666-777777777230', '33333333-4444-4555-8666-777777777231', '33333333-4444-4555-8666-777777777232', '33333333-4444-4555-8666-777777777233'];
const OTHER_ROOM_ID = '33333333-4444-4555-8666-777777777234';
const HOUSEHOLD_ID = '44444444-5555-4666-8777-888888888229';
const TENANT_ID = '55555555-6666-4777-8888-999999999229';
const STAFF_ID = '66666666-7777-4888-8999-111111111229';
const ENTRUST_PARTY_ID = '77777777-8888-4999-8111-222222222229';
const CONTRACT_IDS = ['88888888-9999-4111-8222-333333333229', '88888888-9999-4111-8222-333333333230', '88888888-9999-4111-8222-333333333231', '88888888-9999-4111-8222-333333333232', '88888888-9999-4111-8222-333333333233'];
const OTHER_CONTRACT_ID = '88888888-9999-4111-8222-333333333234';
const MISSING_ID = '88888888-9999-4111-8222-333333333299';

const withSchema = (url: string, schema: string): string => {
  const parsed = new URL(url);
  parsed.searchParams.set('schema', schema);
  return parsed.toString();
};

const actor = (overrides: Partial<InternalActorContext> = {}): InternalActorContext => ({
  actorType: 'INTERNAL_STAFF', staffId: STAFF_ID, sessionId: 'session-test-229', roles: ['LEASING'],
  projectScope: { mode: 'ALL_PROJECTS', projectIds: [] }, permissions: ['contract:write'], ...overrides,
});
const idem = (suffix: string): string => `测试-勿用-生命周期幂等键-${suffix}-229229`;
const command = (overrides: Record<string, unknown> = {}) => ({ action: 'AMEND' as const, reason: '测试-勿用-合同生命周期', expectedVersion: 0, ...overrides });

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
let service: ContractLifecycleService;
const clock = createFixedClock('2026-12-08');

const contractData = (id: string, contractNo: string, projectId: string, roomId: string, parentContractId: string | null = null) => ({
  id, contractNo, projectId, roomId, tenantRefId: TENANT_ID, entrustPartyId: ENTRUST_PARTY_ID, leaseMode: 'INDIVIDUAL' as const,
  lessorNameSnapshot: '美寓租行家', signDate: new Date('2026-12-08'), startDate: new Date('2026-12-08'), endDate: new Date('2027-12-08'),
  monthlyRent: new Prisma.Decimal('993.00'), unitPrice: new Prisma.Decimal('16.55'), leaseTermMonths: 12,
  paymentMethod: 'QUARTERLY' as const, payAheadDays: 15, depositAmount: new Prisma.Decimal('1000.00'),
  overdueDailyRate: new Prisma.Decimal('0.0200'), terminationOverdueDays: 10, depositRefundDays: 7,
  roundPartialMonthUp: true, parameterConfigVersion: 1, status: 'ACTIVE' as const, housingFilingStatus: 'PENDING_ENTRY' as const, version: 0,
  parentContractId,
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
  service = new ContractLifecycleService(prisma, new AuditLogWriter(prisma, clock), new InMemoryIdempotencyStore(), clock);
  await prisma.project.create({ data: { id: PROJECT_ID, code: '测试-勿用-P229', name: '测试-勿用-项目229', contractedAreaSqm: new Prisma.Decimal('1000.00'), handoverDate: new Date('2026-12-01') } });
  await prisma.project.create({ data: { id: OTHER_PROJECT_ID, code: '测试-勿用-P229B', name: '测试-勿用-项目229B', contractedAreaSqm: new Prisma.Decimal('1000.00'), handoverDate: new Date('2026-12-01') } });
  await prisma.building.create({ data: { id: BUILDING_ID, projectId: PROJECT_ID, code: '测试-勿用-B229', name: '测试-勿用-楼栋229', floorCount: 5, roomsPerFloor: 6 } });
  await prisma.building.create({ data: { id: OTHER_BUILDING_ID, projectId: OTHER_PROJECT_ID, code: '测试-勿用-B229B', name: '测试-勿用-楼栋229B', floorCount: 5, roomsPerFloor: 6 } });
  for (let i = 0; i < 5; i += 1) {
    await prisma.room.create({ data: { id: ROOM_IDS[i], projectId: PROJECT_ID, buildingId: BUILDING_ID, roomNumber: '测试-勿用-R229-' + i, floor: 1, unitNo: i + 1, layoutType: 'TWO_BEDROOM', areaSqm: new Prisma.Decimal('60.00') } });
  }
  await prisma.room.create({ data: { id: OTHER_ROOM_ID, projectId: OTHER_PROJECT_ID, buildingId: OTHER_BUILDING_ID, roomNumber: '测试-勿用-R229-B', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: new Prisma.Decimal('60.00') } });
  await prisma.tenantHousehold.create({ data: { id: HOUSEHOLD_ID, projectId: PROJECT_ID, householdKeyCipher: '测试-勿用-户口簿-cipher-229', householdBlindIndex: '测试-勿用-hh-229' } });
  await prisma.tenant.create({ data: {
    id: TENANT_ID, projectId: PROJECT_ID, householdId: HOUSEHOLD_ID, archiveLabel: '测试-勿用-租客-229',
    nameCipher: 'cipher-name-229', nameBlindIndex: '测试-勿用-name-229', idCardCipher: 'cipher-idcard-229', idCardBlindIndex: '测试-勿用-idcard-229',
    phoneCipher: 'cipher-phone-229', phoneBlindIndex: '测试-勿用-phone-229', gender: 'FEMALE', birthDate: new Date('1990-01-01'),
    maritalStatus: 'UNMARRIED', workCity: '测试-勿用-城市', ownsHighTechZoneProperty: false, emergencyNameCipher: 'cipher-emergency-229',
    emergencyPhoneCipher: 'cipher-emergency-phone-229', emergencyRelation: '父母', stage: 'APPROVED',
  } });
  await prisma.entrustParty.create({ data: { id: ENTRUST_PARTY_ID, oralName: '贵州科学城产业集团', agreementPartyName: '贵阳高新智慧运营管理有限公司' } });
  for (const index of [0, 2, 3, 4]) await prisma.contract.create({ data: contractData(CONTRACT_IDS[index], '测试-勿用-C-229-000' + (index + 1), PROJECT_ID, ROOM_IDS[index]) });
  await prisma.contract.create({ data: contractData(CONTRACT_IDS[1], '测试-勿用-C-229-0002', PROJECT_ID, ROOM_IDS[1], CONTRACT_IDS[0]) });
  await prisma.contract.create({ data: contractData(OTHER_CONTRACT_ID, '测试-勿用-C-229-0006', OTHER_PROJECT_ID, OTHER_ROOM_ID) });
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
  await prisma.contractLifecycleLog.deleteMany({});
  await prisma.contract.updateMany({ data: { status: 'ACTIVE', version: 0 } });
});

describe('RQ-006 §4.2/§5.2 合同生命周期真 PG 集成（AC-4 下半）', () => {
  it('AMEND 保持 ACTIVE 并留痕；RENEW 关联已有续租子合同并置 RENEWED', async () => {
    const amended = await service.applyLifecycle(CONTRACT_IDS[0], command(), idem('amend'), actor(), 'req-l1');
    expect(amended).toMatchObject({ contractId: CONTRACT_IDS[0], status: 'ACTIVE', action: 'AMEND', idempotent: false, version: 1, log: { fromStatus: 'ACTIVE', toStatus: 'ACTIVE', action: 'AMEND', targetContractId: null, actorId: STAFF_ID, actorNameMasked: maskName(STAFF_ID) } });
    const renewed = await service.applyLifecycle(CONTRACT_IDS[0], command({ action: 'RENEW', targetContractId: CONTRACT_IDS[1], expectedVersion: 1 }), idem('renew'), actor(), 'req-l2');
    expect(renewed).toMatchObject({ status: 'RENEWED', action: 'RENEW', version: 2, log: { fromStatus: 'ACTIVE', toStatus: 'RENEWED', targetContractId: CONTRACT_IDS[1] } });
    expect(await prisma.contractLifecycleLog.count({ where: { contractId: CONTRACT_IDS[0] } })).toBe(2);
    expect(await prisma.auditLog.count({ where: { actionCode: 'contract:amend', resourceId: CONTRACT_IDS[0] } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { actionCode: 'contract:renew', resourceId: CONTRACT_IDS[0] } })).toBe(1);
  });

  it('TERMINATE/RESCIND 流转、重复解除幂等 200 不重复留痕、非法流转 409', async () => {
    await service.applyLifecycle(CONTRACT_IDS[2], command({ action: 'TERMINATE' }), idem('term'), actor(), 'req-m1');
    const rescinded = await service.applyLifecycle(CONTRACT_IDS[3], command({ action: 'RESCIND' }), idem('rescind'), actor(), 'req-m2');
    expect(rescinded).toMatchObject({ status: 'RESCINDED', version: 1, idempotent: false, log: { toStatus: 'RESCINDED' } });
    const again = await service.applyLifecycle(CONTRACT_IDS[3], command({ action: 'RESCIND', expectedVersion: 1 }), idem('rescind-again'), actor(), 'req-m3');
    expect(again).toMatchObject({ status: 'RESCINDED', version: 1, idempotent: true, log: null });
    expect(await prisma.contractLifecycleLog.count({ where: { contractId: CONTRACT_IDS[3] } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { actionCode: 'contract:rescind', resourceId: CONTRACT_IDS[3] } })).toBe(1);
    await expectDomainError(service.applyLifecycle(CONTRACT_IDS[2], command({ action: 'RESCIND', expectedVersion: 1 }), idem('bad-rescind'), actor(), 'req-m4'), 409, 'CONTRACT_STATUS_TRANSITION_INVALID');
    await expectDomainError(service.applyLifecycle(CONTRACT_IDS[3], command({ action: 'RENEW', targetContractId: CONTRACT_IDS[1], expectedVersion: 1 }), idem('renew-rescinded'), actor(), 'req-m5'), 409, 'CONTRACT_TERMINATED');
    await expectDomainError(service.applyLifecycle(CONTRACT_IDS[2], command({ action: 'AMEND', expectedVersion: 1 }), idem('amend-terminated'), actor(), 'req-m6'), 409, 'CONTRACT_STATUS_TRANSITION_INVALID');
  });

  it('续租目标校验、旧版本/越权/跨项目/缺失拒绝、幂等重放不重复写', async () => {
    await expectDomainError(service.applyLifecycle(CONTRACT_IDS[4], command({ action: 'RENEW' }), idem('no-target'), actor(), 'req-n1'), 409, 'CONTRACT_STATUS_TRANSITION_INVALID');
    await expectDomainError(service.applyLifecycle(CONTRACT_IDS[4], command({ action: 'RENEW', targetContractId: CONTRACT_IDS[1] }), idem('wrong-target'), actor(), 'req-n2'), 409, 'CONTRACT_STATUS_TRANSITION_INVALID');
    await expectDomainError(service.applyLifecycle(CONTRACT_IDS[4], command(), idem('finance'), actor({ roles: ['FINANCE'] }), 'req-n3'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(service.applyLifecycle(OTHER_CONTRACT_ID, command(), idem('cross'), actor({ projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [PROJECT_ID] } }), 'req-n4'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(service.applyLifecycle(MISSING_ID, command(), idem('missing'), actor(), 'req-n5'), 404, 'NOT_FOUND');
    const first = await service.applyLifecycle(CONTRACT_IDS[4], command(), idem('replay'), actor(), 'req-n6');
    const replay = await service.applyLifecycle(CONTRACT_IDS[4], command(), idem('replay'), actor(), 'req-n7');
    expect(replay).toEqual(first);
    await expectDomainError(service.applyLifecycle(CONTRACT_IDS[4], command({ action: 'TERMINATE', expectedVersion: 1 }), idem('replay'), actor(), 'req-n8'), 409, 'IDEMPOTENCY_KEY_CONFLICT');
    await expectDomainError(service.applyLifecycle(CONTRACT_IDS[4], command({ reason: '测试-勿用-旧版本' }), idem('stale'), actor(), 'req-n9'), 409, 'VERSION_CONFLICT');
    expect(await prisma.contractLifecycleLog.count({ where: { contractId: CONTRACT_IDS[4] } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { actionCode: 'contract:amend', idempotencyKey: idem('replay') } })).toBe(1);
  });
});