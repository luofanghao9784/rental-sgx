import type { Prisma } from '@prisma/client';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { maskName } from '@sgx/domain-rules/masking';
import { describe, expect, it } from 'vitest';
import type { AuditEventInput, AuditLogReceipt, AuditLogWriter } from '../../src/audit/audit-log.writer';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { InMemoryIdempotencyStore } from '../../src/common/concurrency';
import { DomainHttpException } from '../../src/common/http-envelope';
import type { PrismaService } from '../../src/common/prisma.service';
import { RoomLifecycleEarnestService } from '../../src/room-lifecycle/room-lifecycle.earnest.service';
import type { EarnestDepositInput, SettleEarnestDepositInput } from '../../src/room-lifecycle/room-lifecycle.schemas';

const PROJECT_ID = '22222222-2222-4222-8222-222222222193';
const OTHER_PROJECT_ID = '22222222-2222-4222-8222-222222222194';
const ROOM_ID = '44444444-4444-4444-8444-444444444193';
const TENANT_ID = '66666666-6666-4666-8666-666666666193';
const OTHER_TENANT_ID = '66666666-6666-4666-8666-666666666194';
const DEPOSIT_ID = '77777777-7777-4777-8777-777777777193';
const CONTRACT_ID = '88888888-8888-4888-8888-888888888193';
const IDEMPOTENCY_KEY = 'test-勿用-earnest-key-0001';

const ACTOR: InternalActorContext = {
  actorType: 'INTERNAL_STAFF',
  staffId: '11111111-1111-4111-8111-111111111193',
  sessionId: 'session-1',
  roles: ['LEASING'],
  projectScope: { mode: 'ALL_PROJECTS', projectIds: [] },
  permissions: [],
};

interface DepositRow { id: string; projectId: string; roomId: string; tenantRefId: string; amount: string; status: string; offsetMode: string | null; offsetContractId: string | null; forfeitReason: string | null; receivedAt: Date; settledAt: Date | null; version: number; }

const roomRow = { id: ROOM_ID, projectId: PROJECT_ID, roomNumber: '15-01-05' };
const tenantRow = { id: TENANT_ID, projectId: PROJECT_ID, archiveLabel: '测试-勿用-租客-193' };
const depositRow = (overrides: Partial<DepositRow> = {}): DepositRow => ({
  id: DEPOSIT_ID, projectId: PROJECT_ID, roomId: ROOM_ID, tenantRefId: TENANT_ID, amount: '500', status: 'HELD',
  offsetMode: null, offsetContractId: null, forfeitReason: null, receivedAt: new Date('2026-12-08T00:00:00.000Z'), settledAt: null, version: 0, ...overrides,
});

function createHarness(options: { room?: typeof roomRow | null; tenant?: typeof tenantRow | null; heldCount?: number; deposit?: DepositRow | null } = {}) {
  const state = {
    room: options.room === undefined ? roomRow : options.room,
    tenant: options.tenant === undefined ? tenantRow : options.tenant,
    deposit: options.deposit === undefined ? null : options.deposit,
  };
  const calls = { locks: 0, create: 0, updateMany: 0 };
  const createdDeposits: Array<Record<string, unknown>> = [];
  const tx = {
    $executeRawUnsafe: async (): Promise<number> => { calls.locks += 1; return 1; },
    room: { findUnique: async () => state.room },
    tenant: { findUnique: async () => state.tenant },
    roomEarnestDeposit: {
      count: async (): Promise<number> => options.heldCount ?? 0,
      create: async (args: { data: Record<string, unknown> }) => { calls.create += 1; createdDeposits.push(args.data); return { id: DEPOSIT_ID, ...args.data }; },
      findUnique: async () => state.deposit,
      updateMany: async () => { calls.updateMany += 1; return { count: 1 }; },
    },
  };
  const prisma = {
    $transaction: async <T>(fn: (client: typeof tx) => Promise<T>): Promise<T> => fn(tx),
    roomEarnestDeposit: { findUnique: async () => (state.deposit ? { roomId: state.deposit.roomId } : null) },
  };
  return { calls, createdDeposits, prisma };
}

function createService(harness: ReturnType<typeof createHarness>, auditEvents: AuditEventInput[]) {
  const clock = createFixedClock('2026-12-08');
  const auditWriter = {
    record: async (_tx: Prisma.TransactionClient, event: AuditEventInput): Promise<AuditLogReceipt> => {
      auditEvents.push(event);
      return { id: 'audit-1', seqNo: '1', occurredAt: clock.now().toISOString(), occurredAtShanghai: '2026-12-08 00:00:00', deltaAmount: null };
    },
  };
  const service = new RoomLifecycleEarnestService(harness.prisma as unknown as PrismaService, auditWriter as unknown as AuditLogWriter, clock, new InMemoryIdempotencyStore());
  return { service, clock };
}

const depositInput = (overrides: Partial<EarnestDepositInput> = {}): EarnestDepositInput => ({ tenantId: TENANT_ID, ...overrides });
const settleInput = (overrides: Partial<SettleEarnestDepositInput> = {}): SettleEarnestDepositInput => ({ action: 'REFUND', reason: '测试-勿用-退还定金', expectedVersion: 0, ...overrides });
const asActor = (overrides: Partial<InternalActorContext>): InternalActorContext => ({ ...ACTOR, ...overrides });

async function expectDomainError(action: () => Promise<unknown>, status: number, errorCode: string): Promise<void> {
  try {
    await action();
    expect.unreachable('预期返回 ' + errorCode + '，实际成功');
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    const domainError = error as DomainHttpException;
    expect(domainError.getStatus()).toBe(status);
    expect(domainError.errorCode).toBe(errorCode);
    return;
  }
}

describe('RQ-004 留房定金服务', () => {
  it('未认证主体或财务角色不可收取与处理定金', async () => {
    const harness = createHarness({ deposit: depositRow() });
    const events: AuditEventInput[] = [];
    const { service } = createService(harness, events);
    await expectDomainError(() => service.receiveDeposit(ROOM_ID, depositInput(), IDEMPOTENCY_KEY, undefined, 'req-1'), 401, 'AUTH_UNAUTHORIZED');
    await expectDomainError(() => service.receiveDeposit(ROOM_ID, depositInput(), IDEMPOTENCY_KEY, asActor({ roles: ['FINANCE'] }), 'req-1'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(() => service.settleDeposit(DEPOSIT_ID, settleInput(), IDEMPOTENCY_KEY, asActor({ roles: ['FINANCE'] }), 'req-1'), 403, 'AUTH_FORBIDDEN');
    expect(harness.calls).toEqual({ locks: 0, create: 0, updateMany: 0 });
    expect(events).toHaveLength(0);
  });

  it('跨项目房间或租客统一返回 403 且不写入', async () => {
    const otherRoom = createHarness({ room: { ...roomRow, projectId: OTHER_PROJECT_ID } });
    await expectDomainError(() => createService(otherRoom, []).service.receiveDeposit(ROOM_ID, depositInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 403, 'AUTH_FORBIDDEN');
    expect(otherRoom.calls.create).toBe(0);
    const otherTenant = createHarness({ tenant: { ...tenantRow, id: OTHER_TENANT_ID, projectId: OTHER_PROJECT_ID } });
    const scoped = asActor({ projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [PROJECT_ID] } });
    await expectDomainError(() => createService(otherTenant, []).service.receiveDeposit(ROOM_ID, depositInput(), IDEMPOTENCY_KEY, scoped, 'req-1'), 403, 'AUTH_FORBIDDEN');
    expect(otherTenant.calls.create).toBe(0);
  });

  it('默认收取 500.00 定金并写同事务审计，同一幂等键重放不重复写入', async () => {
    const harness = createHarness();
    const events: AuditEventInput[] = [];
    const { service, clock } = createService(harness, events);
    const payload = await service.receiveDeposit(ROOM_ID, depositInput({ remark: '测试-勿用-收定' }), IDEMPOTENCY_KEY, ACTOR, 'req-1');
    expect(payload).toEqual({
      depositId: DEPOSIT_ID, roomId: ROOM_ID, tenantId: TENANT_ID, amount: '500.00', status: 'HELD',
      offsetMode: null, refundAmount: null, version: 0, receivedAt: clock.now().toISOString(), settledAt: null,
    });
    expect(harness.createdDeposits[0]).toMatchObject({ projectId: PROJECT_ID, roomId: ROOM_ID, tenantRefId: TENANT_ID, amount: '500.00', status: 'HELD', receivedAt: clock.now() });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actionCode: 'earnest:manage', resourceType: 'ROOM', resourceId: ROOM_ID, projectId: PROJECT_ID, roomId: ROOM_ID,
      money: { amountBefore: '0.00', amountAfter: '500.00' }, idempotencyKey: IDEMPOTENCY_KEY, reason: '测试-勿用-收定',
      actor: { actorType: 'INTERNAL_STAFF', actorId: ACTOR.staffId, actorName: maskName(ACTOR.staffId) },
    });
    const replayed = await service.receiveDeposit(ROOM_ID, depositInput({ remark: '测试-勿用-收定' }), IDEMPOTENCY_KEY, ACTOR, 'req-1');
    expect(replayed).toEqual(payload);
    // 幂等重放仍取咨询锁与查幂等记录，但不得重复写定金行或审计。
    expect(harness.calls).toEqual({ locks: 2, create: 1, updateMany: 0 });
    expect(events).toHaveLength(1);
  });

  it('同一房间已有 HELD 定金时重复收取返回 409；自定义金额仍按两位小数落库', async () => {
    const duplicate = createHarness({ heldCount: 1 });
    await expectDomainError(() => createService(duplicate, []).service.receiveDeposit(ROOM_ID, depositInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'DEPOSIT_ALREADY_PAID');
    expect(duplicate.calls.create).toBe(0);
    const custom = createHarness();
    const payload = await createService(custom, []).service.receiveDeposit(ROOM_ID, depositInput({ amount: '800.00' }), IDEMPOTENCY_KEY, ACTOR, 'req-1');
    expect(payload.amount).toBe('800.00');
    expect(custom.createdDeposits[0]).toMatchObject({ amount: '800.00' });
  });

  it('退还与没收定金写 500.00 -> 0.00 审计并推进版本', async () => {
    for (const [action, expectedStatus] of [['REFUND', 'REFUNDED'], ['FORFEIT', 'FORFEITED']] as const) {
      const harness = createHarness({ deposit: depositRow({ status: 'HELD' }) });
      const events: AuditEventInput[] = [];
      const { service, clock } = createService(harness, events);
      const payload = await service.settleDeposit(DEPOSIT_ID, settleInput({ action, reason: '测试-勿用-' + action }), IDEMPOTENCY_KEY, ACTOR, 'req-1');
      expect(payload).toMatchObject({ status: expectedStatus, refundAmount: action === 'REFUND' ? '500.00' : '0.00', version: 1, settledAt: clock.now().toISOString() });
      expect(harness.calls).toEqual({ locks: 1, create: 0, updateMany: 1 });
      expect(events[0]).toMatchObject({ actionCode: 'earnest:manage', money: { amountBefore: '500.00', amountAfter: '0.00' }, afterSnapshot: { status: expectedStatus } });
    }
  });

  it('抵扣定金必须指定抵扣方式，抵扣后记录合同与方式', async () => {
    const missingMode = createHarness({ deposit: depositRow() });
    await expectDomainError(() => createService(missingMode, []).service.settleDeposit(DEPOSIT_ID, settleInput({ action: 'OFFSET' }), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 400, 'DEPOSIT_OFFSET_MODE_REQUIRED');
    expect(missingMode.calls.updateMany).toBe(0);
    const harness = createHarness({ deposit: depositRow() });
    const events: AuditEventInput[] = [];
    const payload = await createService(harness, events).service.settleDeposit(DEPOSIT_ID, settleInput({ action: 'OFFSET', offsetMode: 'RENT', contractId: CONTRACT_ID }), IDEMPOTENCY_KEY, ACTOR, 'req-1');
    expect(payload).toMatchObject({ status: 'OFFSET', offsetMode: 'RENT', refundAmount: '0.00', version: 1 });
    expect(events[0]).toMatchObject({ afterSnapshot: { status: 'OFFSET', offsetMode: 'RENT' }, money: { amountBefore: '500.00', amountAfter: '0.00' } });
  });

  it('重复抵扣或非持有状态处理定金返回 409，版本冲突返回 409', async () => {
    const offset = createHarness({ deposit: depositRow({ status: 'OFFSET', offsetMode: 'RENT', version: 1 }) });
    await expectDomainError(() => createService(offset, []).service.settleDeposit(DEPOSIT_ID, settleInput({ action: 'OFFSET', offsetMode: 'RENT', expectedVersion: 1 }), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'DEPOSIT_ALREADY_OFFSET');
    const refunded = createHarness({ deposit: depositRow({ status: 'REFUNDED', version: 1 }) });
    await expectDomainError(() => createService(refunded, []).service.settleDeposit(DEPOSIT_ID, settleInput({ action: 'REFUND', expectedVersion: 1 }), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'ROOM_STATUS_TRANSITION_INVALID');
    const stale = createHarness({ deposit: depositRow({ version: 2 }) });
    await expectDomainError(() => createService(stale, []).service.settleDeposit(DEPOSIT_ID, settleInput({ expectedVersion: 1 }), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'VERSION_CONFLICT');
    expect([offset.calls.updateMany, refunded.calls.updateMany, stale.calls.updateMany]).toEqual([0, 0, 0]);
  });

  it('不存在定金返回 403 且不取锁', async () => {
    const missing = createHarness({ deposit: null });
    await expectDomainError(() => createService(missing, []).service.settleDeposit(DEPOSIT_ID, settleInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 403, 'AUTH_FORBIDDEN');
    expect(missing.calls.locks).toBe(0);
  });
});
