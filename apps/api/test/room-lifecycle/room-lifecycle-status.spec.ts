import type { Prisma } from '@prisma/client';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { maskName } from '@sgx/domain-rules/masking';
import { describe, expect, it } from 'vitest';
import type { AuditEventInput, AuditLogReceipt, AuditLogWriter } from '../../src/audit/audit-log.writer';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { InMemoryIdempotencyStore } from '../../src/common/concurrency';
import { DomainHttpException } from '../../src/common/http-envelope';
import type { PrismaService } from '../../src/common/prisma.service';
import type { CheckoutSettlementReadPort } from '../../src/room-lifecycle/room-lifecycle.ports';
import type { StatusTransitionInput } from '../../src/room-lifecycle/room-lifecycle.schemas';
import { RoomLifecycleStatusService } from '../../src/room-lifecycle/room-lifecycle.status.service';

const PROJECT_ID = '22222222-2222-4222-8222-222222222193';
const OTHER_PROJECT_ID = '22222222-2222-4222-8222-222222222194';
const ROOM_ID = '44444444-4444-4444-8444-444444444193';
const CHECKOUT_ID = '99999999-9999-4999-8999-999999999193';
const IDEMPOTENCY_KEY = 'test-勿用-idempotency-0001';

const ACTOR: InternalActorContext = {
  actorType: 'INTERNAL_STAFF',
  staffId: '11111111-1111-4111-8111-111111111193',
  sessionId: 'session-1',
  roles: ['LEASING'],
  projectScope: { mode: 'ALL_PROJECTS', projectIds: [] },
  permissions: [],
};

interface RoomRow { id: string; projectId: string; status: string; version: number; readiness: boolean; roomPricing: { unitPrice: string | null } | null; }
interface HistoryRow { fromStatus: string; toStatus: string; eventType: string; actorType: string; actorId: string; actorNameMasked: string; reason: string; occurredAt: Date; }

const roomRow = (overrides: Partial<RoomRow> = {}): RoomRow => ({ id: ROOM_ID, projectId: PROJECT_ID, status: 'AVAILABLE', version: 3, readiness: true, roomPricing: { unitPrice: '16.00' }, ...overrides });

function createHarness(options: { room?: RoomRow | null; histories?: HistoryRow[] } = {}) {
  const state = { room: options.room === undefined ? roomRow() : options.room, histories: options.histories ?? [] };
  const calls = { locks: 0, updateMany: 0, historyCreate: 0 };
  const createdHistories: Array<Record<string, unknown>> = [];
  const tx = {
    $executeRawUnsafe: async (): Promise<number> => { calls.locks += 1; return 1; },
    room: {
      findUnique: async () => state.room,
      updateMany: async () => { calls.updateMany += 1; return { count: 1 }; },
    },
    roomStatusHistory: {
      create: async (args: { data: Record<string, unknown> }) => { calls.historyCreate += 1; createdHistories.push(args.data); return { id: 'history-1' }; },
    },
  };
  const prisma = {
    $transaction: async <T>(fn: (client: typeof tx) => Promise<T>): Promise<T> => fn(tx),
    room: { findUnique: async () => state.room },
    roomStatusHistory: { findMany: async () => state.histories },
  };
  return { state, calls, createdHistories, prisma };
}

class StubSettlement implements CheckoutSettlementReadPort {
  constructor(private readonly settled: boolean) {}
  async isApprovedAndSettled(): Promise<boolean> { return this.settled; }
}

function createService(harness: ReturnType<typeof createHarness>, auditEvents: AuditEventInput[], settled = false) {
  const clock = createFixedClock('2026-12-08');
  const auditWriter = {
    record: async (_tx: Prisma.TransactionClient, event: AuditEventInput): Promise<AuditLogReceipt> => {
      auditEvents.push(event);
      return { id: 'audit-1', seqNo: '1', occurredAt: clock.now().toISOString(), occurredAtShanghai: '2026-12-08 00:00:00', deltaAmount: null };
    },
  };
  const service = new RoomLifecycleStatusService(
    harness.prisma as unknown as PrismaService,
    auditWriter as unknown as AuditLogWriter,
    clock,
    new InMemoryIdempotencyStore(),
    new StubSettlement(settled),
  );
  return { service, clock, auditEvents };
}

const transitionInput = (overrides: Partial<StatusTransitionInput> = {}): StatusTransitionInput => ({ eventType: 'CHECK_IN', reason: '测试-勿用-入住交接', expectedVersion: 3, ...overrides });

async function expectDomainError(action: () => Promise<unknown>, status: number, errorCode: string): Promise<void> {
  try {
    await action();
    expect.unreachable(`预期返回 ${errorCode}，实际成功`);
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    const domainError = error as DomainHttpException;
    expect(domainError.getStatus()).toBe(status);
    expect(domainError.errorCode).toBe(errorCode);
    return;
  }
}

const asActor = (overrides: Partial<InternalActorContext>): InternalActorContext => ({ ...ACTOR, ...overrides });

describe('RQ-004 房态流转与历史服务', () => {
  it('未认证主体或财务角色不可执行房态流转', async () => {
    const harness = createHarness();
    const events: AuditEventInput[] = [];
    const { service } = createService(harness, events);
    await expectDomainError(() => service.transitionStatus(ROOM_ID, transitionInput(), IDEMPOTENCY_KEY, undefined, 'req-1'), 401, 'AUTH_UNAUTHORIZED');
    await expectDomainError(() => service.transitionStatus(ROOM_ID, transitionInput(), IDEMPOTENCY_KEY, asActor({ roles: ['FINANCE'] }), 'req-1'), 403, 'AUTH_FORBIDDEN');
    expect(harness.calls.locks).toBe(0);
  });

  it('跨项目房间统一返回 403 且不暴露存在性', async () => {
    const harness = createHarness({ room: roomRow({ projectId: OTHER_PROJECT_ID }) });
    const { service } = createService(harness, []);
    const actor = asActor({ projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [PROJECT_ID] } });
    await expectDomainError(() => service.transitionStatus(ROOM_ID, transitionInput(), IDEMPOTENCY_KEY, actor, 'req-1'), 403, 'AUTH_FORBIDDEN');
    await expectDomainError(() => service.listStatusHistory(ROOM_ID, actor), 403, 'AUTH_FORBIDDEN');
  });

  it('非法跳态与未配完/未定价转可租均返回 409', async () => {
    const blocked = createHarness({ room: roomRow({ status: 'UNCLEARED', version: 1 }) });
    await expectDomainError(() => createService(blocked, []).service.transitionStatus(ROOM_ID, transitionInput({ expectedVersion: 1 }), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'ROOM_STATUS_TRANSITION_INVALID');
    const unprepared = createHarness({ room: roomRow({ status: 'UNCLEARED', version: 1, readiness: false }) });
    await expectDomainError(() => createService(unprepared, []).service.transitionStatus(ROOM_ID, transitionInput({ eventType: 'PREPARE_READY', expectedVersion: 1 }), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'ROOM_STATUS_TRANSITION_INVALID');
  });

  it('expectedVersion 与房间当前版本不一致返回 VERSION_CONFLICT', async () => {
    const harness = createHarness({ room: roomRow({ version: 3 }) });
    await expectDomainError(() => createService(harness, []).service.transitionStatus(ROOM_ID, transitionInput({ expectedVersion: 2 }), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'VERSION_CONFLICT');
  });

  it('合法流转同事务写房态、历史与审计，同一幂等键重放不重复写入', async () => {
    const harness = createHarness();
    const events: AuditEventInput[] = [];
    const { service, clock } = createService(harness, events);
    const first = await service.transitionStatus(ROOM_ID, transitionInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1');
    expect(first).toEqual({ roomId: ROOM_ID, from: 'AVAILABLE', to: 'OCCUPIED', status: 'OCCUPIED', eventType: 'CHECK_IN', version: 4, occurredAt: clock.now().toISOString() });
    expect(harness.calls).toEqual({ locks: 1, updateMany: 1, historyCreate: 1 });
    expect(harness.createdHistories[0]).toMatchObject({
      projectId: PROJECT_ID, roomId: ROOM_ID, fromStatus: 'AVAILABLE', toStatus: 'OCCUPIED', eventType: 'CHECK_IN',
      actorType: 'INTERNAL_STAFF', actorId: ACTOR.staffId, actorNameMasked: maskName(ACTOR.staffId), reason: '测试-勿用-入住交接', idempotencyKey: IDEMPOTENCY_KEY, occurredAt: clock.now(),
    });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actionCode: 'room:status_change', resourceType: 'ROOM', resourceId: ROOM_ID, projectId: PROJECT_ID, money: null, idempotencyKey: IDEMPOTENCY_KEY, beforeSnapshot: { status: 'AVAILABLE', version: 3 }, afterSnapshot: { status: 'OCCUPIED', version: 4, historyId: 'history-1' } });
    const replayed = await service.transitionStatus(ROOM_ID, transitionInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1');
    expect(replayed).toEqual(first);
    // 幂等重放仍会取咨询锁与查幂等记录，但不得重复更新房态或写历史。
    expect(harness.calls).toEqual({ locks: 2, updateMany: 1, historyCreate: 1 });
    expect(events).toHaveLength(1);
  });

  it('COMPLETE_CHECKOUT 必须确认退租单已审批并结算', async () => {
    const checkingOut = () => createHarness({ room: roomRow({ status: 'CHECKING_OUT', version: 7 }) });
    const complete = (overrides: Partial<StatusTransitionInput> = {}) => transitionInput({ eventType: 'COMPLETE_CHECKOUT', expectedVersion: 7, ...overrides });
    await expectDomainError(() => createService(checkingOut(), []).service.transitionStatus(ROOM_ID, complete(), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'ROOM_STATUS_TRANSITION_INVALID');
    await expectDomainError(() => createService(checkingOut(), [], false).service.transitionStatus(ROOM_ID, complete({ checkoutId: CHECKOUT_ID }), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'ROOM_STATUS_TRANSITION_INVALID');
    const settled = await createService(checkingOut(), [], true).service.transitionStatus(ROOM_ID, complete({ checkoutId: CHECKOUT_ID }), IDEMPOTENCY_KEY, ACTOR, 'req-1');
    expect(settled).toMatchObject({ from: 'CHECKING_OUT', to: 'AVAILABLE', status: 'AVAILABLE', version: 8 });
  });

  it('历史按 occurredAt 升序映射，空历史返回空数组', async () => {
    const histories: HistoryRow[] = [
      { fromStatus: 'AVAILABLE', toStatus: 'OCCUPIED', eventType: 'CHECK_IN', actorType: 'INTERNAL_STAFF', actorId: ACTOR.staffId, actorNameMasked: maskName(ACTOR.staffId), reason: '测试-勿用-入住交接', occurredAt: new Date('2026-12-08T01:00:00.000Z') },
      { fromStatus: 'OCCUPIED', toStatus: 'CHECKING_OUT', eventType: 'START_CHECKOUT', actorType: 'INTERNAL_STAFF', actorId: ACTOR.staffId, actorNameMasked: maskName(ACTOR.staffId), reason: '测试-勿用-发起退租', occurredAt: new Date('2026-12-08T02:00:00.000Z') },
    ];
    const { service } = createService(createHarness({ histories }), []);
    await expect(service.listStatusHistory(ROOM_ID, ACTOR)).resolves.toEqual([
      { from: 'AVAILABLE', to: 'OCCUPIED', eventType: 'CHECK_IN', actor: { actorType: 'INTERNAL_STAFF', actorId: ACTOR.staffId, nameMasked: maskName(ACTOR.staffId) }, reason: '测试-勿用-入住交接', at: '2026-12-08T01:00:00.000Z' },
      { from: 'OCCUPIED', to: 'CHECKING_OUT', eventType: 'START_CHECKOUT', actor: { actorType: 'INTERNAL_STAFF', actorId: ACTOR.staffId, nameMasked: maskName(ACTOR.staffId) }, reason: '测试-勿用-发起退租', at: '2026-12-08T02:00:00.000Z' },
    ]);
    const empty = createService(createHarness({ histories: [] }), []);
    await expect(empty.service.listStatusHistory(ROOM_ID, ACTOR)).resolves.toEqual([]);
  });
});
