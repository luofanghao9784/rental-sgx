import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CLOCK_PORT, formatShanghaiTimestamp, type ClockPort } from '@sgx/domain-rules/clock';
import { compareMoney, subMoney, toMoneyStr, type DecimalInput } from '@sgx/domain-rules/money';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import {
  auditPayloadInvalid,
  canonicalizeAuditJson,
  sanitizeAuditActorName,
  sanitizeAuditReason,
  sanitizeAuditSnapshot,
} from './audit-sanitizer';

export type AuditTxClient = Prisma.TransactionClient;
export type AuditActorType = 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT' | 'SYSTEM';
export type AuditOutcome = 'SUCCESS' | 'FAILURE';
export type AuditResourceType =
  | 'PROJECT' | 'BUILDING' | 'ROOM' | 'PRICING_RULE' | 'STAFF_ACCOUNT'
  | 'TENANT' | 'COHABITANT' | 'CONTRACT' | 'BILL' | 'COLLECTION'
  | 'CHECKOUT' | 'REPAIR' | 'FILE_ASSET' | 'AUDIT_LOG'
  | 'LANDLORD_PAYABLE' | 'ENTERPRISE_BILL';

export interface AuditActorSnapshot {
  actorType: AuditActorType; actorId: string; actorName: string; actorRoles: readonly string[];
}
export interface AuditMoneyChange {
  amountBefore: DecimalInput; amountAfter: DecimalInput; deltaAmount?: DecimalInput;
}
export interface AuditEventInput {
  actor: AuditActorSnapshot; actionCode: string; resourceType: AuditResourceType; resourceId: string;
  projectId: string | null; roomId?: string | null; beforeSnapshot?: Record<string, unknown> | null;
  afterSnapshot?: Record<string, unknown> | null; money?: AuditMoneyChange | null; requestId: string;
  traceId?: string | null; idempotencyKey?: string | null; outcome: AuditOutcome; reason?: string | null;
}
type AuditPersistenceClient = Pick<AuditTxClient, 'auditLog'>;
export interface AuditLogReceipt {
  id: string; seqNo: string; occurredAt: string; occurredAtShanghai: string; deltaAmount: string | null;
}
/** 校验/脱敏/金额收敛后的记录；金额保持 Decimal 字符串，供落库与 payloadHash 重算共用同一口径。 */
export interface AuditLogRecordPayload {
  actorType: AuditActorType; actorId: string; actorNameMasked: string; actorRolesSnapshot: string[];
  occurredAt: Date; actionCode: string; resourceType: AuditResourceType; resourceId: string;
  projectId: string | null; roomId: string | null;
  beforeSnapshot: Record<string, unknown> | null; afterSnapshot: Record<string, unknown> | null;
  amountBefore: DecimalInput | null; amountAfter: DecimalInput | null; deltaAmount: DecimalInput | null;
  requestId: string; traceId: string | null; idempotencyKey: string | null;
  outcome: AuditOutcome; reason: string | null; chainScopeKey: string;
}

const ACTION_CODE_PATTERN = /^[a-z][a-z0-9_]*(:[a-z][a-z0-9_]*){1,2}$/;
const ACTOR_TYPES: readonly AuditActorType[] = ['INTERNAL_STAFF', 'EXTERNAL_SUBJECT', 'SYSTEM'];
const OUTCOMES: readonly AuditOutcome[] = ['SUCCESS', 'FAILURE'];
export const AUDIT_RESOURCE_TYPES: readonly AuditResourceType[] = [
  'PROJECT', 'BUILDING', 'ROOM', 'PRICING_RULE', 'STAFF_ACCOUNT', 'TENANT', 'COHABITANT',
  'CONTRACT', 'BILL', 'COLLECTION', 'CHECKOUT', 'REPAIR', 'FILE_ASSET', 'AUDIT_LOG',
  'LANDLORD_PAYABLE', 'ENTERPRISE_BILL',
];
/** 仅全局员工/系统事件允许 projectId 为空（P-03 §5.1）。 */
const GLOBAL_RESOURCE_TYPES: readonly AuditResourceType[] = ['STAFF_ACCOUNT', 'AUDIT_LOG'];
const GLOBAL_CHAIN_SCOPE_KEY = 'GLOBAL';

function requireAuditString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw auditPayloadInvalid(field);
  return value;
}

function optionalAuditString(value: unknown, field: string): string | null {
  return value === null || value === undefined ? null : requireAuditString(value, field);
}

function resolveAuditMoneyChange(
  money: AuditMoneyChange | null | undefined,
): Pick<AuditLogRecordPayload, 'amountBefore' | 'amountAfter' | 'deltaAmount'> {
  if (money === null || money === undefined) return { amountBefore: null, amountAfter: null, deltaAmount: null };
  let amountBefore: string;
  let amountAfter: string;
  try {
    amountBefore = toMoneyStr(money.amountBefore);
    amountAfter = toMoneyStr(money.amountAfter);
  } catch {
    throw new DomainHttpException(400, 'AUDIT_AMOUNT_MISMATCH', '审计金额不合法，禁止浮点或非 Decimal 金额');
  }
  const deltaAmount = subMoney(amountAfter, amountBefore);
  if (money.deltaAmount !== null && money.deltaAmount !== undefined) {
    let provided: string;
    try {
      provided = toMoneyStr(money.deltaAmount);
    } catch {
      throw new DomainHttpException(400, 'AUDIT_AMOUNT_MISMATCH', '显式 deltaAmount 不合法');
    }
    if (compareMoney(provided, deltaAmount) !== 0) {
      throw new DomainHttpException(400, 'AUDIT_AMOUNT_MISMATCH', '显式 deltaAmount 与前后金额差不一致', [
        { field: 'money.deltaAmount' },
      ]);
    }
  }
  return { amountBefore, amountAfter, deltaAmount };
}

/** 校验、脱敏并收敛为待落库审计记录（纯函数；occurredAt 只能来自调用方注入的 ClockPort.now()）。 */
export function prepareAuditLogRecord(event: AuditEventInput, occurredAt: Date): AuditLogRecordPayload {
  if (!(occurredAt instanceof Date) || Number.isNaN(occurredAt.getTime())) {
    throw new DomainHttpException(500, 'AUDIT_WRITE_FAILED', '审计时钟异常');
  }
  if (event === null || typeof event !== 'object') throw auditPayloadInvalid('event');
  const actor = event.actor;
  if (actor === null || typeof actor !== 'object') throw auditPayloadInvalid('actor');
  if (!ACTOR_TYPES.includes(actor.actorType)) throw auditPayloadInvalid('actor.actorType');
  const actorId = requireAuditString(actor.actorId, 'actor.actorId');
  if (typeof actor.actorName !== 'string') throw auditPayloadInvalid('actor.actorName');
  if (!Array.isArray(actor.actorRoles) || actor.actorRoles.some((role) => typeof role !== 'string' || role.trim() === '')) {
    throw auditPayloadInvalid('actor.actorRoles');
  }
  const actionCode = requireAuditString(event.actionCode, 'actionCode');
  if (!ACTION_CODE_PATTERN.test(actionCode)) throw auditPayloadInvalid('actionCode');
  if (!AUDIT_RESOURCE_TYPES.includes(event.resourceType)) throw auditPayloadInvalid('resourceType');
  const resourceId = requireAuditString(event.resourceId, 'resourceId');
  const projectId = optionalAuditString(event.projectId, 'projectId');
  if (projectId === null && !GLOBAL_RESOURCE_TYPES.includes(event.resourceType)) {
    throw auditPayloadInvalid('projectId', '项目级审计资源必须提供 projectId');
  }
  const roomId = optionalAuditString(event.roomId, 'roomId');
  const requestId = requireAuditString(event.requestId, 'requestId');
  const traceId = optionalAuditString(event.traceId, 'traceId');
  const idempotencyKey = optionalAuditString(event.idempotencyKey, 'idempotencyKey');
  if (!OUTCOMES.includes(event.outcome)) throw auditPayloadInvalid('outcome');
  return {
    actorType: actor.actorType,
    actorId,
    actorNameMasked: sanitizeAuditActorName({ actorType: actor.actorType, actorName: actor.actorName }),
    actorRolesSnapshot: [...actor.actorRoles],
    occurredAt,
    actionCode,
    resourceType: event.resourceType,
    resourceId,
    projectId,
    roomId,
    beforeSnapshot: sanitizeAuditSnapshot(event.beforeSnapshot),
    afterSnapshot: sanitizeAuditSnapshot(event.afterSnapshot),
    ...resolveAuditMoneyChange(event.money),
    requestId,
    traceId,
    idempotencyKey,
    outcome: event.outcome,
    reason: sanitizeAuditReason(event.reason),
    chainScopeKey: projectId === null ? GLOBAL_CHAIN_SCOPE_KEY : `PROJECT:${projectId}`,
  };
}

/** SHA-256(规范化核心字段)，供写入与校验任务共用；不含 id/seqNo/chain 预留列。 */
export function computeAuditPayloadHash(source: AuditLogRecordPayload): string {
  const canonical = canonicalizeAuditJson({
    actorType: source.actorType,
    actorId: source.actorId,
    actorNameMasked: source.actorNameMasked,
    actorRolesSnapshot: [...source.actorRolesSnapshot],
    occurredAt: source.occurredAt.toISOString(),
    actionCode: source.actionCode,
    resourceType: source.resourceType,
    resourceId: source.resourceId,
    projectId: source.projectId,
    roomId: source.roomId,
    beforeSnapshot: source.beforeSnapshot,
    afterSnapshot: source.afterSnapshot,
    amountBefore: source.amountBefore === null ? null : toMoneyStr(source.amountBefore),
    amountAfter: source.amountAfter === null ? null : toMoneyStr(source.amountAfter),
    deltaAmount: source.deltaAmount === null ? null : toMoneyStr(source.deltaAmount),
    requestId: source.requestId,
    traceId: source.traceId,
    idempotencyKey: source.idempotencyKey,
    outcome: source.outcome,
    reason: source.reason,
    chainScopeKey: source.chainScopeKey,
  });
  return createHash('sha256')['update'](canonical, 'utf8').digest('hex');
}

function auditWriteFailed(): DomainHttpException {
  return new DomainHttpException(500, 'AUDIT_WRITE_FAILED', '审计写入失败，业务事务已回滚');
}

@Injectable()
export class AuditLogWriter {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
  ) {}

  /** 业务写操作：必须传入业务同一 Prisma 事务，审计校验/写入失败将回滚业务。 */
  record(tx: AuditTxClient, event: AuditEventInput): Promise<AuditLogReceipt> {
    return this.persistAuditLog(tx, event);
  }

  /** 单条 INSERT 由数据库保证原子性；失败向上传播，由调用方阻断敏感数据返回。 */
  private async persistAuditLog(client: AuditPersistenceClient, event: AuditEventInput): Promise<AuditLogReceipt> {
    const record = prepareAuditLogRecord(event, this.clock.now());
    const data: Prisma.AuditLogUncheckedCreateInput = {
      ...record,
      amountBefore: record.amountBefore === null ? null : toMoneyStr(record.amountBefore),
      amountAfter: record.amountAfter === null ? null : toMoneyStr(record.amountAfter),
      deltaAmount: record.deltaAmount === null ? null : toMoneyStr(record.deltaAmount),
      beforeSnapshot: record.beforeSnapshot === null ? Prisma.DbNull : (record.beforeSnapshot as Prisma.InputJsonValue),
      afterSnapshot: record.afterSnapshot === null ? Prisma.DbNull : (record.afterSnapshot as Prisma.InputJsonValue),
      payloadHash: computeAuditPayloadHash(record),
    };
    let created: { id: string; seqNo: bigint };
    try {
      created = await client.auditLog.create({ data, select: { id: true, seqNo: true } });
    } catch {
      throw auditWriteFailed();
    }
    return {
      id: created.id,
      seqNo: created.seqNo.toString(),
      occurredAt: record.occurredAt.toISOString(),
      occurredAtShanghai: formatShanghaiTimestamp(record.occurredAt),
      deltaAmount: record.deltaAmount === null ? null : toMoneyStr(record.deltaAmount),
    };
  }

  /** 敏感只读操作：返回数据前同步落库，任一失败均以 500 AUDIT_WRITE_FAILED 阻断响应。 */
  async recordReadAccess(event: AuditEventInput): Promise<AuditLogReceipt> {
    try {
      return await this.persistAuditLog(this.prisma, event);
    } catch (error) {
      if (error instanceof DomainHttpException) throw error;
      throw auditWriteFailed();
    }
  }
}
