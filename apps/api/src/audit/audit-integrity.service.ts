import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { PrismaService } from '../common/prisma.service';
import { auditPayloadInvalid } from './audit-sanitizer';
import {
  computeAuditPayloadHash,
  type AuditActorType,
  type AuditLogRecordPayload,
  type AuditOutcome,
  type AuditResourceType,
} from './audit-log.writer';

export interface AuditIntegrityVerifyRange {
  chainScopeKey?: string | null;
  fromSeqNo?: bigint | number | string | null;
  toSeqNo?: bigint | number | string | null;
}

export interface AuditIntegrityVerifyResult {
  checkId: string;
  status: 'PASSED' | 'MISMATCH';
  checkedCount: number;
  firstBrokenSeqNo: string | null;
}

type StoredAuditLog = Prisma.AuditLogGetPayload<Record<string, never>>;

const ALL_SCOPES = 'ALL';

function parseSeqNo(value: bigint | number | string, field: string): bigint {
  if (typeof value === 'bigint') {
    if (value < 0n) throw auditPayloadInvalid(field);
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) throw auditPayloadInvalid(field);
    return BigInt(value);
  }
  if (!/^\d+$/.test(value.trim())) throw auditPayloadInvalid(field);
  return BigInt(value.trim());
}

function toRecordPayload(row: StoredAuditLog): AuditLogRecordPayload {
  return {
    actorType: row.actorType as AuditActorType,
    actorId: row.actorId,
    actorNameMasked: row.actorNameMasked,
    actorRolesSnapshot: [...row.actorRolesSnapshot],
    occurredAt: row.occurredAt,
    actionCode: row.actionCode,
    resourceType: row.resourceType as AuditResourceType,
    resourceId: row.resourceId,
    projectId: row.projectId,
    roomId: row.roomId,
    beforeSnapshot: (row.beforeSnapshot ?? null) as Record<string, unknown> | null,
    afterSnapshot: (row.afterSnapshot ?? null) as Record<string, unknown> | null,
    amountBefore: row.amountBefore,
    amountAfter: row.amountAfter,
    deltaAmount: row.deltaAmount,
    requestId: row.requestId,
    traceId: row.traceId,
    idempotencyKey: row.idempotencyKey,
    outcome: row.outcome as AuditOutcome,
    reason: row.reason,
    chainScopeKey: row.chainScopeKey,
  };
}

/**
 * 审计完整性校验（P-03 §5.2）：重算 payloadHash 并与落库值比对。
 * 业务回滚/CAS 冲突会天然产生 seqNo 空洞，因此任何空洞都不判 GAP_DETECTED；只写 audit_integrity_checks，绝不改 audit_logs。
 */
@Injectable()
export class AuditIntegrityService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
  ) {}

  async verifyRange(range: AuditIntegrityVerifyRange = {}): Promise<AuditIntegrityVerifyResult> {
    const fromSeqNo = range.fromSeqNo === null || range.fromSeqNo === undefined ? null : parseSeqNo(range.fromSeqNo, 'fromSeqNo');
    const toSeqNo = range.toSeqNo === null || range.toSeqNo === undefined ? null : parseSeqNo(range.toSeqNo, 'toSeqNo');
    if (fromSeqNo !== null && toSeqNo !== null && fromSeqNo > toSeqNo) throw auditPayloadInvalid('seqNoRange');
    const chainScopeKey = range.chainScopeKey === null || range.chainScopeKey === undefined || range.chainScopeKey.trim() === ''
      ? null
      : range.chainScopeKey.trim();
    const where: Prisma.AuditLogWhereInput = {};
    if (chainScopeKey !== null) where.chainScopeKey = chainScopeKey;
    if (fromSeqNo !== null || toSeqNo !== null) {
      where.seqNo = { ...(fromSeqNo !== null ? { gte: fromSeqNo } : {}), ...(toSeqNo !== null ? { lte: toSeqNo } : {}) };
    }
    const rows = await this.prisma.auditLog.findMany({ where, orderBy: { seqNo: 'asc' } });
    let firstBrokenSeqNo: bigint | null = null;
    for (const row of rows) {
      if (computeAuditPayloadHash(toRecordPayload(row)) !== row.payloadHash) {
        firstBrokenSeqNo = row.seqNo;
        break;
      }
    }
    const status = firstBrokenSeqNo === null ? 'PASSED' : 'MISMATCH';
    const created = await this.prisma.auditIntegrityCheck.create({
      data: {
        checkedAt: this.clock.now(),
        chainScopeKey: chainScopeKey ?? ALL_SCOPES,
        fromSeqNo: fromSeqNo ?? rows[0]?.seqNo ?? 0n,
        toSeqNo: toSeqNo ?? rows[rows.length - 1]?.seqNo ?? 0n,
        checkedCount: rows.length,
        status,
        firstBrokenSeqNo,
        batchSealHash: null,
        details: Prisma.DbNull,
      },
      select: { id: true },
    });
    return {
      checkId: created.id,
      status,
      checkedCount: rows.length,
      firstBrokenSeqNo: firstBrokenSeqNo === null ? null : firstBrokenSeqNo.toString(),
    };
  }
}
