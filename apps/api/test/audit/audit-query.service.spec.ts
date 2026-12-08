import { describe, expect, it, vi } from 'vitest';
import { AuditQueryService } from '../../src/audit/audit-query.service';
import type { AuditLogListQuery } from '../../src/audit/audit-query.schemas';
import { DomainHttpException } from '../../src/common/http-envelope';
import type { PrismaService } from '../../src/common/prisma.service';

const PROJECT_A = '11111111-1111-4111-8111-111111111111';
const PROJECT_B = '22222222-2222-4222-8222-222222222222';
const ROOM_A = '33333333-3333-4333-8333-333333333333';
const ACTOR_ASSIGNED = { projectScope: { mode: 'ASSIGNED_PROJECTS' as const, projectIds: [PROJECT_A] } };
const ACTOR_ALL = { projectScope: { mode: 'ALL_PROJECTS' as const, projectIds: [] } };

function auditRow(overrides: Record<string, unknown> = {}) {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    seqNo: 7n,
    actorType: 'INTERNAL_STAFF' as const,
    actorId: '测试-勿用-staff-1',
    actorNameMasked: '测*',
    actorRolesSnapshot: ['LEASING'],
    occurredAt: new Date('2026-12-07T16:00:00.000Z'),
    actionCode: 'billing:collect',
    resourceType: 'BILL',
    resourceId: '测试-勿用-bill-1',
    projectId: PROJECT_A,
    roomId: null,
    beforeSnapshot: { tenantName: '测**' },
    afterSnapshot: { tenantName: '测**' },
    amountBefore: { toString: () => '0' },
    amountAfter: { toString: () => '1200.5' },
    deltaAmount: { toString: () => '1200.5' },
    requestId: '测试-勿用-req-1',
    traceId: null,
    idempotencyKey: null,
    outcome: 'SUCCESS' as const,
    reason: null,
    payloadHash: 'a'.repeat(64),
    chainScopeKey: 'PROJECT:' + PROJECT_A,
    chainSeq: null,
    prevHash: null,
    entryHash: null,
    ...overrides,
  };
}

function makeService(rows: ReturnType<typeof auditRow>[], roomProjectId: string | null) {
  const calls: { findMany?: Record<string, unknown>; count?: Record<string, unknown> } = {};
  const findMany = vi.fn(async (args: Record<string, unknown>) => {
    calls.findMany = args;
    return rows;
  });
  const count = vi.fn(async (args: Record<string, unknown>) => {
    calls.count = args;
    return rows.length;
  });
  const findUnique = vi.fn(async () => (roomProjectId === null ? null : { projectId: roomProjectId }));
  const prisma = { auditLog: { findMany, count }, room: { findUnique } };
  return { service: new AuditQueryService(prisma as unknown as PrismaService), calls, findMany, findUnique };
}

function captureError(run: () => Promise<unknown>): Promise<DomainHttpException> {
  return (async () => {
    try {
      await run();
    } catch (error) {
      if (error instanceof DomainHttpException) return error;
      throw error;
    }
    throw new Error('期望抛出 DomainHttpException，但调用成功');
  })();
}

const baseQuery: AuditLogListQuery = { page: 1, pageSize: 20 };

describe('AuditQueryService.list 项目范围隔离', () => {
  it('ASSIGNED_PROJECTS 省略 projectId 时强制限定 projectId IN 范围并排除全局记录', async () => {
    const { service, calls } = makeService([auditRow()], null);
    const result = await service.list(ACTOR_ASSIGNED, baseQuery);
    expect(calls.findMany?.where).toEqual({ projectId: { in: [PROJECT_A] } });
    expect(calls.count?.where).toEqual({ projectId: { in: [PROJECT_A] } });
    expect(result.items).toHaveLength(1);
  });

  it('显式跨项目 projectId 返回 403 AUTH_FORBIDDEN，且不查询数据库', async () => {
    const { service, findMany } = makeService([], null);
    const error = await captureError(() => service.list(ACTOR_ASSIGNED, { ...baseQuery, projectId: PROJECT_B }));
    expect(error.getStatus()).toBe(403);
    expect(error.errorCode).toBe('AUTH_FORBIDDEN');
    expect(findMany).not.toHaveBeenCalled();
  });

  it('显式 roomId 不存在时返回 403（不泄露存在性）', async () => {
    const { service } = makeService([], null);
    const error = await captureError(() => service.list(ACTOR_ASSIGNED, { ...baseQuery, roomId: ROOM_A }));
    expect(error.errorCode).toBe('AUTH_FORBIDDEN');
  });

  it('显式 roomId 所属项目不在范围内返回 403', async () => {
    const { service } = makeService([], PROJECT_B);
    const error = await captureError(() => service.list(ACTOR_ASSIGNED, { ...baseQuery, roomId: ROOM_A }));
    expect(error.errorCode).toBe('AUTH_FORBIDDEN');
  });

  it('显式 roomId 与 projectId 不一致返回 403', async () => {
    const { service } = makeService([], PROJECT_B);
    const error = await captureError(() => service.list(ACTOR_ALL, { ...baseQuery, projectId: PROJECT_A, roomId: ROOM_A }));
    expect(error.getStatus()).toBe(403);
  });

  it('ALL_PROJECTS 不附加项目范围过滤', async () => {
    const { service, calls } = makeService([], null);
    await service.list(ACTOR_ALL, baseQuery);
    expect(calls.findMany?.where).toEqual({});
  });
});

describe('AuditQueryService.list 筛选、分页与投影', () => {
  it('筛选条件映射为查询条件，金额与时间按边界收敛', async () => {
    const { service, calls } = makeService([], null);
    await service.list(ACTOR_ALL, {
      projectId: PROJECT_A,
      actorType: 'SYSTEM',
      actorId: 'system',
      actionCode: 'audit:verify',
      resourceType: 'AUDIT_LOG',
      resourceId: 'test-勿用-1',
      outcome: 'FAILURE',
      from: new Date('2026-12-01T00:00:00.000Z'),
      to: new Date('2026-12-08T00:00:00.000Z'),
      minDeltaAmount: '-100.00',
      maxDeltaAmount: '200.00',
      page: 3,
      pageSize: 50,
    });
    expect(calls.findMany?.where).toEqual({
      projectId: PROJECT_A,
      actorType: 'SYSTEM',
      actorId: 'system',
      actionCode: 'audit:verify',
      resourceType: 'AUDIT_LOG',
      resourceId: 'test-勿用-1',
      outcome: 'FAILURE',
      occurredAt: { gte: new Date('2026-12-01T00:00:00.000Z'), lte: new Date('2026-12-08T00:00:00.000Z') },
      deltaAmount: { gte: '-100.00', lte: '200.00' },
    });
    expect(calls.findMany?.orderBy).toEqual([{ occurredAt: 'desc' }, { seqNo: 'desc' }]);
    expect(calls.findMany?.['skip']).toBe(100);
    expect(calls.findMany?.take).toBe(50);
  });

  it('显式 roomId 合法时按房间过滤', async () => {
    const { service, calls } = makeService([], PROJECT_A);
    await service.list(ACTOR_ASSIGNED, { ...baseQuery, roomId: ROOM_A });
    expect(calls.findMany?.where).toEqual({ projectId: { in: [PROJECT_A] }, roomId: ROOM_A });
  });

  it('投影输出字符串 seqNo、两位小数金额、UTC 与上海时间，且不暴露 payloadHash', async () => {
    const { service } = makeService([auditRow()], null);
    const result = await service.list(ACTOR_ASSIGNED, baseQuery);
    const item = result.items[0];
    expect(item.seqNo).toBe('7');
    expect(item.occurredAt).toBe('2026-12-07T16:00:00.000Z');
    expect(item.occurredAtShanghai).toBe('2026-12-08T00:00:00+08:00');
    expect(item.amountBefore).toBe('0.00');
    expect(item.amountAfter).toBe('1200.50');
    expect(item.deltaAmount).toBe('1200.50');
    expect(item.beforeSnapshot).toEqual({ tenantName: '测**' });
    expect(item.chainScopeKey).toBe('PROJECT:' + PROJECT_A);
    expect(Object.keys(item)).not.toContain('payloadHash');
    expect(result.total).toBe(1);
  });
});
