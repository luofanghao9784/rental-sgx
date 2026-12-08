import { describe, expect, it, vi } from 'vitest';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { AuditExportService } from '../../src/audit/audit-export.service';
import { AuditQueryService } from '../../src/audit/audit-query.service';
import type { AuditLogFilters } from '../../src/audit/audit-query.schemas';
import { DomainHttpException } from '../../src/common/http-envelope';
import type { PrismaService } from '../../src/common/prisma.service';
import type { AuditEventInput, AuditLogWriter } from '../../src/audit/audit-log.writer';

const PROJECT_A = '11111111-1111-4111-8111-111111111111';
const PROJECT_B = '22222222-2222-4222-8222-222222222222';
const ACTOR_ASSIGNED = {
  actorType: 'INTERNAL_STAFF' as const,
  actorId: '测试-勿用-staff-export',
  roles: ['FINANCE'],
  projectScope: { mode: 'ASSIGNED_PROJECTS' as const, projectIds: [PROJECT_A] },
};
const FIXED_CLOCK = createFixedClock('2026-12-08');

function makeExport(enabled: boolean, count = 3) {
  const countMock = vi.fn(async (_args: { where: unknown }) => count);
  const prisma = { auditLog: { count: countMock }, room: { findUnique: vi.fn(async () => null) } };
  const writer = {
    recordReadAccess: vi.fn(async (_event: AuditEventInput) => ({
      id: 'audit-export-1',
      seqNo: '10',
      occurredAt: '2026-12-07T16:00:00.000Z',
      occurredAtShanghai: '2026-12-08T00:00:00+08:00',
      deltaAmount: null,
    })),
  };
  const queryService = new AuditQueryService(prisma as unknown as PrismaService);
  const service = new AuditExportService(
    prisma as unknown as PrismaService,
    FIXED_CLOCK,
    enabled,
    writer as unknown as AuditLogWriter,
    queryService,
  );
  return { service, countMock, writer };
}

const filters: AuditLogFilters = { projectId: PROJECT_A, outcome: 'SUCCESS', from: new Date('2026-12-01T00:00:00.000Z') };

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

describe('AuditExportService', () => {
  it('导出开关关闭时返回 403 AUTH_FORBIDDEN 且不查询、不写审计', async () => {
    const { service, countMock, writer } = makeExport(false);
    const error = await captureError(() => service.export(ACTOR_ASSIGNED, filters, '测试-勿用-导出原因', '测试-勿用-req-export-1'));
    expect(error.getStatus()).toBe(403);
    expect(error.errorCode).toBe('AUTH_FORBIDDEN');
    expect(countMock).not.toHaveBeenCalled();
    expect(writer.recordReadAccess).not.toHaveBeenCalled();
  });

  it('开关打开时返回批次摘要并在返回前同步写入 audit:export 审计', async () => {
    const { service, countMock, writer } = makeExport(true, 3);
    const summary = await service.export(ACTOR_ASSIGNED, filters, '测试-勿用-导出原因', '测试-勿用-req-export-2');
    expect(summary.itemCount).toBe(3);
    expect(summary.exportedAt).toBe('2026-12-07T16:00:00.000Z');
    expect(summary.batchId).toMatch(/^[0-9a-f-]{36}$/);
    expect(countMock).toHaveBeenCalledTimes(1);
    expect(writer.recordReadAccess).toHaveBeenCalledTimes(1);
    const event = writer.recordReadAccess.mock.calls[0][0];
    expect(event.actionCode).toBe('audit:export');
    expect(event.resourceType).toBe('AUDIT_LOG');
    expect(event.projectId).toBe(PROJECT_A);
    expect(event.requestId).toBe('测试-勿用-req-export-2');
    expect(event.outcome).toBe('SUCCESS');
    expect(event.reason).toBe('测试-勿用-导出原因');
    expect(event.money).toBeNull();
    expect(event.afterSnapshot).toMatchObject({ itemCount: 3 });
  });

  it('显式跨项目 projectId 在查询前即返回 403', async () => {
    const { service, countMock } = makeExport(true);
    const error = await captureError(() => service.export(ACTOR_ASSIGNED, { projectId: PROJECT_B }, '测试-勿用-导出原因', '测试-勿用-req-export-3'));
    expect(error.errorCode).toBe('AUTH_FORBIDDEN');
    expect(countMock).not.toHaveBeenCalled();
  });

  it('审计落库失败时以 500 AUDIT_WRITE_FAILED 阻断导出结果返回', async () => {
    const { service, writer } = makeExport(true);
    writer.recordReadAccess.mockRejectedValueOnce(new DomainHttpException(500, 'AUDIT_WRITE_FAILED', '审计写入失败'));
    const error = await captureError(() => service.export(ACTOR_ASSIGNED, filters, '测试-勿用-导出原因', '测试-勿用-req-export-4'));
    expect(error.getStatus()).toBe(500);
    expect(error.errorCode).toBe('AUDIT_WRITE_FAILED');
  });

  it('筛选条件映射为导出计数条件（含时间与金额边界）', async () => {
    const { service, countMock } = makeExport(true, 2);
    await service.export(ACTOR_ASSIGNED, { actorType: 'SYSTEM', minDeltaAmount: '-1.00', maxDeltaAmount: '2.00', from: new Date('2026-12-01T00:00:00.000Z') }, '测试-勿用-导出原因', '测试-勿用-req-export-5');
    expect(countMock.mock.calls[0][0]).toEqual({
      where: {
        projectId: { in: [PROJECT_A] },
        actorType: 'SYSTEM',
        occurredAt: { gte: new Date('2026-12-01T00:00:00.000Z') },
        deltaAmount: { gte: '-1.00', lte: '2.00' },
      },
    });
  });
});
