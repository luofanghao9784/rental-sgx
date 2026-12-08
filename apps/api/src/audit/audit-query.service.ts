import { Injectable } from '@nestjs/common';
import type { AuditLog, Prisma } from '@prisma/client';
import { formatShanghaiTimestamp } from '@sgx/domain-rules/clock';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import type { AuditLogFilters, AuditLogListQuery } from './audit-query.schemas';

export interface AuditQueryScope {
  mode: 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS';
  projectIds: readonly string[];
}

export interface AuditQueryActor {
  projectScope: AuditQueryScope;
}

export interface AuditLogView {
  id: string;
  seqNo: string;
  actorType: AuditLog['actorType'];
  actorId: string;
  actorNameMasked: string;
  actorRolesSnapshot: string[];
  occurredAt: string;
  occurredAtShanghai: string;
  actionCode: string;
  resourceType: string;
  resourceId: string;
  projectId: string | null;
  roomId: string | null;
  beforeSnapshot: Record<string, unknown> | null;
  afterSnapshot: Record<string, unknown> | null;
  amountBefore: string | null;
  amountAfter: string | null;
  deltaAmount: string | null;
  requestId: string;
  traceId: string | null;
  idempotencyKey: string | null;
  outcome: AuditLog['outcome'];
  reason: string | null;
  chainScopeKey: string;
}

export interface AuditLogPage {
  items: AuditLogView[];
  total: number;
}

function forbidden(): never {
  throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该项目审计日志');
}

const nullableMoney = (value: { toString(): string } | null): string | null => (value === null ? null : toMoneyStr(value));

const toRecord = (value: Prisma.JsonValue | null): Record<string, unknown> | null =>
  value === null ? null : (value as Record<string, unknown>);

/** 响应投影：只输出已脱敏快照与 Decimal 字符串金额，绝不返回 payloadHash 等内部完整性字段。 */
export function toAuditLogView(row: AuditLog): AuditLogView {
  return {
    id: row.id,
    seqNo: row.seqNo.toString(),
    actorType: row.actorType,
    actorId: row.actorId,
    actorNameMasked: row.actorNameMasked,
    actorRolesSnapshot: [...row.actorRolesSnapshot],
    occurredAt: row.occurredAt.toISOString(),
    occurredAtShanghai: formatShanghaiTimestamp(row.occurredAt),
    actionCode: row.actionCode,
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    projectId: row.projectId,
    roomId: row.roomId,
    beforeSnapshot: toRecord(row.beforeSnapshot),
    afterSnapshot: toRecord(row.afterSnapshot),
    amountBefore: nullableMoney(row.amountBefore),
    amountAfter: nullableMoney(row.amountAfter),
    deltaAmount: nullableMoney(row.deltaAmount),
    requestId: row.requestId,
    traceId: row.traceId,
    idempotencyKey: row.idempotencyKey,
    outcome: row.outcome,
    reason: row.reason,
    chainScopeKey: row.chainScopeKey,
  };
}

@Injectable()
export class AuditQueryService {
  constructor(private readonly prisma: PrismaService) {}

  async list(actor: AuditQueryActor, query: AuditLogListQuery): Promise<AuditLogPage> {
    const where = await this.buildWhere(actor, query);
    const [total, rows] = await Promise.all([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        orderBy: [{ occurredAt: 'desc' }, { seqNo: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
    ]);
    return { total, items: rows.map(toAuditLogView) };
  }

  async detail(actor: AuditQueryActor, auditId: string): Promise<AuditLogView> {
    const row = await this.prisma.auditLog.findUnique({ where: { id: auditId } });
    if (row === null) {
      if (actor.projectScope.mode === 'ASSIGNED_PROJECTS') forbidden();
      throw new DomainHttpException(404, 'AUDIT_NOT_FOUND', '审计日志不存在');
    }
    if (actor.projectScope.mode === 'ASSIGNED_PROJECTS') {
      const projectId = row.projectId;
      if (projectId === null || !actor.projectScope.projectIds.includes(projectId)) forbidden();
    }
    return toAuditLogView(row);
  }

  /** 列表与导出共用同一套项目范围与筛选条件解析。 */
  async buildWhere(actor: AuditQueryActor, query: AuditLogFilters): Promise<Prisma.AuditLogWhereInput> {
    const assigned = actor.projectScope.mode === 'ASSIGNED_PROJECTS';
    const where: Prisma.AuditLogWhereInput = {};
    if (query.projectId !== undefined) {
      if (assigned && !actor.projectScope.projectIds.includes(query.projectId)) forbidden();
      where.projectId = query.projectId;
    } else if (assigned) {
      where.projectId = { in: [...actor.projectScope.projectIds] };
    }
    if (query.roomId !== undefined) {
      const room = await this.prisma.room.findUnique({ where: { id: query.roomId }, select: { projectId: true } });
      if (room === null) forbidden();
      if (assigned && !actor.projectScope.projectIds.includes(room.projectId)) forbidden();
      if (query.projectId !== undefined && query.projectId !== room.projectId) forbidden();
      where.roomId = query.roomId;
    }
    if (query.actorType !== undefined) where.actorType = query.actorType;
    if (query.actorId !== undefined) where.actorId = query.actorId;
    if (query.actionCode !== undefined) where.actionCode = query.actionCode;
    if (query.resourceType !== undefined) where.resourceType = query.resourceType;
    if (query.resourceId !== undefined) where.resourceId = query.resourceId;
    if (query.outcome !== undefined) where.outcome = query.outcome;
    if (query.from !== undefined || query.to !== undefined) {
      where.occurredAt = {};
      if (query.from !== undefined) where.occurredAt.gte = query.from;
      if (query.to !== undefined) where.occurredAt.lte = query.to;
    }
    if (query.minDeltaAmount !== undefined || query.maxDeltaAmount !== undefined) {
      where.deltaAmount = {};
      if (query.minDeltaAmount !== undefined) where.deltaAmount.gte = query.minDeltaAmount;
      if (query.maxDeltaAmount !== undefined) where.deltaAmount.lte = query.maxDeltaAmount;
    }
    return where;
  }
}
