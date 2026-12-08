import type { Prisma } from '@prisma/client';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { describe, expect, it } from 'vitest';
import type { AuditEventInput, AuditLogReceipt, AuditLogWriter } from '../../src/audit/audit-log.writer';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { InMemoryIdempotencyStore } from '../../src/common/concurrency';
import { DomainHttpException } from '../../src/common/http-envelope';
import type { PrismaService } from '../../src/common/prisma.service';
import type { RoomExchangeInput } from '../../src/room-lifecycle/room-lifecycle.contract.schemas';
import { RoomLifecycleExchangeService } from '../../src/room-lifecycle/room-lifecycle.exchange.service';

const PROJECT_ID = '22222222-2222-4222-8222-222222222194';
const OTHER_PROJECT_ID = '22222222-2222-4222-8222-222222222195';
const CONTRACT_ID = '77777777-7777-4777-8777-777777777194';
const ROOM_ID = '44444444-4444-4444-8444-444444444194';
const TARGET_ROOM_ID = '44444444-4444-4444-8444-444444444195';
const CHAIN_ID = '99999999-9999-4999-8999-999999999194';
const IDEMPOTENCY_KEY = 'test-勿用-idempotency-194-exchange';

const ACTOR: InternalActorContext = {
  actorType: 'INTERNAL_STAFF',
  staffId: '11111111-1111-4111-8111-111111111194',
  sessionId: 'session-194', roles: ['LEASING'],
  projectScope: { mode: 'ALL_PROJECTS', projectIds: [] },
  permissions: [],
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

const roomRow = (id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id, projectId: PROJECT_ID, status: 'AVAILABLE', version: 1, roomNumber: id === ROOM_ID ? '测试-勿用-150105' : '测试-勿用-150106', ...overrides,
});

const chainRecord = (data: Record<string, unknown>): Record<string, unknown> => ({
  id: CHAIN_ID, chainStatus: 'INITIATED', projectId: PROJECT_ID, sourceContractId: CONTRACT_ID, sourceRoomId: ROOM_ID,
  targetRoomId: TARGET_ROOM_ID, targetContractId: null, checkoutTriggerId: null, reasonCategory: 'HOUSE_ISSUE',
  houseIssueReason: '测试-勿用-房屋漏水', evidenceFileId: null, serviceFee: '0.00', version: 0, createdAt: new Date('2026-12-08T00:00:00.000Z'), ...data,
});

interface HarnessOptions {
  contract?: Record<string, unknown> | null;
  sourceRoom?: Record<string, unknown> | null;
  targetRoom?: Record<string, unknown> | null;
  activeChain?: { id: string } | null;
  sourceCasCount?: number;
  targetCasCount?: number;
}

function createHarness(options: HarnessOptions = {}) {
  const state = {
    contract: options.contract === undefined ? contractRow() : options.contract,
    sourceRoom: options.sourceRoom === undefined ? roomRow(ROOM_ID, { status: 'OCCUPIED', version: 5 }) : options.sourceRoom,
    targetRoom: options.targetRoom === undefined ? roomRow(TARGET_ROOM_ID) : options.targetRoom,
  };
  const calls = { locks: 0, chainCreate: 0, history: 0 };
  const created: Array<{ kind: string; data: Record<string, unknown> }> = [];
  const updated: Array<{ target: string; data: Record<string, unknown> }> = [];
  const auditEvents: AuditEventInput[] = [];
  const tx = {
    $executeRawUnsafe: async (): Promise<number> => { calls.locks += 1; return 1; },
    contract: { findUnique: async () => state.contract },
    room: {
      findUnique: async (args: { where: { id: string } }) => (args.where.id === TARGET_ROOM_ID ? state.targetRoom : state.sourceRoom),
      updateMany: async (args: { where: { id?: string }; data: Record<string, unknown> }) => {
        updated.push({ target: args.where.id === TARGET_ROOM_ID ? 'targetRoom' : 'sourceRoom', data: args.data });
        return { count: args.where.id === TARGET_ROOM_ID ? (options.targetCasCount ?? 1) : (options.sourceCasCount ?? 1) };
      },
    },
    roomExchangeChain: {
      findFirst: async () => options.activeChain ?? null,
      create: async (args: { data: Record<string, unknown> }) => { calls.chainCreate += 1; created.push({ kind: 'chain', data: args.data }); return chainRecord(args.data); },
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
  const service = new RoomLifecycleExchangeService(prisma as unknown as PrismaService, auditWriter as unknown as AuditLogWriter, clock, new InMemoryIdempotencyStore());
  return { calls, created, updated, auditEvents, service };
}

const exchangeInput = (overrides: Partial<RoomExchangeInput> = {}): RoomExchangeInput => ({
  targetRoomId: TARGET_ROOM_ID,
  reasonCategory: 'HOUSE_ISSUE',
  houseIssueReason: '测试-勿用-房屋漏水',
  expectedContractVersion: 3,
  expectedSourceRoomVersion: 5,
  expectedTargetRoomVersion: 1,
  ...overrides,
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

describe('RQ-004 换房服务（#194）', () => {
  it('未认证 401、财务 403 且零写入', async () => {
    const harness = createHarness();
    await expectDomainError(() => harness.service.exchangeContract(CONTRACT_ID, exchangeInput(), IDEMPOTENCY_KEY, undefined, 'req-1'), 401, 'AUTH_UNAUTHORIZED');
    await expectDomainError(() => harness.service.exchangeContract(CONTRACT_ID, exchangeInput(), IDEMPOTENCY_KEY, asActor({ roles: ['FINANCE'] }), 'req-1'), 403, 'AUTH_FORBIDDEN');
    expect(harness.calls).toEqual({ locks: 0, chainCreate: 0, history: 0 });
    expect(harness.auditEvents).toHaveLength(0);
  });
  it('跨项目目标房间统一 403 且零写入', async () => {
    const harness = createHarness({ targetRoom: roomRow(TARGET_ROOM_ID, { projectId: OTHER_PROJECT_ID }) });
    const scoped = asActor({ projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [PROJECT_ID] } });
    await expectDomainError(() => harness.service.exchangeContract(CONTRACT_ID, exchangeInput(), IDEMPOTENCY_KEY, scoped, 'req-1'), 403, 'AUTH_FORBIDDEN');
    expect(harness.calls).toEqual({ locks: 2, chainCreate: 0, history: 0 });
  });
  it('服务费 >0 400 EXCHANGE_FEE_MUST_BE_ZERO，无原因 400 EXCHANGE_REASON_REQUIRED', async () => {
    const harness = createHarness();
    await expectDomainError(() => harness.service.exchangeContract(CONTRACT_ID, exchangeInput({ serviceFee: '100.00' }), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 400, 'EXCHANGE_FEE_MUST_BE_ZERO');
    await expectDomainError(() => harness.service.exchangeContract(CONTRACT_ID, exchangeInput({ houseIssueReason: '   ' }), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 400, 'EXCHANGE_REASON_REQUIRED');
    expect(harness.calls.chainCreate).toBe(0);
  });
  it('非房屋问题原因 409 EXCHANGE_NOT_ALLOWED，同房换房 409', async () => {
    const harness = createHarness();
    await expectDomainError(() => harness.service.exchangeContract(CONTRACT_ID, exchangeInput({ reasonCategory: 'PERSONAL' }), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'EXCHANGE_NOT_ALLOWED');
    await expectDomainError(() => harness.service.exchangeContract(CONTRACT_ID, exchangeInput({ targetRoomId: ROOM_ID }), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'EXCHANGE_NOT_ALLOWED');
  });
  it('目标房间非可租 409 EXCHANGE_NOT_ALLOWED，已有在途换房链 409', async () => {
    const occupiedTarget = createHarness({ targetRoom: roomRow(TARGET_ROOM_ID, { status: 'OCCUPIED' }) });
    await expectDomainError(() => occupiedTarget.service.exchangeContract(CONTRACT_ID, exchangeInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'EXCHANGE_NOT_ALLOWED');
    const activeChain = createHarness({ activeChain: { id: CHAIN_ID } });
    await expectDomainError(() => activeChain.service.exchangeContract(CONTRACT_ID, exchangeInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'EXCHANGE_NOT_ALLOWED');
    expect(activeChain.calls.chainCreate).toBe(0);
  });
  it('AC-5：房屋问题换房落链 INITIATED、源房转退租中、目标房仅推进版本、双审计', async () => {
    const harness = createHarness();
    const payload = await harness.service.exchangeContract(CONTRACT_ID, exchangeInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1');
    expect(payload.chain).toEqual({
      chainId: CHAIN_ID, chainStatus: 'INITIATED', projectId: PROJECT_ID, sourceContractId: CONTRACT_ID, sourceRoomId: ROOM_ID,
      targetRoomId: TARGET_ROOM_ID, targetContractId: null, checkoutTriggerId: null, reasonCategory: 'HOUSE_ISSUE',
      houseIssueReason: '测试-勿用-房屋漏水', evidenceFileId: null, serviceFee: '0.00', version: 0,
      createdAt: '2026-12-08T00:00:00.000Z',
    });
    expect(payload.sourceRoomStatus).toBe('CHECKING_OUT');
    expect(payload.sourceRoomVersion).toBe(6);
    expect(payload.targetRoomVersion).toBe(2);
    expect(harness.created[0]).toMatchObject({ kind: 'chain', data: { sourceContractId: CONTRACT_ID, targetRoomId: TARGET_ROOM_ID, reasonCategory: 'HOUSE_ISSUE', serviceFee: '0.00', chainStatus: 'INITIATED', version: 0 } });
    expect(harness.updated).toEqual([
      { target: 'sourceRoom', data: { status: 'CHECKING_OUT', version: { increment: 1 } } },
      { target: 'targetRoom', data: { version: { increment: 1 } } },
    ]);
    expect(harness.created[1]).toMatchObject({ kind: 'history', data: { eventType: 'START_EXCHANGE', fromStatus: 'OCCUPIED', toStatus: 'CHECKING_OUT', contractId: CONTRACT_ID } });
    expect(harness.auditEvents.map((event) => event.actionCode)).toEqual(['room:exchange_initiate', 'room:status_change']);
    expect(harness.auditEvents.every((event) => event.money === null)).toBe(true);
    expect(harness.calls).toEqual({ locks: 2, chainCreate: 1, history: 1 });
  });
  it('同幂等键重放返回旧结果且不重复写', async () => {
    const harness = createHarness();
    const first = await harness.service.exchangeContract(CONTRACT_ID, exchangeInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1');
    const second = await harness.service.exchangeContract(CONTRACT_ID, exchangeInput(), IDEMPOTENCY_KEY, ACTOR, 'req-2');
    expect(second).toEqual(first);
    expect(harness.calls).toEqual({ locks: 4, chainCreate: 1, history: 1 });
    expect(harness.auditEvents).toHaveLength(2);
  });
  it('目标房间 CAS 失败 409 VERSION_CONFLICT', async () => {
    const harness = createHarness({ targetCasCount: 0 });
    await expectDomainError(() => harness.service.exchangeContract(CONTRACT_ID, exchangeInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'VERSION_CONFLICT');
  });
});