import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLogWriter } from '../../src/audit/audit-log.writer';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { PrismaService } from '../../src/common/prisma.service';
import { DomainHttpException } from '../../src/common/http-envelope';
import { InMemoryIdempotencyStore } from '../../src/common/concurrency/concurrency-guard';
import type { CheckoutTriggerPort, EarlyTerminationTriggerEvent } from '../../src/room-lifecycle/room-lifecycle.contract.ports';
import { RoomLifecycleEarlyTerminationService } from '../../src/room-lifecycle/room-lifecycle.early-termination.service';

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = `sgx_test_room_termination_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const url = new URL(rawUrl);
  url.searchParams.set('schema', schema);
  return url.toString();
};
const clock = createFixedClock('2026-12-08');
const notifications: EarlyTerminationTriggerEvent[] = [];
const triggerStub: CheckoutTriggerPort = { notifyEarlyTermination: async (input) => { notifications.push(input); } };
let prisma: PrismaService;
let migratorPrisma: PrismaService;
let service: RoomLifecycleEarlyTerminationService;
let projectId: string;
let tenantRefId: string;
let entrustPartyId: string;
let buildingId: string;
// Room 在 (buildingId, floor, unitNo) 上有唯一约束，同一楼栋测试房按序分配 unit_no。
let roomUnitSeq = 0;

const leasingActor: InternalActorContext = {
  actorType: 'INTERNAL_STAFF', staffId: '11111111-1111-4111-8111-111111111194', sessionId: 'session-194-termination',
  roles: ['LEASING'], projectScope: { mode: 'ALL_PROJECTS', projectIds: [] }, permissions: [],
};
const scopedActor: InternalActorContext = {
  ...leasingActor, staffId: '11111111-1111-4111-8111-111111111195', projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [] },
};
const financeActor: InternalActorContext = { ...leasingActor, staffId: '11111111-1111-4111-8111-111111111196', roles: ['FINANCE'] };
const idempotencyKey = () => `测试-勿用-idem-194-${randomUUID()}`;

async function expectDomainError(action: () => Promise<unknown>, status: number, errorCode: string) {
  const caught = await action().then(
    () => expect.unreachable('预期抛出 DomainHttpException，但实际成功'),
    (error: unknown) => error,
  );
  expect(caught).toBeInstanceOf(DomainHttpException);
  const domainError = caught as DomainHttpException;
  expect(domainError.getStatus()).toBe(status);
  expect(domainError.errorCode).toBe(errorCode);
  return domainError;
}

async function createOccupiedRoom() {
  const suffix = randomUUID().slice(0, 8);
  const room = await prisma.room.create({
    data: { projectId, buildingId, roomNumber: `测试-勿用-R-${suffix}`, floor: 1, unitNo: (roomUnitSeq += 1), layoutType: 'TWO_BEDROOM', areaSqm: '60.00', status: 'OCCUPIED', readiness: true },
  });
  await prisma.roomPricing.create({ data: { roomId: room.id, projectId, unitPrice: '20.00', pricingStatus: 'PRICED' } });
  return room;
}

async function createContract(endDate: string, roomId: string, overrides: Record<string, unknown> = {}) {
  const suffix = randomUUID().slice(0, 8);
  return prisma.contract.create({
    data: {
      contractNo: `测试-勿用-C-${suffix}`, projectId, roomId, tenantRefId, entrustPartyId,
      leaseMode: 'INDIVIDUAL', lessorNameSnapshot: '测试-勿用-出租人',
      signDate: new Date('2025-12-10'), startDate: new Date('2025-12-10'), endDate: new Date(endDate),
      monthlyRent: '1200.00', unitPrice: '20.00', leaseTermMonths: 12, paymentMethod: 'QUARTERLY', payAheadDays: 15,
      depositAmount: '1000.00', overdueDailyRate: '0.0200', terminationOverdueDays: 10, depositRefundDays: 7,
      roundPartialMonthUp: false, parameterConfigVersion: 1, ...overrides,
    },
  });
}

const terminationBody = (extra: Record<string, unknown> = {}) => ({
  expectedDate: '2026-12-09', reason: '测试-勿用-提前退租',
  expectedContractVersion: 0, expectedRoomVersion: 0, ...extra,
});

beforeAll(async () => {
  migratorPrisma = new PrismaService({ datasources: { db: { url: BASE_MIGRATOR_DB_URL } } });
  await migratorPrisma.$connect();
  await migratorPrisma.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${SCHEMA_NAME}"`);
  await migratorPrisma.$executeRawUnsafe(`GRANT ALL ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { cwd: path.resolve(__dirname, '../..'), env: { ...process.env, DATABASE_URL: withSchema(BASE_MIGRATOR_DB_URL, SCHEMA_NAME) }, stdio: 'pipe' });
  await migratorPrisma.$executeRawUnsafe(`GRANT USAGE ON SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  await migratorPrisma.$executeRawUnsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "${SCHEMA_NAME}" TO PUBLIC`);
  prisma = new PrismaService({ datasources: { db: { url: withSchema(BASE_TEST_DB_URL, SCHEMA_NAME) } } });
  await prisma.$connect();
  service = new RoomLifecycleEarlyTerminationService(prisma, new AuditLogWriter(prisma, clock), clock, new InMemoryIdempotencyStore(), triggerStub);
});

afterAll(async () => {
  if (prisma) await prisma.$disconnect();
  if (migratorPrisma) {
    await migratorPrisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA_NAME}" CASCADE`);
    await migratorPrisma.$disconnect();
  }
});

beforeEach(async () => {
  clock.reset();
  notifications.length = 0;
  roomUnitSeq = 0;
  const suffix = randomUUID().slice(0, 8);
  const project = await prisma.project.create({ data: { code: `测试-勿用-P194-${suffix}`, name: '测试-勿用-退租项目', contractedAreaSqm: '32015.20', handoverDate: new Date('2026-12-31') } });
  projectId = project.id;
  const building = await prisma.building.create({ data: { projectId, code: '测试-勿用-194栋', name: '测试-勿用-194栋', floorCount: 5, roomsPerFloor: 6 } });
  buildingId = building.id;
  const household = await prisma.tenantHousehold.create({ data: { projectId, householdKeyCipher: `测试-勿用-cipher-h-${suffix}`, householdBlindIndex: `bi-194-h-${suffix}` } });
  const tenant = await prisma.tenant.create({
    data: {
      projectId, householdId: household.id, archiveLabel: `测试-勿用-租客-${suffix}`,
      nameCipher: `测试-勿用-cipher-n-${suffix}`, nameBlindIndex: `bi-194-n-${suffix}`,
      idCardCipher: `测试-勿用-cipher-i-${suffix}`, idCardBlindIndex: `bi-194-i-${suffix}`,
      phoneCipher: `测试-勿用-cipher-p-${suffix}`, phoneBlindIndex: `bi-194-p-${suffix}`,
      gender: 'FEMALE', birthDate: new Date('1990-01-01'), maritalStatus: 'UNMARRIED', workCity: '测试-勿用-城市',
      ownsHighTechZoneProperty: false, emergencyNameCipher: '测试-勿用-cipher-en', emergencyPhoneCipher: '测试-勿用-cipher-ep',
      emergencyRelation: '父母', stage: 'APPROVED',
    },
  });
  tenantRefId = tenant.id;
  const party = await prisma.entrustParty.create({ data: { oralName: `测试-勿用-委托方-${suffix}`, agreementPartyName: `测试-勿用-委托方协议-${suffix}` } });
  entrustPartyId = party.id;
});

describe('RQ-004 AC-6 提前退租触发（真 PG16）', () => {
  it('房屋问题提前退租标记金额待确认（Q-08）、房间转退租中、落触发记录并留痕审计与退租入口事件', async () => {
    const room = await createOccupiedRoom();
    const contract = await createContract('2026-12-09', room.id);
    const result = await service.earlyTermination(contract.id, terminationBody({ houseIssueReason: '测试-勿用-墙体开裂' }), idempotencyKey(), leasingActor, 'req-194-termination');
    expect(result.trigger).toMatchObject({
      contractId: contract.id, roomId: room.id, applyDate: '2026-12-08', expectedDate: '2026-12-09',
      noticeDays: 1, earlyTermination: true, settlementBranch: 'EARLY_HOUSE_ISSUE', amountPendingConfirm: true,
      pendingConfirmLabel: '金额待确认（Q-08）', version: 0,
    });
    expect(result.warningMessage).toBe('距合同到期 1 天，不足提前 30 天');
    expect(result.roomStatus).toBe('CHECKING_OUT');
    expect(result.roomVersion).toBe(1);
    const trigger = await prisma.checkoutTriggerRecord.findUnique({ where: { id: result.trigger.triggerRecordId } });
    expect(trigger).toMatchObject({ contractId: contract.id, settlementBranch: 'EARLY_HOUSE_ISSUE', noticeDays: 1, amountPendingConfirm: true });
    expect((await prisma.room.findUnique({ where: { id: room.id } }))).toMatchObject({ status: 'CHECKING_OUT', version: 1 });
    const history = await prisma.roomStatusHistory.findMany({ where: { roomId: room.id } });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ eventType: 'EARLY_TERMINATE', fromStatus: 'OCCUPIED', toStatus: 'CHECKING_OUT', checkoutId: result.trigger.triggerRecordId });
    expect(await prisma.auditLog.count({ where: { actionCode: 'checkout:early_terminate_trigger', resourceId: contract.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { actionCode: 'room:status_change', resourceId: room.id } })).toBe(1);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ contractId: contract.id, roomId: room.id, triggerRecordId: result.trigger.triggerRecordId });
  });

  it('不足 30 天租客原因标记 earlyTermination、满 30 天按合同到期、到期当天 409', async () => {
    const shortRoom = await createOccupiedRoom();
    const shortContract = await createContract('2027-01-06', shortRoom.id);
    const shortResult = await service.earlyTermination(shortContract.id, terminationBody({ expectedDate: '2027-01-06' }), idempotencyKey(), leasingActor, 'req-194-short');
    expect(shortResult.trigger).toMatchObject({ noticeDays: 29, earlyTermination: true, settlementBranch: 'EARLY_TENANT_REASON', amountPendingConfirm: false, pendingConfirmLabel: null });
    expect(shortResult.warningMessage).toBe('距合同到期 29 天，不足提前 30 天');
    const fullRoom = await createOccupiedRoom();
    const fullContract = await createContract('2027-01-07', fullRoom.id);
    const fullResult = await service.earlyTermination(fullContract.id, terminationBody({ expectedDate: '2027-01-07' }), idempotencyKey(), leasingActor, 'req-194-full');
    expect(fullResult.trigger).toMatchObject({ noticeDays: 30, earlyTermination: false, settlementBranch: 'CONTRACT_EXPIRY', amountPendingConfirm: false });
    expect(fullResult.warningMessage).toBeNull();
    const expiredRoom = await createOccupiedRoom();
    const expiredContract = await createContract('2026-12-08', expiredRoom.id);
    await expectDomainError(() => service.earlyTermination(expiredContract.id, terminationBody(), idempotencyKey(), leasingActor, 'req-194-expired'), 409, 'CONTRACT_EXPIRED');
  });

  it('非 ACTIVE 合同 409、版本冲突 409、财务与跨项目 403、同幂等键重放不重复写', async () => {
    const room = await createOccupiedRoom();
    const contract = await createContract('2026-12-09', room.id);
    await expectDomainError(() => service.earlyTermination(contract.id, terminationBody({ expectedRoomVersion: 5 }), idempotencyKey(), leasingActor, 'req-194-ver'), 409, 'VERSION_CONFLICT');
    await expectDomainError(() => service.earlyTermination(contract.id, terminationBody(), idempotencyKey(), financeActor, 'req-194-fin'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(() => service.earlyTermination(contract.id, terminationBody(), idempotencyKey(), scopedActor, 'req-194-scope'), 403, 'AUTH_FORBIDDEN');
    const terminatedRoom = await createOccupiedRoom();
    const terminatedContract = await createContract('2026-12-09', terminatedRoom.id, { status: 'TERMINATED' });
    await expectDomainError(() => service.earlyTermination(terminatedContract.id, terminationBody(), idempotencyKey(), leasingActor, 'req-194-term'), 409, 'CONTRACT_TERMINATED');
    const key = idempotencyKey();
    const first = await service.earlyTermination(contract.id, terminationBody(), key, leasingActor, 'req-194-replay');
    const second = await service.earlyTermination(contract.id, terminationBody(), key, leasingActor, 'req-194-replay');
    expect(second.trigger.triggerRecordId).toBe(first.trigger.triggerRecordId);
    expect(await prisma.checkoutTriggerRecord.count({ where: { contractId: contract.id } })).toBe(1);
    expect(await prisma.roomStatusHistory.count({ where: { roomId: room.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { actionCode: 'checkout:early_terminate_trigger', resourceId: contract.id } })).toBe(1);
  });
});
