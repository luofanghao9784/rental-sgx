import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLogWriter } from '../../src/audit/audit-log.writer';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { InMemoryIdempotencyStore } from '../../src/common/concurrency';
import { DomainHttpException } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';
import { RoomPricingWriteService } from '../../src/pricing/pricing-room-write.service';
import { PricingReadService } from '../../src/pricing/pricing-read.service';
import type { PricingRoomUpdateBody } from '../../src/pricing/pricing.schemas';

const MIGRATOR_URL =
  process.env.TEST_MIGRATOR_DATABASE_URL || 'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = 'sgx_test_room_pricing_' + randomUUID().slice(0, 8);
const SCHEMA_URL = (() => {
  const url = new URL(MIGRATOR_URL);
  url.searchParams.set('schema', SCHEMA_NAME);
  return url.toString();
})();
const PROJECT_ID = '22222222-2222-4222-8222-222222222179';
const BUILDING_ID = '33333333-3333-4333-8333-333333333179';
const ROOM_FIRST_ID = '44444444-4444-4444-8444-444444444181';
const ROOM_OCCUPIED_ID = '44444444-4444-4444-8444-444444444182';
const ROOM_NOT_READY_ID = '44444444-4444-4444-8444-444444444183';
const STAFF_ID = '55555555-5555-4555-8555-555555555179';
const clock = createFixedClock('2026-12-08');
const ACTOR: InternalActorContext = {
  actorType: 'INTERNAL_STAFF',
  staffId: STAFF_ID,
  sessionId: 'session-test-179',
  roles: ['LEASING'],
  projectScope: { mode: 'ALL_PROJECTS', projectIds: [] },
  permissions: ['pricing:write'],
};

function command(overrides: Partial<PricingRoomUpdateBody> = {}): PricingRoomUpdateBody {
  return { unitPrice: '16.55', expectedVersion: null, reason: '测试-勿用-房间定价', ...overrides };
}

async function captureDomainError(promise: Promise<unknown>): Promise<DomainHttpException> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainHttpException) return error;
    throw error;
  }
  throw new Error('预期抛出 DomainHttpException，但实际未抛出');
}

describe('RQ-003 房间定价写入服务真 PG 集成（PostgreSQL 16）', () => {
  let prisma: PrismaService;
  let service: RoomPricingWriteService;

  beforeAll(async () => {
    const bootstrap = new PrismaClient({ datasources: { db: { url: MIGRATOR_URL } } });
    await bootstrap.$connect();
    await bootstrap.$executeRawUnsafe('CREATE SCHEMA IF NOT EXISTS "' + SCHEMA_NAME + '"');
    await bootstrap.$executeRawUnsafe('GRANT ALL ON SCHEMA "' + SCHEMA_NAME + '" TO PUBLIC');
    await bootstrap.$disconnect();
    execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env, DATABASE_URL: SCHEMA_URL },
      stdio: 'pipe',
    });
    prisma = new PrismaService({ datasources: { db: { url: SCHEMA_URL } } });
    await prisma.$connect();
    const readService = new PricingReadService(prisma);
    service = new RoomPricingWriteService(prisma, new AuditLogWriter(prisma, clock), readService, new InMemoryIdempotencyStore(), clock);
    await prisma.project.create({ data: { id: PROJECT_ID, code: '测试-勿用-P179', name: '测试-勿用-项目179', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-08') } });
    await prisma.building.create({ data: { id: BUILDING_ID, projectId: PROJECT_ID, code: '测试-勿用-B179', name: '测试-勿用-楼栋179', floorCount: 3, roomsPerFloor: 10 } });
    const roomBase = { projectId: PROJECT_ID, buildingId: BUILDING_ID, floor: 1, layoutType: 'TWO_BEDROOM' as const, areaSqm: '60.00', isFurnishedDecoration: false };
    await prisma.room.create({ data: { id: ROOM_FIRST_ID, roomNumber: '测试-勿用-R179-1', unitNo: 1, readiness: true, ...roomBase } });
    await prisma.room.create({ data: { id: ROOM_OCCUPIED_ID, roomNumber: '测试-勿用-R179-2', unitNo: 2, readiness: true, status: 'OCCUPIED', ...roomBase } });
    await prisma.room.create({ data: { id: ROOM_NOT_READY_ID, roomNumber: '测试-勿用-R179-3', unitNo: 3, readiness: false, ...roomBase } });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.$executeRawUnsafe('DROP SCHEMA IF EXISTS "' + SCHEMA_NAME + '" CASCADE');
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await prisma.roomPricing.deleteMany({});
    await prisma.roomStatusHistory.deleteMany({});
    await prisma.room.update({ where: { id: ROOM_FIRST_ID }, data: { status: 'UNCLEARED', readiness: true, version: 0 } });
    await prisma.room.update({ where: { id: ROOM_OCCUPIED_ID }, data: { status: 'OCCUPIED', readiness: true, version: 0 } });
    await prisma.room.update({ where: { id: ROOM_NOT_READY_ID }, data: { status: 'UNCLEARED', readiness: false, version: 0 } });
  });

  it('首次定价按 Decimal 计价写入定价快照与 ROOM 审计，同键重放不重复写审计', async () => {
    const detail = await service.updateRoomPricing(ROOM_FIRST_ID, command(), 'test-key-179-1001', ACTOR, 'req-test-179-1001');
    expect(detail).toMatchObject({ roomId: ROOM_FIRST_ID, unitPrice: '16.55', monthlyRent: '993.00', pricingStatus: 'PRICED', readiness: true, version: 0 });
    const room = await prisma.room.findUniqueOrThrow({ where: { id: ROOM_FIRST_ID } });
    expect(room.status).toBe('AVAILABLE');
    const history = await prisma.roomStatusHistory.findFirst({ where: { roomId: ROOM_FIRST_ID } });
    expect(history).toMatchObject({ fromStatus: 'UNCLEARED', toStatus: 'AVAILABLE', eventType: 'PREPARE_READY', actorId: STAFF_ID });
    const audit = await prisma.auditLog.findFirst({ where: { actionCode: 'pricing:room_rent_update', idempotencyKey: 'test-key-179-1001' } });
    expect(audit).toMatchObject({ resourceType: 'ROOM', resourceId: ROOM_FIRST_ID, roomId: ROOM_FIRST_ID, projectId: PROJECT_ID, outcome: 'SUCCESS' });
    expect(toMoneyStr(audit?.amountBefore ?? '0')).toBe('0.00');
    expect(toMoneyStr(audit?.amountAfter ?? '0')).toBe('993.00');
    const replay = await service.updateRoomPricing(ROOM_FIRST_ID, command(), 'test-key-179-1001', ACTOR, 'req-test-179-1002');
    expect(replay).toEqual(detail);
    expect(await prisma.auditLog.count({ where: { idempotencyKey: 'test-key-179-1001' } })).toBe(1);
  });

  it('expectedVersion CAS 生效：旧版本 409、已定价再按 null 新建 409、同键异载荷 409', async () => {
    const first = await service.updateRoomPricing(ROOM_FIRST_ID, command(), 'test-key-179-1010', ACTOR, 'req-test-179-1010');
    const updated = await service.updateRoomPricing(ROOM_FIRST_ID, command({ unitPrice: '17.00', expectedVersion: first.version }), 'test-key-179-1011', ACTOR, 'req-test-179-1011');
    expect(updated).toMatchObject({ unitPrice: '17.00', monthlyRent: '1020.00', version: 1 });
    const stale = await captureDomainError(service.updateRoomPricing(ROOM_FIRST_ID, command({ unitPrice: '17.20', expectedVersion: 0 }), 'test-key-179-1012', ACTOR, 'req-test-179-1012'));
    expect(stale.errorCode).toBe('VERSION_CONFLICT');
    expect(stale.getStatus()).toBe(409);
    const duplicateCreate = await captureDomainError(service.updateRoomPricing(ROOM_FIRST_ID, command({ unitPrice: '17.30' }), 'test-key-179-1013', ACTOR, 'req-test-179-1013'));
    expect(duplicateCreate.errorCode).toBe('VERSION_CONFLICT');
    const conflict = await captureDomainError(service.updateRoomPricing(ROOM_FIRST_ID, command({ unitPrice: '17.40' }), 'test-key-179-1011', ACTOR, 'req-test-179-1014'));
    expect(conflict.errorCode).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(await prisma.roomPricing.count({ where: { roomId: ROOM_FIRST_ID } })).toBe(1);
  });

  it('在租房间 409 锁价、未配完 409 附缺项数、区间/公示校验 400、缺失房间 404', async () => {
    const locked = await captureDomainError(service.updateRoomPricing(ROOM_OCCUPIED_ID, command(), 'test-key-179-1020', ACTOR, 'req-test-179-1020'));
    expect(locked.errorCode).toBe('ROOM_RENT_LOCKED_BY_CONTRACT');
    expect(locked.getStatus()).toBe(409);
    const notReady = await captureDomainError(service.updateRoomPricing(ROOM_NOT_READY_ID, command(), 'test-key-179-1021', ACTOR, 'req-test-179-1021'));
    expect(notReady.errorCode).toBe('ROOM_NOT_READY');
    expect(notReady.getStatus()).toBe(409);
    expect(notReady.details?.[0]).toMatchObject({ missingCount: 0 });
    const outOfRange = await captureDomainError(service.updateRoomPricing(ROOM_FIRST_ID, command({ unitPrice: '18.01' }), 'test-key-179-1022', ACTOR, 'req-test-179-1022'));
    expect(outOfRange.errorCode).toBe('PRICING_UNIT_PRICE_OUT_OF_RANGE');
    expect(outOfRange.getStatus()).toBe(400);
    const tooLow = await captureDomainError(service.updateRoomPricing(ROOM_FIRST_ID, command({ unitPrice: '15.99' }), 'test-key-179-1023', ACTOR, 'req-test-179-1023'));
    expect(tooLow.errorCode).toBe('PRICING_UNIT_PRICE_OUT_OF_RANGE');
    const missing = await captureDomainError(service.updateRoomPricing(randomUUID(), command(), 'test-key-179-1024', ACTOR, 'req-test-179-1024'));
    expect(missing.errorCode).toBe('ROOM_NOT_FOUND');
    expect(await prisma.roomPricing.count({ where: { projectId: PROJECT_ID } })).toBe(0);
  });
});
