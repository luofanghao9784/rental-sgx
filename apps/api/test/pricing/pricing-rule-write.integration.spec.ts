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
import { PricingRuleWriteService } from '../../src/pricing/pricing-rule-write.service';
import type { PricingRuleUpdateBody } from '../../src/pricing/pricing.schemas';

const MIGRATOR_URL =
  process.env.TEST_MIGRATOR_DATABASE_URL || 'postgresql://sgx_migrator:sgx_migrator_dev@127.0.0.1:5432/rental_sgx_test';
const SCHEMA_NAME = 'sgx_test_pricing_write_' + randomUUID().slice(0, 8);
const SCHEMA_URL = (() => {
  const url = new URL(MIGRATOR_URL);
  url.searchParams.set('schema', SCHEMA_NAME);
  return url.toString();
})();
const PROJECT_ID = '22222222-2222-4222-8222-222222222179';
const OTHER_PROJECT_ID = '22222222-2222-4222-8222-222222222180';
const BUILDING_ID = '33333333-3333-4333-8333-333333333179';
const OTHER_BUILDING_ID = '33333333-3333-4333-8333-333333333180';
const ROOM_ID = '44444444-4444-4444-8444-444444444179';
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

function command(overrides: Partial<PricingRuleUpdateBody> = {}): PricingRuleUpdateBody {
  return { scopeType: 'PROJECT', scopeId: PROJECT_ID, expectedVersion: null, reason: '测试-勿用-定价规则变更', ...overrides };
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

describe('RQ-003 定价规则写入服务真 PG 集成（PostgreSQL 16）', () => {
  let prisma: PrismaService;
  let service: PricingRuleWriteService;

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
    service = new PricingRuleWriteService(prisma, new AuditLogWriter(prisma, clock), new InMemoryIdempotencyStore());
    await prisma.project.create({ data: { id: PROJECT_ID, code: '测试-勿用-P179A', name: '测试-勿用-项目179A', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-08') } });
    await prisma.project.create({ data: { id: OTHER_PROJECT_ID, code: '测试-勿用-P179B', name: '测试-勿用-项目179B', contractedAreaSqm: '1000.00', handoverDate: new Date('2026-12-08') } });
    await prisma.building.create({ data: { id: BUILDING_ID, projectId: PROJECT_ID, code: '测试-勿用-B179A', name: '测试-勿用-楼栋179A', floorCount: 3, roomsPerFloor: 10 } });
    await prisma.building.create({ data: { id: OTHER_BUILDING_ID, projectId: OTHER_PROJECT_ID, code: '测试-勿用-B179B', name: '测试-勿用-楼栋179B', floorCount: 3, roomsPerFloor: 10 } });
    await prisma.room.create({ data: { id: ROOM_ID, projectId: PROJECT_ID, buildingId: BUILDING_ID, roomNumber: '测试-勿用-R179A', floor: 1, unitNo: 1, layoutType: 'TWO_BEDROOM', areaSqm: '60.00' } });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.$executeRawUnsafe('DROP SCHEMA IF EXISTS "' + SCHEMA_NAME + '" CASCADE');
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await prisma.pricingRule.deleteMany({});
  });

  it('新建项目级规则落库并与审计同事务，幂等重放不重复写审计、异载荷 409', async () => {
    const key = 'test-key-179-0001';
    const created = await service.updatePricingRule(
      PROJECT_ID,
      command({ unitPriceMin: '16.00', unitPriceMax: '18.00', publicUnitPrice: '17.50' }),
      key,
      ACTOR,
      'req-test-179-0001',
    );
    expect(created).toMatchObject({
      projectId: PROJECT_ID,
      scopeType: 'PROJECT',
      scopeId: PROJECT_ID,
      layoutScopeKey: 'ALL',
      unitPriceMin: '16.00',
      unitPriceMax: '18.00',
      publicUnitPrice: '17.50',
      assessedRent: null,
      version: 0,
    });
    const replay = await service.updatePricingRule(
      PROJECT_ID,
      command({ unitPriceMin: '16.00', unitPriceMax: '18.00', publicUnitPrice: '17.50' }),
      key,
      ACTOR,
      'req-test-179-0002',
    );
    expect(replay).toEqual(created);
    const audits = await prisma.auditLog.findMany({ where: { actionCode: 'pricing:unit_price_update', idempotencyKey: key } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ resourceType: 'PRICING_RULE', resourceId: created.id, projectId: PROJECT_ID, roomId: null, outcome: 'SUCCESS' });
    expect(toMoneyStr(audits[0]?.amountBefore ?? '0')).toBe('0.00');
    expect(toMoneyStr(audits[0]?.amountAfter ?? '0')).toBe('17.50');
    const conflict = await captureDomainError(
      service.updatePricingRule(PROJECT_ID, command({ publicUnitPrice: '17.60' }), key, ACTOR, 'req-test-179-0003'),
    );
    expect(conflict.errorCode).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });

  it('expectedVersion CAS 生效、显式 null 清空覆写，审计改前/改后 NULL 记 0.00', async () => {
    await service.updatePricingRule(PROJECT_ID, command({ publicUnitPrice: '17.50', assessedRent: '1500.00' }), 'test-key-179-0004', ACTOR, 'req-test-179-0004');
    const updated = await service.updatePricingRule(PROJECT_ID, command({ publicUnitPrice: null, expectedVersion: 0 }), 'test-key-179-0005', ACTOR, 'req-test-179-0005');
    expect(updated.publicUnitPrice).toBeNull();
    expect(updated.assessedRent).toBe('1500.00');
    expect(updated.version).toBe(1);
    const stale = await captureDomainError(
      service.updatePricingRule(PROJECT_ID, command({ unitPriceMin: '16.50', expectedVersion: 0 }), 'test-key-179-0006', ACTOR, 'req-test-179-0006'),
    );
    expect(stale.errorCode).toBe('VERSION_CONFLICT');
    expect(stale.getStatus()).toBe(409);
    const duplicateCreate = await captureDomainError(
      service.updatePricingRule(PROJECT_ID, command({ unitPriceMin: '16.50' }), 'test-key-179-0007', ACTOR, 'req-test-179-0007'),
    );
    expect(duplicateCreate.errorCode).toBe('VERSION_CONFLICT');
    expect(await prisma.pricingRule.count({ where: { projectId: PROJECT_ID } })).toBe(1);
    const clearAudit = await prisma.auditLog.findFirst({ where: { actionCode: 'pricing:unit_price_update', idempotencyKey: 'test-key-179-0005' } });
    expect(toMoneyStr(clearAudit?.amountBefore ?? '0')).toBe('17.50');
    expect(toMoneyStr(clearAudit?.amountAfter ?? '0')).toBe('0.00');
  });

  it('上层改区间倒挂整体回滚，跨项目目标 403、缺失目标 404，房间级审计记录 roomId', async () => {
    await service.updatePricingRule(PROJECT_ID, command({ scopeType: 'BUILDING', scopeId: BUILDING_ID, unitPriceMax: '18.00' }), 'test-key-179-0008', ACTOR, 'req-test-179-0008');
    const inversion = await captureDomainError(
      service.updatePricingRule(PROJECT_ID, command({ unitPriceMin: '19.00' }), 'test-key-179-0009', ACTOR, 'req-test-179-0009'),
    );
    expect(inversion.errorCode).toBe('PRICING_RULE_RANGE_INVALID');
    expect(inversion.getStatus()).toBe(400);
    expect(await prisma.pricingRule.count({ where: { projectId: PROJECT_ID, scopeType: 'PROJECT' } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { idempotencyKey: 'test-key-179-0009' } })).toBe(0);
    const forbidden = await captureDomainError(
      service.updatePricingRule(PROJECT_ID, command({ scopeType: 'BUILDING', scopeId: OTHER_BUILDING_ID }), 'test-key-179-0010', ACTOR, 'req-test-179-0010'),
    );
    expect(forbidden.errorCode).toBe('AUTH_FORBIDDEN');
    const missing = await captureDomainError(
      service.updatePricingRule(PROJECT_ID, command({ scopeType: 'ROOM', scopeId: randomUUID() }), 'test-key-179-0011', ACTOR, 'req-test-179-0011'),
    );
    expect(missing.errorCode).toBe('ROOM_NOT_FOUND');
    const roomRule = await service.updatePricingRule(PROJECT_ID, command({ scopeType: 'ROOM', scopeId: ROOM_ID, unitPriceMin: '16.00' }), 'test-key-179-0012', ACTOR, 'req-test-179-0012');
    expect(roomRule.scopeType).toBe('ROOM');
    const roomAudit = await prisma.auditLog.findFirst({ where: { idempotencyKey: 'test-key-179-0012' } });
    expect(roomAudit?.roomId).toBe(ROOM_ID);
  });
});
