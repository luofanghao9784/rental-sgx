import type { Prisma } from '@prisma/client';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { describe, expect, it } from 'vitest';
import type { AuditEventInput, AuditLogReceipt, AuditLogWriter } from '../../src/audit/audit-log.writer';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { InMemoryIdempotencyStore } from '../../src/common/concurrency';
import { DomainHttpException } from '../../src/common/http-envelope';
import type { PrismaService } from '../../src/common/prisma.service';
import type { DepositRefundReadPort } from '../../src/room-lifecycle/room-lifecycle.contract.ports';
import type { ContractRenewalInput } from '../../src/room-lifecycle/room-lifecycle.contract.schemas';
import { RoomLifecycleRenewalService } from '../../src/room-lifecycle/room-lifecycle.renewal.service';

const PROJECT_ID = '22222222-2222-4222-8222-222222222194';
const OTHER_PROJECT_ID = '22222222-2222-4222-8222-222222222195';
const CONTRACT_ID = '77777777-7777-4777-8777-777777777194';
const ROOM_ID = '44444444-4444-4444-8444-444444444194';
const NEW_CONTRACT_ID = '77777777-7777-4777-8777-777777777195';
const TENANT_REF_ID = '66666666-6666-4666-8666-666666666194';
const IDEMPOTENCY_KEY = 'test-勿用-idempotency-194-01';

const ACTOR: InternalActorContext = {
  actorType: 'INTERNAL_STAFF',
  staffId: '11111111-1111-4111-8111-111111111194',
  sessionId: 'session-194',
  roles: ['LEASING'],
  projectScope: { mode: 'ALL_PROJECTS', projectIds: [] },
  permissions: [],
};

const contractRow = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: CONTRACT_ID, contractNo: 'HT-测试-勿用-0001', projectId: PROJECT_ID, roomId: ROOM_ID,
  tenantRefId: TENANT_REF_ID, entrustPartyId: '88888888-8888-4888-8888-888888888194', leaseMode: 'INDIVIDUAL',
  enterpriseName: null, lessorNameSnapshot: '测试-勿用-出租方', signDate: new Date('2025-12-10T00:00:00.000Z'),
  startDate: new Date('2025-12-10T00:00:00.000Z'), endDate: new Date('2026-12-09T00:00:00.000Z'),
  monthlyRent: '1200.00', unitPrice: '20.00', leaseTermMonths: 12, paymentMethod: 'QUARTERLY', payAheadDays: 15,
  depositAmount: '1000.00', overdueDailyRate: '0.0200', terminationOverdueDays: 10, depositRefundDays: 7,
  roundPartialMonthUp: true, parameterConfigVersion: 1, status: 'ACTIVE', version: 3,
  housingFilingStatus: 'PENDING_ENTRY', policeFilingStatus: null, ...overrides,
});

const roomRow = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: ROOM_ID, projectId: PROJECT_ID, status: 'OCCUPIED', version: 5, readiness: true, roomPricing: { unitPrice: '20.00' }, ...overrides,
});

function createHarness(options: { contract?: Record<string, unknown> | null; room?: Record<string, unknown> | null; contractCasCount?: number; roomCasCount?: number; depositRefunded?: boolean } = {}) {
  const state = { contract: options.contract === undefined ? contractRow() : options.contract, room: options.room === undefined ? roomRow() : options.room };
  const calls = { locks: 0, create: 0, history: 0, lifecycleLog: 0 };
  const created: Array<Record<string, unknown>> = [];
  const updated: Array<{ target: string; data: Record<string, unknown> }> = [];
  const auditEvents: AuditEventInput[] = [];
  const tx = {
    $executeRawUnsafe: async (): Promise<number> => { calls.locks += 1; return 1; },
    contract: {
      findUnique: async () => state.contract,
      count: async () => 0,
      create: async (args: { data: Record<string, unknown> }) => {
        calls.create += 1;
        created.push(args.data);
        return { id: NEW_CONTRACT_ID, contractNo: args.data.contractNo, startDate: args.data.startDate, endDate: args.data.endDate, monthlyRent: args.data.monthlyRent, unitPrice: args.data.unitPrice, depositAmount: args.data.depositAmount };
      },
      updateMany: async (args: { data: Record<string, unknown> }) => { updated.push({ target: 'contract', data: args.data }); return { count: options.contractCasCount ?? 1 }; },
    },
    room: {
      findUnique: async () => state.room,
      updateMany: async (args: { data: Record<string, unknown> }) => { updated.push({ target: 'room', data: args.data }); return { count: options.roomCasCount ?? 1 }; },
    },
    roomStatusHistory: { create: async (args: { data: Record<string, unknown> }) => { calls.history += 1; created.push(args.data); return { id: 'history-1' }; } },
    contractLifecycleLog: { create: async (args: { data: Record<string, unknown> }) => { calls.lifecycleLog += 1; created.push(args.data); return { id: 'log-1' }; } },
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
  const depositPort: DepositRefundReadPort = { isDepositRefunded: async () => options.depositRefunded ?? false };
  const service = new RoomLifecycleRenewalService(
    prisma as unknown as PrismaService, auditWriter as unknown as AuditLogWriter, clock, new InMemoryIdempotencyStore(), depositPort,
  );
  return { calls, created, updated, auditEvents, service };
}

const renewalInput = (overrides: Partial<ContractRenewalInput> = {}): ContractRenewalInput => ({ expectedContractVersion: 3, expectedRoomVersion: 5, ...overrides });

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

describe('RQ-004 续租服务（#194）', () => {
  it('未认证 401、财务 403 且零写入', async () => {
    const harness = createHarness();
    await expectDomainError(() => harness.service.renewContract(CONTRACT_ID, renewalInput(), IDEMPOTENCY_KEY, undefined, 'req-1'), 401, 'AUTH_UNAUTHORIZED');
    await expectDomainError(() => harness.service.renewContract(CONTRACT_ID, renewalInput(), IDEMPOTENCY_KEY, asActor({ roles: ['FINANCE'] }), 'req-1'), 403, 'AUTH_FORBIDDEN');
    expect(harness.calls).toEqual({ locks: 0, create: 0, history: 0, lifecycleLog: 0 });
    expect(harness.auditEvents).toHaveLength(0);
  });
  it('跨项目合同统一 403 且不加锁', async () => {
    const harness = createHarness();
    await expectDomainError(
      () => harness.service.renewContract(CONTRACT_ID, renewalInput(), IDEMPOTENCY_KEY, asActor({ projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [OTHER_PROJECT_ID] } }), 'req-1'),
      403, 'AUTH_FORBIDDEN',
    );
    expect(harness.calls.locks).toBe(0);
  });
  it('LIFE-02：未达 30 天窗口 409 RENEWAL_TOO_EARLY', async () => {
    const harness = createHarness({ contract: contractRow({ endDate: new Date('2027-01-09T00:00:00.000Z') }) });
    await expectDomainError(() => harness.service.renewContract(CONTRACT_ID, renewalInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'RENEWAL_TOO_EARLY');
  });
  it('LIFE-02：已过到期日 409 CONTRACT_EXPIRED', async () => {
    const harness = createHarness({ contract: contractRow({ endDate: new Date('2026-12-07T00:00:00.000Z') }) });
    await expectDomainError(() => harness.service.renewContract(CONTRACT_ID, renewalInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'CONTRACT_EXPIRED');
  });
  it('AC-4：原押金已退 409 DEPOSIT_ALREADY_REFUNDED', async () => {
    const harness = createHarness({ depositRefunded: true });
    await expectDomainError(() => harness.service.renewContract(CONTRACT_ID, renewalInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'DEPOSIT_ALREADY_REFUNDED');
  });
  it('改月租或单价 400 RENEWAL_RENT_CHANGE_NOT_ALLOWED', async () => {
    const harness = createHarness();
    await expectDomainError(() => harness.service.renewContract(CONTRACT_ID, renewalInput({ newMonthlyRent: '1500.00' }), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 400, 'RENEWAL_RENT_CHANGE_NOT_ALLOWED');
    await expectDomainError(() => harness.service.renewContract(CONTRACT_ID, renewalInput({ newUnitPrice: '25.00' }), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 400, 'RENEWAL_RENT_CHANGE_NOT_ALLOWED');
  });
  it('非 ACTIVE 合同 409 CONTRACT_TERMINATED', async () => {
    const harness = createHarness({ contract: contractRow({ status: 'TERMINATED' }) });
    await expectDomainError(() => harness.service.renewContract(CONTRACT_ID, renewalInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'CONTRACT_TERMINATED');
  });
  it('AC-4/LIFE-03：生成 2026-12-10~2027-12-09 新合同并押金转入、旧合同 RENEWED、房态保持 OCCUPIED', async () => {
    const harness = createHarness();
    const payload = await harness.service.renewContract(CONTRACT_ID, renewalInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1');
    expect(payload.previousContract).toEqual({ contractId: CONTRACT_ID, contractNo: 'HT-测试-勿用-0001', status: 'RENEWED', version: 4 });
    expect(payload.renewedContract).toMatchObject({ contractId: NEW_CONTRACT_ID, startDate: '2026-12-10', endDate: '2027-12-09', monthlyRent: '1200.00', unitPrice: '20.00', depositAmount: '1000.00', status: 'ACTIVE' });
    expect(payload.skipQualificationReview).toBe(true);
    expect(payload.transferredDepositAmount).toBe('1000.00');
    expect(payload.newDepositCharge).toBe('0.00');
    expect(payload.renewReminderDate).toBe('2026-11-09');
    expect(payload.roomStatus).toBe('OCCUPIED');
    expect(harness.created[0]).toMatchObject({ parentContractId: CONTRACT_ID, tenantRefId: TENANT_REF_ID, monthlyRent: '1200.00', depositAmount: '1000.00', leaseTermMonths: 12, status: 'ACTIVE' });
    expect(harness.updated).toEqual([
      { target: 'contract', data: { status: 'RENEWED', version: { increment: 1 } } },
      { target: 'room', data: { status: 'OCCUPIED', version: { increment: 1 } } },
    ]);
    expect(harness.created[1]).toMatchObject({ eventType: 'RENEW', fromStatus: 'OCCUPIED', toStatus: 'OCCUPIED', contractId: NEW_CONTRACT_ID });
    expect(harness.created[2]).toMatchObject({ action: 'RENEW', fromStatus: 'ACTIVE', toStatus: 'RENEWED', targetContractId: NEW_CONTRACT_ID });
    expect(harness.auditEvents.map((event) => event.actionCode)).toEqual(['contract:renew', 'room:status_change']);
    expect(harness.auditEvents[0].money).toEqual({ amountBefore: '1000.00', amountAfter: '1000.00' });
    expect(harness.auditEvents[1].money).toBeNull();
    expect(harness.calls).toEqual({ locks: 1, create: 1, history: 1, lifecycleLog: 1 });
  });
  it('同幂等键重放返回旧结果且不重复写', async () => {
    const harness = createHarness();
    const first = await harness.service.renewContract(CONTRACT_ID, renewalInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1');
    const second = await harness.service.renewContract(CONTRACT_ID, renewalInput(), IDEMPOTENCY_KEY, ACTOR, 'req-2');
    expect(second).toEqual(first);
    expect(harness.calls).toEqual({ locks: 2, create: 1, history: 1, lifecycleLog: 1 });
    expect(harness.auditEvents).toHaveLength(2);
  });
  it('合同 CAS 失败 409 VERSION_CONFLICT', async () => {
    const harness = createHarness({ contractCasCount: 0 });
    await expectDomainError(() => harness.service.renewContract(CONTRACT_ID, renewalInput(), IDEMPOTENCY_KEY, ACTOR, 'req-1'), 409, 'VERSION_CONFLICT');
  });
});
