import { maskName } from '@sgx/domain-rules/masking';
import { describe, expect, it } from 'vitest';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { InMemoryIdempotencyStore } from '../../src/common/concurrency';
import { DomainHttpException } from '../../src/common/http-envelope';
import { TenantReviewService } from '../../src/tenant/tenant-review.service';

const CLOCK_NOW = new Date('2026-12-08T02:00:00.000Z');
type Stage = 'PENDING_INITIAL' | 'PENDING_FINAL' | 'APPROVED' | 'REJECTED';
const actor: InternalActorContext = {
  actorType: 'INTERNAL_STAFF', staffId: 'staff-1001', sessionId: 'session-1',
  roles: ['LEASING'], projectScope: { mode: 'ALL_PROJECTS', projectIds: [] }, permissions: [],
};
const INITIAL_KEY = 'test-idempotency-key-initial';
const FINAL_KEY = 'test-idempotency-key-final';

function createHarness(options: { stage?: Stage; version?: number; otherMembers?: { id: string; stage: Stage }[]; activeContractTenantIds?: string[] } = {}) {
  const state = {
    tenant: { id: 'tenant-1', projectId: 'project-1', householdId: 'household-1', stage: (options.stage ?? 'PENDING_INITIAL') as Stage, version: options.version ?? 0 },
    household: { id: 'household-1', projectId: 'project-1', householdBlindIndex: 'household-blind-1', version: 0 },
    otherMembers: options.otherMembers ?? [],
    activeContractTenantIds: options.activeContractTenantIds ?? [],
    records: [] as Record<string, unknown>[], audits: [] as Record<string, unknown>[],
    tenantUpdates: [] as Record<string, unknown>[], householdUpdates: [] as Record<string, unknown>[],
    locks: [] as string[], recordSeq: 0,
  };
  const client = {
    $transaction: async <T>(work: (tx: unknown) => Promise<T>): Promise<T> => work(client),
    $executeRawUnsafe: async (_sql: string, namespace: string, resourceId: string): Promise<void> => { state.locks.push(namespace + ':' + resourceId); },
    tenant: {
      findUnique: async ({ where }: { where: { id: string } }) => (where.id === state.tenant.id ? { ...state.tenant } : null),
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: { version?: { increment?: number }; stage?: Stage } }) => {
        state.tenantUpdates.push({ where, data });
        const ok = where.id === state.tenant.id
          && (where.version === undefined || where.version === state.tenant.version)
          && (where.stage === undefined || where.stage === state.tenant.stage);
        if (!ok) return { count: 0 };
        state.tenant.version += data.version?.increment ?? 0;
        if (data.stage) state.tenant.stage = data.stage;
        return { count: 1 };
      },
    },
    tenantHousehold: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        if (where.id !== state.household.id) return null;
        return { ...state.household, tenants: [{ id: state.tenant.id, stage: state.tenant.stage }, ...state.otherMembers] };
      },
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: { version?: { increment?: number } } }) => {
        state.householdUpdates.push({ where, data });
        if (where.id !== state.household.id || (where.version !== undefined && where.version !== state.household.version)) return { count: 0 };
        state.household.version += data.version?.increment ?? 0;
        return { count: 1 };
      },
    },
    tenantReviewRecord: {
      create: async ({ data }: { data: Record<string, unknown> }) => state.records[state.records.push({ id: 'review-' + (++state.recordSeq), ...data }) - 1],
    },
    contract: {
      findFirst: async ({ where }: { where: { tenantRefId: { in: string[] } } }) =>
        where.tenantRefId.in.some((id) => state.activeContractTenantIds.includes(id)) ? { id: 'contract-1' } : null,
    },
  };
  const auditWriter = { record: async (_tx: unknown, event: Record<string, unknown>) => { state.audits.push(event); return { id: 'audit-1' }; } };
  const service = new TenantReviewService(client as never, new InMemoryIdempotencyStore(), auditWriter as never, { now: () => CLOCK_NOW } as never);
  return { service, state };
}

async function capture(promise: Promise<unknown>): Promise<{ status: number; code: string }> {
  try { await promise; } catch (error) {
    if (error instanceof DomainHttpException) return { status: error.getStatus(), code: error.errorCode };
    throw error;
  }
  throw new Error('预期应抛出 DomainHttpException，但调用成功');
}

describe('TenantReviewService 初审/终审状态机（RQ-005 §5.3）', () => {
  it('初审通过：PENDING_INITIAL → PENDING_FINAL，写审核记录并同事务写 tenant:initial_review 审计', async () => {
    const { service, state } = createHarness();
    const result = await service.reviewInitial('tenant-1', { conclusion: 'PASS', opinion: '材料齐全', expectedVersion: 0 }, INITIAL_KEY, actor, 'req-1');
    expect(result).toMatchObject({ tenantId: 'tenant-1', stage: 'PENDING_FINAL', version: 1 });
    expect(result.reviewRecord).toMatchObject({ reviewStage: 'INITIAL', conclusion: 'PASS', opinion: '材料齐全', reviewerNameMasked: maskName(actor.staffId), reviewerRole: 'LEASING' });
    expect(state.tenantUpdates[0]).toMatchObject({ where: { id: 'tenant-1', version: 0, stage: 'PENDING_INITIAL' }, data: { stage: 'PENDING_FINAL' } });
    expect(state.audits[0]).toMatchObject({
      actionCode: 'tenant:initial_review', resourceType: 'TENANT', resourceId: 'tenant-1', projectId: 'project-1',
      money: null, idempotencyKey: INITIAL_KEY,
      beforeSnapshot: { stage: 'PENDING_INITIAL', version: 0 },
      afterSnapshot: { stage: 'PENDING_FINAL', version: 1, conclusion: 'PASS' },
    });
    expect(state.locks).toEqual(['tenant_qualification:tenant-1']);
  });

  it('初审驳回：→ REJECTED，意见 trim 后落库', async () => {
    const { service, state } = createHarness();
    const result = await service.reviewInitial('tenant-1', { conclusion: 'REJECT', opinion: ' 材料缺失 ', expectedVersion: 0 }, INITIAL_KEY, actor, 'req-1');
    expect(result).toMatchObject({ stage: 'REJECTED', version: 1 });
    expect(state.records[0]).toMatchObject({ reviewStage: 'INITIAL', conclusion: 'REJECT', opinion: '材料缺失' });
  });

  it('非法请求零写入：驳回无意见 400、跳过初审直接终审 409', async () => {
    const { service, state } = createHarness();
    expect(await capture(service.reviewInitial('tenant-1', { conclusion: 'REJECT', expectedVersion: 0 }, INITIAL_KEY, actor, 'req-1')))
      .toMatchObject({ status: 400, code: 'VALIDATION_ERROR' });
    expect(await capture(service.reviewFinal('tenant-1', { conclusion: 'PASS', expectedVersion: 0 }, FINAL_KEY, actor, 'req-1')))
      .toMatchObject({ status: 409, code: 'REVIEW_ORDER_INVALID' });
    expect(state.tenantUpdates).toHaveLength(0);
    expect(state.records).toHaveLength(0);
    expect(state.audits).toHaveLength(0);
  });

  it('终审通过：家庭无占用 → APPROVED，家庭版本 CAS +1 并写终审记录/审计/家庭锁', async () => {
    const { service, state } = createHarness({ stage: 'PENDING_FINAL' });
    const result = await service.reviewFinal('tenant-1', { conclusion: 'PASS', externalRefNo: 'ZJ-2026-0001', expectedVersion: 0 }, FINAL_KEY, actor, 'req-1');
    expect(result).toMatchObject({ stage: 'APPROVED', version: 1 });
    expect(result.reviewRecord).toMatchObject({ reviewStage: 'FINAL', conclusion: 'PASS', externalRefNo: 'ZJ-2026-0001' });
    expect(state.householdUpdates[0]).toMatchObject({ where: { id: 'household-1', version: 0 }, data: { version: { increment: 1 } } });
    expect(state.household.version).toBe(1);
    expect(state.audits[0]).toMatchObject({ actionCode: 'tenant:final_review', money: null });
    expect(state.locks.sort()).toEqual(['household_blind_index:project-1:household-blind-1', 'tenant_qualification:tenant-1']);
  });

  it('终审通过但同家庭已有占用：409 HOUSEHOLD_ALREADY_HAS_ROOM 且阶段/家庭版本不变', async () => {
    const { service, state } = createHarness({ stage: 'PENDING_FINAL', otherMembers: [{ id: 'tenant-2', stage: 'APPROVED' }] });
    expect(await capture(service.reviewFinal('tenant-1', { conclusion: 'PASS', expectedVersion: 0 }, FINAL_KEY, actor, 'req-1')))
      .toMatchObject({ status: 409, code: 'HOUSEHOLD_ALREADY_HAS_ROOM' });
    expect(state.tenant.stage).toBe('PENDING_FINAL');
    expect(state.householdUpdates).toHaveLength(0);
    expect(state.records).toHaveLength(0);
    expect(state.audits).toHaveLength(0);
  });

  it('终审驳回不受家庭占用阻断：→ REJECTED，不做家庭 CAS', async () => {
    const { service, state } = createHarness({ stage: 'PENDING_FINAL', otherMembers: [{ id: 'tenant-2', stage: 'PENDING_FINAL' }] });
    const result = await service.reviewFinal('tenant-1', { conclusion: 'REJECT', opinion: '家庭已有在办申请', expectedVersion: 0 }, FINAL_KEY, actor, 'req-1');
    expect(result).toMatchObject({ stage: 'REJECTED', version: 1 });
    expect(state.householdUpdates).toHaveLength(0);
    expect(state.audits[0]).toMatchObject({ actionCode: 'tenant:final_review' });
  });

  it('版本已变化：409 CONFLICT 且不写审核记录', async () => {
    const { service, state } = createHarness({ version: 3 });
    expect(await capture(service.reviewInitial('tenant-1', { conclusion: 'PASS', expectedVersion: 0 }, INITIAL_KEY, actor, 'req-1')))
      .toMatchObject({ status: 409, code: 'CONFLICT' });
    expect(state.records).toHaveLength(0);
    expect(state.audits).toHaveLength(0);
  });

  it('幂等：同键同载荷返回首次结果不重复写；同键异载荷 409 IDEMPOTENCY_KEY_CONFLICT', async () => {
    const { service, state } = createHarness();
    const first = await service.reviewInitial('tenant-1', { conclusion: 'PASS', opinion: '材料齐全', expectedVersion: 0 }, INITIAL_KEY, actor, 'req-1');
    const replay = await service.reviewInitial('tenant-1', { conclusion: 'PASS', opinion: '材料齐全', expectedVersion: 0 }, INITIAL_KEY, actor, 'req-2');
    expect(replay).toEqual(first);
    expect(state.records).toHaveLength(1);
    expect(state.audits).toHaveLength(1);
    expect(await capture(service.reviewInitial('tenant-1', { conclusion: 'PASS', opinion: '不同载荷', expectedVersion: 0 }, INITIAL_KEY, actor, 'req-3')))
      .toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_CONFLICT' });
  });

  it('未认证或租客不存在：401 / 404', async () => {
    const { service } = createHarness();
    expect(await capture(service.reviewInitial('tenant-1', { conclusion: 'PASS', expectedVersion: 0 }, INITIAL_KEY, undefined, 'req-1')))
      .toMatchObject({ status: 401, code: 'AUTH_UNAUTHORIZED' });
    expect(await capture(service.reviewInitial('tenant-missing', { conclusion: 'PASS', expectedVersion: 0 }, INITIAL_KEY, actor, 'req-1')))
      .toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });
});
