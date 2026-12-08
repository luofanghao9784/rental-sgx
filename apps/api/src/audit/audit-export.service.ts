import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { AuditLogWriter } from './audit-log.writer';
import type { AuditLogFilters } from './audit-query.schemas';
import { AuditQueryService, type AuditQueryActor } from './audit-query.service';

/** 导出开关：由 AUDIT_EXPORT_ENABLED 环境变量或模块选项注入，TBD-AUDIT-03 拍板前默认关闭。 */
export const AUDIT_EXPORT_ENABLED = Symbol('AUDIT_EXPORT_ENABLED');

export interface AuditExportActor extends AuditQueryActor {
  actorType: 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT';
  actorId: string;
  roles: readonly string[];
}

export interface AuditExportSummary {
  batchId: string;
  itemCount: number;
  exportedAt: string;
  filters: Record<string, unknown>;
}

function exportDisabled(): never {
  throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '审计导出功能未开放');
}

function filterSummary(filters: AuditLogFilters): Record<string, unknown> {
  const summary: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined) summary[key] = value instanceof Date ? value.toISOString() : value;
  }
  return summary;
}

@Injectable()
export class AuditExportService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Inject(AUDIT_EXPORT_ENABLED) private readonly exportEnabled: boolean,
    private readonly writer: AuditLogWriter,
    private readonly queryService: AuditQueryService,
  ) {}

  /**
   * 条件导出：只返回批次摘要，导出内容保持脱敏；返回前必须同步写入 audit:export 审计，
   * 审计落库失败（500 AUDIT_WRITE_FAILED）时阻断导出结果。导出载体形态属 TBD。
   */
  async export(
    actor: AuditExportActor,
    filters: AuditLogFilters,
    reason: string,
    requestId: string,
  ): Promise<AuditExportSummary> {
    if (!this.exportEnabled) exportDisabled();
    const where = await this.queryService.buildWhere(actor, filters);
    const itemCount = await this.prisma.auditLog.count({ where });
    const batchId = randomUUID();
    const exportedAt = this.clock.now();
    await this.writer.recordReadAccess({
      actor: {
        actorType: actor.actorType,
        actorId: actor.actorId,
        actorName: actor.actorType === 'INTERNAL_STAFF' ? '内部员工' : '委托方',
        actorRoles: [...actor.roles],
      },
      actionCode: 'audit:export',
      resourceType: 'AUDIT_LOG',
      resourceId: batchId,
      projectId: filters.projectId ?? null,
      beforeSnapshot: null,
      afterSnapshot: { filters: filterSummary(filters), itemCount, reason },
      money: null,
      requestId,
      outcome: 'SUCCESS',
      reason,
    });
    return { batchId, itemCount, exportedAt: exportedAt.toISOString(), filters: filterSummary(filters) };
  }
}
