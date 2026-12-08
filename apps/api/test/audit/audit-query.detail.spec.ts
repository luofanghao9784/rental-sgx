import { describe, expect, it, vi } from 'vitest';
import { AuditQueryService } from '../../src/audit/audit-query.service';
import { parseAuditDetailParams } from '../../src/audit/audit-query.schemas';
import { DomainHttpException } from '../../src/common/http-envelope';
import type { PrismaService } from '../../src/common/prisma.service';

const PROJECT_A = '11111111-1111-4111-8111-111111111111';
const PROJECT_B = '22222222-2222-4222-8222-222222222222';
const AUDIT_ID = '44444444-4444-4444-8444-444444444444';
const ACTOR_ASSIGNED = { projectScope: { mode: 'ASSIGNED_PROJECTS' as const, projectIds: [PROJECT_A] } };
const ACTOR_ALL = { projectScope: { mode: 'ALL_PROJECTS' as const, projectIds: [] } };

function auditRow(overrides: Record<string, unknown> = {}) {
  return {
    id: AUDIT_ID,
    seqNo: 9n,
    actorType: 'INTERNAL_STAFF' as const,
    actorId: '测试-勿用-staff-2',
    actorNameMasked: '测*',
    actorRolesSnapshot: ['FINANCE'],
    occurredAt: new Date('2026-12-07T16:00:00.000Z'),
    actionCode: 'billing:collect',
    resourceType: 'BILL',
    resourceId: '测试-勿用-bill-2',
    projectId: PROJECT_A,
    roomId: null,
    beforeSnapshot: { tenantName: '测**' },
    afterSnapshot: { tenantName: '测**' },
    amountBefore: { toString: () => '0' },
    amountAfter: { toString: () => '1200.5' },
    deltaAmount: { toString: () => '1200.5' },
    requestId: '测试-勿用-req-2',
    traceId: null,
    idempotencyKey: null,
    outcome: 'SUCCESS' as const,
    reason: null,
    payloadHash: 'b'.repeat(64),
    chainScopeKey: 'PROJECT:' + PROJECT_A,
    chainSeq: null,
    prevHash: null,
    entryHash: null,
    ...overrides,
  };
}

function makeService(row: ReturnType<typeof auditRow> | null) {
  const findUnique = vi.fn(async () => row);
  const prisma = { auditLog: { findUnique } };
  return { service: new AuditQueryService(prisma as unknown as PrismaService), findUnique };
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

describe('parseAuditDetailParams', () => {
  it('接受合法 UUID 并拒绝非法审计 ID', () => {
    expect(parseAuditDetailParams({ auditId: AUDIT_ID })).toBe(AUDIT_ID);
    try {
      parseAuditDetailParams({ auditId: 'not-uuid' });
      throw new Error('期望抛出 DomainHttpException，但调用成功');
    } catch (error) {
      if (!(error instanceof DomainHttpException)) throw error;
      expect(error.getStatus()).toBe(400);
      expect(error.errorCode).toBe('AUDIT_PAYLOAD_INVALID');
    }
  });
});

describe('AuditQueryService.detail 项目范围隔离', () => {
  it('项目范围内记录返回脱敏明细且不返回 payloadHash', async () => {
    const { service } = makeService(auditRow());
    const detail = await service.detail(ACTOR_ASSIGNED, AUDIT_ID);
    expect(detail.id).toBe(AUDIT_ID);
    expect(detail.seqNo).toBe('9');
    expect(detail.deltaAmount).toBe('1200.50');
    expect(detail.occurredAtShanghai).toBe('2026-12-08T00:00:00+08:00');
    expect(Object.keys(detail)).not.toContain('payloadHash');
  });

  it('跨项目记录统一返回 403 AUTH_FORBIDDEN（不泄露存在性）', async () => {
    const { service } = makeService(auditRow({ projectId: PROJECT_B }));
    const error = await captureError(() => service.detail(ACTOR_ASSIGNED, AUDIT_ID));
    expect(error.getStatus()).toBe(403);
    expect(error.errorCode).toBe('AUTH_FORBIDDEN');
  });

  it('全局记录（projectId 为空）对 ASSIGNED_PROJECTS 返回 403', async () => {
    const { service } = makeService(auditRow({ projectId: null, chainScopeKey: 'GLOBAL' }));
    const error = await captureError(() => service.detail(ACTOR_ASSIGNED, AUDIT_ID));
    expect(error.errorCode).toBe('AUTH_FORBIDDEN');
  });

  it('记录不存在时 ASSIGNED_PROJECTS 返回 403 而非 404', async () => {
    const { service, findUnique } = makeService(null);
    const error = await captureError(() => service.detail(ACTOR_ASSIGNED, AUDIT_ID));
    expect(error.getStatus()).toBe(403);
    expect(findUnique).toHaveBeenCalledTimes(1);
  });

  it('记录不存在且 ALL_PROJECTS 时返回 404 AUDIT_NOT_FOUND', async () => {
    const { service } = makeService(null);
    const error = await captureError(() => service.detail(ACTOR_ALL, AUDIT_ID));
    expect(error.getStatus()).toBe(404);
    expect(error.errorCode).toBe('AUDIT_NOT_FOUND');
  });
});
