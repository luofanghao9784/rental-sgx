import type { Prisma } from '@prisma/client';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { describe, expect, it } from 'vitest';
import type { AuditEventInput, AuditLogReceipt, AuditLogWriter } from '../../src/audit/audit-log.writer';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { InMemoryIdempotencyStore } from '../../src/common/concurrency';
import { DomainHttpException } from '../../src/common/http-envelope';
import type { PrismaService } from '../../src/common/prisma.service';
import type { CheckoutTriggerPort, EarlyTerminationTriggerEvent } from '../../src/room-lifecycle/room-lifecycle.contract.ports';
import type { EarlyTerminationInput } from '../../src/room-lifecycle/room-lifecycle.contract.schemas';
import { RoomLifecycleEarlyTerminationService } from '../../src/room-lifecycle/room-lifecycle.early-termination.service';

const PROJECT_ID = '22222222-2222-4222-8222-222222222194';
const OTHER_PROJECT_ID = '22222222-2222-4222-8222-222222222195';
const CONTRACT_ID = '77777777-7777-4777-8777-777777777194';
const ROOM_ID = '44444444-4444-4444-8444-444444444194';
const TRIGGER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa194';
const IDEMPOTENCY_KEY = 'test-勿用-idempotency-194-termination';

const ACTOR: InternalActorContext = {
  actorType: 'INTERNAL_STAFF', staffId: '11111111-1111-4111-8111-111111111194', sessionId: 'session-194',
  roles: ['LEASING'], projectScope: { mode: 'ALL_PROJECTS', projectIds: [] }, permissions: [],
};

const contractRow = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: CONTRACT_ID, contractNo: 'HT-测试-勿用-0001', projectId: PROJECT_ID, roomId: ROOM_ID,
  tenantRefId: '66666666-6666-4666-8666-666666666194', entrustPartyId: '88888888-8888-4888-8888-888888888194',
  leaseMode: 'INDIVIDUAL', enterpriseName: null, lessorNameSnapshot: '测试-勿用-出租方',
  signDate: new Date('2025-12-10T00:00:00.000Z'), startDate: new Date('2025-12-10T00:00:00.000Z'),
  endDate: new Date('2026-12-09T00:00:00.000Z'), monthlyRent: '1200.00', unitPrice: '20.00',
  leaseTermMonths: 12, paymentMethod: 'QUARTERLY', payAheadDays: 15, depositAmount: '1000.00',
  overdueDailyRate: '0.0200', terminationOverdueDays: 10, depositRefundDays: 7, roundPartialMonthUp: true,
  parameterConfigVersion: 1, status: 'ACTIVE', version: 3, housingFilingStatus: 'PENDING_ENTRY',
  policeFilingStatus: null, ...overrides,
});

const roomRow = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: ROOM_ID, projectId: PROJECT_ID, status: 'OCCUPIED', version: 5, readiness: true,
  roomNumber: '测试-勿用-150105', roomPricing: { unitPrice: '20.00' }, ...overrides,
});

const triggerRecord = (data: Record<string, unknown>): Record<string, unknown> => ({
  id: TRIGGER_ID, version: 0, createdAt: new Date('2026-12-08T00:00:00.000Z'), ...data,
});

interface HarnessOptions {
  contract?: Record<string, unknown> | null;
  room?: Record<string, unknown> | null;
  roomCasCount?: number;
}

function createHarness(options: HarnessOptions = {}) {
  const state = {
    contract: options.contract === undefined ? contractRow() : options.contract,
    room: options.room === undefined ? roomRow() : options.room,
  };
  const calls = { locks: 0, triggerCreate: 0, history: 0, notifications: 0 };
  const created: Array<{ kind: string; data: Record<string, unknown> }> = [];
  const updated: Array<Record<string, unknown>> = [];
  const auditEvents: AuditEventInput[] = [];
  const notifications: EarlyTerminationTriggerEvent[] = [];
  const tx = {
    $executeRawUnsafe: async (): Promise<number> => { calls.locks += 1; return 1; },
    contract: { findUnique: async () => state.contract },
    room: {
      findUnique: async () => state.room,
      updateMany: async (args: { data: Record<string, unknown> }) => { updated.push(args.data); return { count: options.roomCasCount ?? 1 }; },
    },
    checkoutTriggerRecord: {
      create: async (args: { data: Record<string, unknown> }) => { calls.triggerCreate += 1; created.push({ kind: 'trigger', data: args.data }); return triggerRecord(args.data); },
    },
    roomStatusHistory: { create: async (args: { data: Record<string, unknown> }) => { calls.history += 1; created.push({ kind: 'history', data: args.data }); return { id: 'history-1' }; } },
  };
  const prisma = {
    $transaction: async <T>(fn: (client: typeof tx) => Promise<T>): Promise<T> => fn(tx),
    contract: { findUnique: async () => (state.contract ? { projectId: state.contract.projectId, roomId: state.contract.roomId } : null) },
  };
  const clock = createFixedClock('2026-12-08');
  const auditWriter = {
    record: async (_tx: Prisma.TransactionClient, event: AuditEventInput): Promise<AuditLogReceipt> => {
      auditEvents.push(event);
      return { id: 'audit-' + String(auditEvents.length), seqNo: String(auditEvents.length), occurredAt: clock.now().toISOString(), occurredAtShanghai: '2026-12-08 00:00:00', deltaAmount: null };
    },
  };
  const checkoutTrigger: CheckoutTriggerPort = {
    notifyEarlyTermination: async (event: EarlyTerminationTriggerEvent): Promise<void> => { calls.notifications += 1; notifications.push(event); },
  };
  const service = new RoomLifecycleEarlyTerminationService(
    prisma as unknown as PrismaService, auditWriter as unknown as AuditLogWriter, clock, new InMemoryIdempotencyStore(), checkoutTrigger,
  );
  return { calls, created, updated, auditEvents, notifications, service };
}

const terminationInput = (overrides: Partial<EarlyTerminationInput> = {}): EarlyTerminationInput => ({
  expectedDate: '2026-12-20', reason: '测试-勿用-工作调动提前退租', expectedContractVersion: 3, expectedRoomVersion: 5, ...overrides,
});

const asActor = (overrides: Partial<InternalActorContext>): InternalActorContext => ({ ...ACTOR, ...overrides });

async function expectDomainError(action: () => Promise<unknown>, status: number, errorCode: string): Promise<void> {
  try {
    await action();
    expect.unreachable('预期返回 ' + errorCode + '，实际成功');
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    expect((error as DomainHttpException).getStatus()).toBe(status);
    expect((error as DomainHttpException).errorCode).toBe(errorCode);
    return;
  }
}

describe('RQ-004 提前退租触发服务（#194）', () => {
  it('未认证 401、财务 403 且零写入', async () => {
    const harness = createHarness();
    await expectDomainError(() => harness.service.earlyTermination(CONTRACT_ID, terminationInput(), IDEMPOTENCY_KEY, undefined, 'req-1'), 401, 'AUTH_UNAUTHORIZED');
    await expectDomainError(() => harness.service.earlyTermination(CONTRACT_ID, terminationInput(), IDEMPOTENCY_KEY, asActor({ roles: ['FINANCE'] }), 'req-1'), 403, 'AUTH_FORBIDDEN');
    expect(harness.calls).toEqual({ locks: 0, triggerCreate: 0, history: 0, notifications: 0 });
    expect(harness.auditEvents).toHaveLength(0);
  });
  it('跨项目合同统一 403 且不加锁', async () => {
    const harness = createHarness();
    await expectDomainError(
      () => harness.service.earlyTermination(CONTRACT_ID, terminationInput(), IDEMPOTENCY_KEY, asActor({ projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [OTHER_PROJECT_ID] } }), 'req-1'),
      403, 'AUTH_FORBIDDEN',
    );
    expect(harness.calls.locks).toBe(0);
  });
  it('非 ACTIVE 合同 409 CONTRACT_TERMINATED', async () => {
    const harness = createHarness({ contract: contractRow({ status: 'TERMINATED' }) });
    await expectDomainError(() => harness.service.earlyTermination(CONTRACT_ID, terminationInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'CONTRACT_TERMINATED');
  });
  it('LIFE-04：到期日当天 409 CONTRACT_EXPIRED', async () => {
    const harness = createHarness({ contract: contractRow({ endDate: new Date('2026-12-08T00:00:00.000Z') }) });
    await expectDomainError(() => harness.service.earlyTermination(CONTRACT_ID, terminationInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'CONTRACT_EXPIRED');
  });
  it('AC-5：房屋问题且距到期 1 天，标 Q-08 待确认、房间转退租中并触发下游端口', async () => {
    const harness = createHarness();
    const payload = await harness.service.earlyTermination(CONTRACT_ID, terminationInput({ houseIssueReason: '测试-勿用-房屋漏水' }), IDEMPOTENCY_KEY, ACTOR, 'req-1');
    expect(payload.trigger).toMatchObject({
      triggerRecordId: TRIGGER_ID, contractId: CONTRACT_ID, roomId: ROOM_ID, applyDate: '2026-12-08', expectedDate: '2026-12-20',
      noticeDays: 1, earlyTermination: true, settlementBranch: 'EARLY_HOUSE_ISSUE', houseIssueReason: '测试-勿用-房屋漏水',
      amountPendingConfirm: true, pendingConfirmLabel: '金额待确认（Q-08）', version: 0, createdAt: '2026-12-08T00:00:00.000Z',
    });
    expect(payload.warningMessage).toBe('距合同到期 1 天，不足提前 30 天');
    expect(payload.roomStatus).toBe('CHECKING_OUT');
    expect(payload.roomVersion).toBe(6);
    expect(harness.created[0]).toMatchObject({ kind: 'trigger', data: { noticeDays: 1, settlementBranch: 'EARLY_HOUSE_ISSUE', amountPendingConfirm: true, triggeredByActorId: ACTOR.staffId, version: 0 } });
    expect(harness.updated).toEqual([{ status: 'CHECKING_OUT', version: { increment: 1 } }]);
    expect(harness.created[1]).toMatchObject({ kind: 'history', data: { eventType: 'EARLY_TERMINATE', fromStatus: 'OCCUPIED', toStatus: 'CHECKING_OUT', checkoutId: TRIGGER_ID } });
    expect(harness.auditEvents.map((event) => event.actionCode)).toEqual(['checkout:early_terminate_trigger', 'room:status_change']);
    expect(harness.auditEvents.every((event) => event.money === null)).toBe(true);
    expect(harness.notifications).toEqual([{ projectId: PROJECT_ID, contractId: CONTRACT_ID, roomId: ROOM_ID, triggerRecordId: TRIGGER_ID }]);
    expect(harness.calls).toEqual({ locks: 1, triggerCreate: 1, history: 1, notifications: 1 });
  });
  it('LIFE-04：距到期 29 天按租客原因标记 EARLY_TENANT_REASON 且不标待确认', async () => {
    const harness = createHarness({ contract: contractRow({ endDate: new Date('2027-01-06T00:00:00.000Z') }) });
    const payload = await harness.service.earlyTermination(CONTRACT_ID, terminationInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1');
    expect(payload.trigger).toMatchObject({ noticeDays: 29, earlyTermination: true, settlementBranch: 'EARLY_TENANT_REASON', amountPendingConfirm: false, pendingConfirmLabel: null, houseIssueReason: null });
  });
  it('LIFE-04：距到期 30 天按正常到期分支 CONTRACT_EXPIRY 且不标记提前', async () => {
    const harness = createHarness({ contract: contractRow({ endDate: new Date('2027-01-07T00:00:00.000Z') }) });
    const payload = await harness.service.earlyTermination(CONTRACT_ID, terminationInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1');
    expect(payload.trigger).toMatchObject({ noticeDays: 30, earlyTermination: false, settlementBranch: 'CONTRACT_EXPIRY' });
    expect(payload.warningMessage).toBeNull();
  });
  it('同幂等键重放返回旧结果且不重复写', async () => {
    const harness = createHarness();
    const first = await harness.service.earlyTermination(CONTRACT_ID, terminationInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1');
    const second = await harness.service.earlyTermination(CONTRACT_ID, terminationInput(), IDEMPOTENCY_KEY, ACTOR, 'req-2');
    expect(second).toEqual(first);
    expect(harness.calls).toEqual({ locks: 2, triggerCreate: 1, history: 1, notifications: 1 });
    expect(harness.auditEvents).toHaveLength(2);
  });
  it('房间 CAS 失败 409 VERSION_CONFLICT', async () => {
    const harness = createHarness({ roomCasCount: 0 });
    await expectDomainError(() => harness.service.earlyTermination(CONTRACT_ID, terminationInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'VERSION_CONFLICT');
  });
});
