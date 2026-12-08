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
import { NoDepositRefundReadPort } from '../../src/room-lifecycle/room-lifecycle.contract.ports';
import type { DepositRefundReadPort } from '../../src/room-lifecycle/room-lifecycle.contract.ports';
import { RoomLifecycleRenewalService } from '../../src/room-lifecycle/room-lifecycle.renewal.service';

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = `sgx_test_room_renewal_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const url = new URL(rawUrl);
  url.searchParams.set('schema', schema);
  return url.toString();
};
const clock = createFixedClock('2026-12-08');
let prisma: PrismaService;
let migratorPrisma: PrismaService;
let service: RoomLifecycleRenewalService;
let refundedService: RoomLifecycleRenewalService;
let projectId: string;
let roomId: string;
let tenantRefId: string;
let entrustPartyId: string;

const leasingActor: InternalActorContext = {
  actorType: 'INTERNAL_STAFF', staffId: '11111111-1111-4111-8111-111111111194', sessionId: 'session-194-renew',
  roles: ['LEASING'], projectScope: { mode: 'ALL_PROJECTS', projectIds: [] }, permissions: [],
};
const scopedOtherProjectActor: InternalActorContext = {
  actorType: 'INTERNAL_STAFF', staffId: '11111111-1111-4111-8111-111111111195', sessionId: 'session-194-scope',
  roles: ['LEASING'], projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [] }, permissions: [],
};
const financeActor: InternalActorContext = {
  ...leasingActor, staffId: '11111111-1111-4111-8111-111111111196', roles: ['FINANCE'],
};

const renewalBody = (extra: Record<string, unknown> = {}) => ({ expectedContractVersion: 0, expectedRoomVersion: 0, ...extra });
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

async function createContract(overrides: Record<string, unknown> = {}) {
  const suffix = randomUUID().slice(0, 8);
  return prisma.contract.create({
    data: {
      contractNo: `测试-勿用-C-${suffix}`,
      projectId,
      roomId,
      tenantRefId,
      entrustPartyId,
      leaseMode: 'INDIVIDUAL',
      lessorNameSnapshot: '测试-勿用-出租人',
      signDate: new Date('2025-12-10'),
      startDate: new Date('2025-12-10'),
      endDate: new Date('2026-12-09'),
      monthlyRent: '1200.00',
      unitPrice: '20.00',
      leaseTermMonths: 12,
      paymentMethod: 'QUARTERLY',
      payAheadDays: 15,
      depositAmount: '1000.00',
      overdueDailyRate: '0.0200',
      terminationOverdueDays: 10,
      depositRefundDays: 7,
      roundPartialMonthUp: false,
      parameterConfigVersion: 1,
      ...overrides,
    },
  });
}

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
  const auditWriter = new AuditLogWriter(prisma, clock);
  service = new RoomLifecycleRenewalService(prisma, auditWriter, clock, new InMemoryIdempotencyStore(), new NoDepositRefundReadPort());
  const refundedPort: DepositRefundReadPort = { isDepositRefunded: async () => true };
  refundedService = new RoomLifecycleRenewalService(prisma, auditWriter, clock, new InMemoryIdempotencyStore(), refundedPort);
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
  const suffix = randomUUID().slice(0, 8);
  const project = await prisma.project.create({ data: { code: `测试-勿用-P194-${suffix}`, name: '测试-勿用-续租项目', contractedAreaSqm: '32015.20', handoverDate: new Date('2026-12-31') } });
  projectId = project.id;
  const building = await prisma.building.create({ data: { projectId, code: '测试-勿用-194栋', name: '测试-勿用-194栋', floorCount: 5, roomsPerFloor: 6 } });
  const room = await prisma.room.create({ data: { projectId, buildingId: building.id, roomNumber: '测试-勿用-R194', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '60.00', status: 'OCCUPIED', readiness: true } });
  roomId = room.id;
  await prisma.roomPricing.create({ data: { roomId, projectId, unitPrice: '20.00', pricingStatus: 'PRICED' } });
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

describe('RQ-004 AC-4 续租（真 PG16）', () => {
  it('到期前窗口内续租生成 1 年新合同、押金转入不重收、免重审、原合同转 RENEWED 并留痕审计', async () => {
    const existing = await createContract();
    const result = await service.renewContract(existing.id, renewalBody(), idempotencyKey(), leasingActor, 'req-194-renew');
    expect(result.renewedContract.startDate).toBe('2026-12-10');
    expect(result.renewedContract.endDate).toBe('2027-12-09');
    expect(result.renewedContract.monthlyRent).toBe('1200.00');
    expect(result.renewedContract.depositAmount).toBe('1000.00');
    expect(result.newDepositCharge).toBe('0.00');
    expect(result.transferredDepositAmount).toBe('1000.00');
    expect(result.skipQualificationReview).toBe(true);
    expect(result.previousContract).toMatchObject({ contractId: existing.id, status: 'RENEWED', version: 1 });
    expect(result.roomStatus).toBe('OCCUPIED');
    expect(result.roomVersion).toBe(1);
    const renewed = await prisma.contract.findMany({ where: { parentContractId: existing.id } });
    expect(renewed).toHaveLength(1);
    expect(renewed[0]).toMatchObject({ status: 'ACTIVE', contractNo: `${existing.contractNo}-R1` });
    expect(renewed[0].startDate.toISOString().slice(0, 10)).toBe('2026-12-10');
    expect(renewed[0].endDate.toISOString().slice(0, 10)).toBe('2027-12-09');
    const previous = await prisma.contract.findUnique({ where: { id: existing.id } });
    expect(previous).toMatchObject({ status: 'RENEWED', version: 1 });
    const room = await prisma.room.findUnique({ where: { id: roomId } });
    expect(room).toMatchObject({ status: 'OCCUPIED', version: 1 });
    const history = await prisma.roomStatusHistory.findMany({ where: { roomId } });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ eventType: 'RENEW', fromStatus: 'OCCUPIED', toStatus: 'OCCUPIED' });
    const logs = await prisma.contractLifecycleLog.findMany({ where: { contractId: existing.id } });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ action: 'RENEW', fromStatus: 'ACTIVE', toStatus: 'RENEWED', targetContractId: renewed[0].id });
    const audit = await prisma.auditLog.findMany({ where: { resourceId: existing.id } });
    expect(audit.filter((row) => row.actionCode === 'contract:renew')).toHaveLength(1);
    const renewAudit = audit.find((row) => row.actionCode === 'contract:renew');
    expect(renewAudit?.amountBefore?.toFixed(2)).toBe('1000.00');
    expect(renewAudit?.amountAfter?.toFixed(2)).toBe('1000.00');
    const roomAudit = await prisma.auditLog.findMany({ where: { actionCode: 'room:status_change', resourceId: roomId } });
    expect(roomAudit).toHaveLength(1);
    expect(roomAudit[0].amountBefore).toBeNull();
  });

  it('同幂等键重放返回同一新合同且不重复写历史、流水与审计', async () => {
    const existing = await createContract();
    const key = idempotencyKey();
    const first = await service.renewContract(existing.id, renewalBody(), key, leasingActor, 'req-194-replay');
    const second = await service.renewContract(existing.id, renewalBody(), key, leasingActor, 'req-194-replay');
    expect(second.renewedContract.contractId).toBe(first.renewedContract.contractId);
    expect(await prisma.contract.count({ where: { parentContractId: existing.id } })).toBe(1);
    expect(await prisma.roomStatusHistory.count({ where: { roomId } })).toBe(1);
    expect(await prisma.contractLifecycleLog.count({ where: { contractId: existing.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { actionCode: 'contract:renew', resourceId: existing.id } })).toBe(1);
  });

  it('窗口与押金前置校验：过早 409、已过期 409、押金已退 409', async () => {
    const tooEarly = await createContract({ endDate: new Date('2027-01-09') });
    await expectDomainError(() => service.renewContract(tooEarly.id, renewalBody(), idempotencyKey(), leasingActor, 'req-194-early'), 409, 'RENEWAL_TOO_EARLY');
    await prisma.contract.update({ where: { id: tooEarly.id }, data: { status: 'RENEWED' } }); // 释放同房活跃合同唯一槽位
    const expired = await createContract({ endDate: new Date('2026-12-07') });
    await expectDomainError(() => service.renewContract(expired.id, renewalBody(), idempotencyKey(), leasingActor, 'req-194-expired'), 409, 'CONTRACT_EXPIRED');
    await prisma.contract.update({ where: { id: expired.id }, data: { status: 'RENEWED' } }); // 释放同房活跃合同唯一槽位
    const refunded = await createContract();
    await expectDomainError(() => refundedService.renewContract(refunded.id, renewalBody(), idempotencyKey(), leasingActor, 'req-194-refunded'), 409, 'DEPOSIT_ALREADY_REFUNDED');
  });

  it('改价 400、非 ACTIVE 合同 409、版本冲突 409、财务与跨项目 403', async () => {
    const existing = await createContract();
    await expectDomainError(() => service.renewContract(existing.id, renewalBody({ newMonthlyRent: '1300.00' }), idempotencyKey(), leasingActor, 'req-194-rent'), 400, 'RENEWAL_RENT_CHANGE_NOT_ALLOWED');
    const terminated = await createContract({ status: 'TERMINATED' });
    await expectDomainError(() => service.renewContract(terminated.id, renewalBody(), idempotencyKey(), leasingActor, 'req-194-term'), 409, 'CONTRACT_TERMINATED');
    await expectDomainError(() => service.renewContract(existing.id, renewalBody({ expectedContractVersion: 3 }), idempotencyKey(), leasingActor, 'req-194-ver'), 409, 'VERSION_CONFLICT');
    await expectDomainError(() => service.renewContract(existing.id, renewalBody(), idempotencyKey(), financeActor, 'req-194-fin'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(() => service.renewContract(existing.id, renewalBody(), idempotencyKey(), scopedOtherProjectActor, 'req-194-scope'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(() => service.renewContract(existing.id, renewalBody(), idempotencyKey(), undefined, 'req-194-anon'), 401, 'AUTH_UNAUTHORIZED');
    expect(await prisma.contract.count({ where: { parentContractId: existing.id } })).toBe(0);
    expect(await prisma.roomStatusHistory.count({ where: { roomId } })).toBe(0);
  });
});
