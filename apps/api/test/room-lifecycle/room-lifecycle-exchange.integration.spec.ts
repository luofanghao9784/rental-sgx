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
import { RoomLifecycleExchangeReadService } from '../../src/room-lifecycle/room-lifecycle.exchange-read.service';
import { RoomLifecycleExchangeService } from '../../src/room-lifecycle/room-lifecycle.exchange.service';

const BASE_TEST_DB_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://sgx_app:sgx_app_dev@127.0.0.1:5432/rental_sgx_test';
const BASE_MIGRATOR_DB_URL = process.env.TEST_MIGRATOR_DATABASE_URL || BASE_TEST_DB_URL;
const SCHEMA_NAME = `sgx_test_room_exchange_${randomUUID().slice(0, 8)}`;
const withSchema = (rawUrl: string, schema: string) => {
  const url = new URL(rawUrl);
  url.searchParams.set('schema', schema);
  return url.toString();
};
const clock = createFixedClock('2026-12-08');
let prisma: PrismaService;
let migratorPrisma: PrismaService;
let service: RoomLifecycleExchangeService;
let readService: RoomLifecycleExchangeReadService;
let projectId: string;
let otherProjectId: string;
let tenantRefId: string;
let entrustPartyId: string;

const leasingActor: InternalActorContext = {
  actorType: 'INTERNAL_STAFF', staffId: '11111111-1111-4111-8111-111111111194', sessionId: 'session-194-exchange',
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

async function createRoom(project: string, buildingId: string, overrides: Record<string, unknown> = {}) {
  const suffix = randomUUID().slice(0, 8);
  const room = await prisma.room.create({
    data: { projectId: project, buildingId, roomNumber: `测试-勿用-R-${suffix}`, floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '60.00', status: 'AVAILABLE', readiness: true, ...overrides },
  });
  await prisma.roomPricing.create({ data: { roomId: room.id, projectId: project, unitPrice: '20.00', pricingStatus: 'PRICED' } });
  return room;
}

async function createContract(targetRoomId: string, overrides: Record<string, unknown> = {}) {
  const suffix = randomUUID().slice(0, 8);
  return prisma.contract.create({
    data: {
      contractNo: `测试-勿用-C-${suffix}`, projectId, roomId: targetRoomId, tenantRefId, entrustPartyId,
      leaseMode: 'INDIVIDUAL', lessorNameSnapshot: '测试-勿用-出租人',
      signDate: new Date('2025-12-10'), startDate: new Date('2025-12-10'), endDate: new Date('2026-12-09'),
      monthlyRent: '1200.00', unitPrice: '20.00', leaseTermMonths: 12, paymentMethod: 'QUARTERLY', payAheadDays: 15,
      depositAmount: '1000.00', overdueDailyRate: '0.0200', terminationOverdueDays: 10, depositRefundDays: 7,
      roundPartialMonthUp: false, parameterConfigVersion: 1, ...overrides,
    },
  });
}

const exchangeBody = (targetRoomId: string, extra: Record<string, unknown> = {}) => ({
  targetRoomId, reasonCategory: 'HOUSE_ISSUE', houseIssueReason: '测试-勿用-墙体开裂',
  expectedContractVersion: 0, expectedSourceRoomVersion: 0, expectedTargetRoomVersion: 0, ...extra,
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
  const auditWriter = new AuditLogWriter(prisma, clock);
  service = new RoomLifecycleExchangeService(prisma, auditWriter, clock, new InMemoryIdempotencyStore());
  readService = new RoomLifecycleExchangeReadService(prisma);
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
  const project = await prisma.project.create({ data: { code: `测试-勿用-P194-${suffix}`, name: '测试-勿用-换房项目', contractedAreaSqm: '32015.20', handoverDate: new Date('2026-12-31') } });
  projectId = project.id;
  const otherProject = await prisma.project.create({ data: { code: `测试-勿用-P194-OTHER-${suffix}`, name: '测试-勿用-其它项目', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-31') } });
  otherProjectId = otherProject.id;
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

async function seedExchangeScene() {
  const building = await prisma.building.create({ data: { projectId, code: `测试-勿用-194栋-${randomUUID().slice(0, 8)}`, name: '测试-勿用-194栋', floorCount: 5, roomsPerFloor: 6 } });
  const sourceRoom = await createRoom(projectId, building.id, { status: 'OCCUPIED' });
  // Room 在 (buildingId, floor, unitNo) 上有唯一约束，同一楼栋的目标房需用不同楼层。
  const targetRoom = await createRoom(projectId, building.id, { floor: 2 });
  const otherBuilding = await prisma.building.create({ data: { projectId: otherProjectId, code: `测试-勿用-195栋-${randomUUID().slice(0, 8)}`, name: '测试-勿用-195栋', floorCount: 5, roomsPerFloor: 6 } });
  const otherTargetRoom = await createRoom(otherProjectId, otherBuilding.id);
  const contract = await createContract(sourceRoom.id);
  return { sourceRoom, targetRoom, otherTargetRoom, contract };
}

describe('RQ-004 AC-5 换房链（真 PG16）', () => {
  it('房屋问题换房落 INITIATED 换房链、服务费 0.00、源房转退租中、目标房仅版本递增并留痕审计', async () => {
    const { sourceRoom, targetRoom, contract } = await seedExchangeScene();
    const result = await service.exchangeContract(contract.id, exchangeBody(targetRoom.id), idempotencyKey(), leasingActor, 'req-194-exchange');
    expect(result.chain).toMatchObject({
      chainStatus: 'INITIATED', reasonCategory: 'HOUSE_ISSUE', sourceContractId: contract.id,
      sourceRoomId: sourceRoom.id, targetRoomId: targetRoom.id, serviceFee: '0.00', version: 0,
    });
    expect(result.sourceRoomStatus).toBe('CHECKING_OUT');
    expect(result.sourceRoomVersion).toBe(1);
    expect(result.targetRoomVersion).toBe(1);
    const chain = await prisma.roomExchangeChain.findUnique({ where: { id: result.chain.chainId } });
    expect(chain).toMatchObject({ chainStatus: 'INITIATED', houseIssueReason: '测试-勿用-墙体开裂' });
    expect(chain?.serviceFee.toFixed(2)).toBe('0.00');
    expect((await prisma.room.findUnique({ where: { id: sourceRoom.id } }))).toMatchObject({ status: 'CHECKING_OUT', version: 1 });
    expect((await prisma.room.findUnique({ where: { id: targetRoom.id } }))).toMatchObject({ status: 'AVAILABLE', version: 1 });
    const history = await prisma.roomStatusHistory.findMany({ where: { roomId: sourceRoom.id } });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ eventType: 'START_EXCHANGE', fromStatus: 'OCCUPIED', toStatus: 'CHECKING_OUT', contractId: contract.id });
    expect(await prisma.auditLog.count({ where: { actionCode: 'room:exchange_initiate', resourceId: contract.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { actionCode: 'room:status_change', resourceId: sourceRoom.id } })).toBe(1);
    const read = await readService.getExchangeChain(result.chain.chainId, leasingActor);
    expect(read).toMatchObject({ chainId: result.chain.chainId, serviceFee: '0.00', targetRoomId: targetRoom.id });
    await expectDomainError(() => readService.getExchangeChain(result.chain.chainId, scopedActor), 403, 'AUTH_FORBIDDEN');
  });

  it('服务费大于 0 返回 400、无房屋问题原因返回 400、非房屋问题与同房换房返回 409', async () => {
    const { sourceRoom, targetRoom, contract } = await seedExchangeScene();
    await expectDomainError(() => service.exchangeContract(contract.id, exchangeBody(targetRoom.id, { serviceFee: '1.00' }), idempotencyKey(), leasingActor, 'req-194-fee'), 400, 'EXCHANGE_FEE_MUST_BE_ZERO');
    await expectDomainError(() => service.exchangeContract(contract.id, exchangeBody(targetRoom.id, { houseIssueReason: '' }), idempotencyKey(), leasingActor, 'req-194-reason'), 400, 'EXCHANGE_REASON_REQUIRED');
    await expectDomainError(() => service.exchangeContract(contract.id, exchangeBody(targetRoom.id, { reasonCategory: 'RENT_DISPUTE' }), idempotencyKey(), leasingActor, 'req-194-category'), 409, 'EXCHANGE_NOT_ALLOWED');
    await expectDomainError(() => service.exchangeContract(contract.id, exchangeBody(sourceRoom.id), idempotencyKey(), leasingActor, 'req-194-same'), 409, 'EXCHANGE_NOT_ALLOWED');
    expect(await prisma.roomExchangeChain.count({ where: { sourceContractId: contract.id } })).toBe(0);
    expect(await prisma.roomStatusHistory.count({ where: { roomId: sourceRoom.id } })).toBe(0);
  });

  it('目标房非 AVAILABLE 409、在途换房链重复 409、版本冲突 409、财务与跨项目 403', async () => {
    const { targetRoom, otherTargetRoom, contract } = await seedExchangeScene();
    await prisma.room.update({ where: { id: targetRoom.id }, data: { status: 'OCCUPIED' } });
    await expectDomainError(() => service.exchangeContract(contract.id, exchangeBody(targetRoom.id), idempotencyKey(), leasingActor, 'req-194-occupied'), 409, 'EXCHANGE_NOT_ALLOWED');
    await prisma.room.update({ where: { id: targetRoom.id }, data: { status: 'AVAILABLE' } });
    await service.exchangeContract(contract.id, exchangeBody(targetRoom.id), idempotencyKey(), leasingActor, 'req-194-first');
    await expectDomainError(() => service.exchangeContract(contract.id, exchangeBody(targetRoom.id), idempotencyKey(), leasingActor, 'req-194-inflight'), 409, 'EXCHANGE_NOT_ALLOWED');
    const freshScene = await seedExchangeScene();
    await expectDomainError(() => service.exchangeContract(freshScene.contract.id, exchangeBody(freshScene.targetRoom.id, { expectedTargetRoomVersion: 9 }), idempotencyKey(), leasingActor, 'req-194-ver'), 409, 'VERSION_CONFLICT');
    await expectDomainError(() => service.exchangeContract(freshScene.contract.id, exchangeBody(otherTargetRoom.id), idempotencyKey(), scopedActor, 'req-194-other-project'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(() => service.exchangeContract(freshScene.contract.id, exchangeBody(freshScene.targetRoom.id), idempotencyKey(), financeActor, 'req-194-fin'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(() => readService.getExchangeChain('99999999-9999-4999-8999-999999999194', scopedActor), 403, 'AUTH_FORBIDDEN');
    expect(await prisma.roomExchangeChain.count({ where: { sourceContractId: freshScene.contract.id } })).toBe(0);
  });

  it('同幂等键重放返回同一条换房链且不重复写历史、审计', async () => {
    const { sourceRoom, targetRoom, contract } = await seedExchangeScene();
    const key = idempotencyKey();
    const first = await service.exchangeContract(contract.id, exchangeBody(targetRoom.id), key, leasingActor, 'req-194-replay');
    const second = await service.exchangeContract(contract.id, exchangeBody(targetRoom.id), key, leasingActor, 'req-194-replay');
    expect(second.chain.chainId).toBe(first.chain.chainId);
    expect(await prisma.roomExchangeChain.count({ where: { sourceContractId: contract.id } })).toBe(1);
    expect(await prisma.roomStatusHistory.count({ where: { roomId: sourceRoom.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { actionCode: 'room:exchange_initiate', resourceId: contract.id } })).toBe(1);
  });
});
