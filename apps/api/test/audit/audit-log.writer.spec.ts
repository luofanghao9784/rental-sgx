import { createFixedClock } from '@sgx/domain-rules/clock';
import { maskName, maskPhone } from '@sgx/domain-rules/masking';
import { describe, expect, it, vi } from 'vitest';
import {
  AuditLogWriter, computeAuditPayloadHash, prepareAuditLogRecord, type AuditEventInput, type AuditTxClient,
} from '../../src/audit/audit-log.writer';
import { DomainHttpException } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';

const clock = createFixedClock('2026-12-08');
const occurredAtUtc = '2026-12-07T16:00:00.000Z';
const occurredAtShanghai = '2026-12-08T00:00:00+08:00';
const rawName = '测试-勿用张三';
const rawPhone = '13800001111';

const baseEvent = (overrides: Partial<AuditEventInput> = {}): AuditEventInput => ({
  actor: { actorType: 'INTERNAL_STAFF', actorId: 'staff-1', actorName: rawName, actorRoles: ['LEASING'] },
  actionCode: 'bill:collect', resourceType: 'BILL', resourceId: 'bill-1', projectId: 'project-1', roomId: 'room-1',
  beforeSnapshot: { tenantName: rawName, contactPhone: rawPhone }, afterSnapshot: { tenantName: rawName, contactPhone: rawPhone },
  money: { amountBefore: '0.00', amountAfter: '1200.00' }, requestId: 'req-1', traceId: 'trace-1',
  idempotencyKey: 'idem-key-00000001', outcome: 'SUCCESS', ...overrides,
});

async function captureDomainError(execute: () => unknown): Promise<DomainHttpException> {
  try {
    await execute();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    return error as DomainHttpException;
  }
  expect.unreachable('测试-勿用：预期抛出 DomainHttpException');
}

function makeWriter(createImpl?: (args: { data: Record<string, unknown> }) => Promise<{ id: string; seqNo: bigint }>) {
  const create = vi.fn(createImpl ?? (async () => ({ id: 'audit-1', seqNo: 42n })));
  const fakeTx = { auditLog: { create } } as unknown as AuditTxClient;
  const transaction = vi.fn(async (fn: (tx: AuditTxClient) => Promise<unknown>) => fn(fakeTx));
  const writer = new AuditLogWriter({ $transaction: transaction } as unknown as PrismaService, clock);
  return { writer, create, transaction, fakeTx };
}

describe('P-03 审计写入 SDK 纯逻辑（固定时钟、金额差、脱敏与 payloadHash）', () => {
  it('按注入时钟构建最小字段、脱敏快照并计算非空 payloadHash', async () => {
    const record = prepareAuditLogRecord(baseEvent(), clock.now());
    expect(record.occurredAt.toISOString()).toBe(occurredAtUtc);
    expect(record.actorNameMasked).toBe(maskName(rawName));
    expect(record.beforeSnapshot).toEqual({ tenantName: maskName(rawName), contactPhone: maskPhone(rawPhone) });
    expect(record.afterSnapshot).toEqual({ tenantName: maskName(rawName), contactPhone: maskPhone(rawPhone) });
    expect(record.deltaAmount).toBe('1200.00');
    expect(record.chainScopeKey).toBe('PROJECT:project-1');
    expect(record.traceId).toBe('trace-1');
    expect(record.idempotencyKey).toBe('idem-key-00000001');
    const hash = computeAuditPayloadHash(record);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(computeAuditPayloadHash(record)).toBe(hash);
    const reordered = prepareAuditLogRecord(baseEvent({ beforeSnapshot: { contactPhone: rawPhone, tenantName: rawName } }), clock.now());
    expect(computeAuditPayloadHash(reordered)).toBe(hash);
    const changedAction = prepareAuditLogRecord(baseEvent({ actionCode: 'bill:waive' }), clock.now());
    expect(computeAuditPayloadHash(changedAction)).not.toBe(hash);
    const system = prepareAuditLogRecord(baseEvent({ actor: { actorType: 'SYSTEM', actorId: 'job-1', actorName: '测试-勿用系统任务', actorRoles: [] }, money: null }), clock.now());
    expect(system.actorNameMasked).toBe('SYSTEM_JOB');
  });

  it('金额差覆盖负号、零与 ROUND_HALF_UP 收敛且非金额动作为 null', async () => {
    const reduce = prepareAuditLogRecord(baseEvent({ money: { amountBefore: '120.00', amountAfter: '0.00' } }), clock.now());
    expect(reduce.deltaAmount).toBe('-120.00');
    const unchanged = prepareAuditLogRecord(baseEvent({ money: { amountBefore: '500.00', amountAfter: '500.00' } }), clock.now());
    expect(unchanged.deltaAmount).toBe('0.00');
    const rounded = prepareAuditLogRecord(baseEvent({ money: { amountBefore: '0.00', amountAfter: 1.005 } }), clock.now());
    expect(rounded.amountAfter).toBe('1.01');
    expect(rounded.deltaAmount).toBe('1.01');
    const roundedNegative = prepareAuditLogRecord(baseEvent({ money: { amountBefore: '0.00', amountAfter: -1.005 } }), clock.now());
    expect(roundedNegative.deltaAmount).toBe('-1.01');
    const noMoney = prepareAuditLogRecord(baseEvent({ money: null }), clock.now());
    expect(noMoney.amountBefore).toBeNull();
    expect(noMoney.amountAfter).toBeNull();
    expect(noMoney.deltaAmount).toBeNull();
  });

  it('显式 deltaAmount 不一致或金额非法返回 400 AUDIT_AMOUNT_MISMATCH 且不落库', async () => {
    const mismatched = await captureDomainError(
      () => prepareAuditLogRecord(baseEvent({ money: { amountBefore: '0.00', amountAfter: '1200.00', deltaAmount: '1199.00' } }), clock.now()),
    );
    expect(mismatched.getStatus()).toBe(400);
    expect(mismatched.errorCode).toBe('AUDIT_AMOUNT_MISMATCH');
    const illegal = await captureDomainError(
      () => prepareAuditLogRecord(baseEvent({ money: { amountBefore: '0.00', amountAfter: '测试-勿用-非法金额' } }), clock.now()),
    );
    expect(illegal.errorCode).toBe('AUDIT_AMOUNT_MISMATCH');
    const { writer, create, fakeTx } = makeWriter();
    const mismatchOnWrite = await captureDomainError(
      () => writer.record(fakeTx, baseEvent({ money: { amountBefore: '0.00', amountAfter: '1.00', deltaAmount: '2.00' } })),
    );
    expect(mismatchOnWrite.errorCode).toBe('AUDIT_AMOUNT_MISMATCH');
    expect(create).not.toHaveBeenCalled();
  });

  it('必填项、actionCode 与 resourceType 非法或项目级资源缺 projectId 返回 400 AUDIT_PAYLOAD_INVALID', async () => {
    const invalidEvents: Partial<AuditEventInput>[] = [
      { actionCode: 'Bill:Collect' }, { actionCode: 'bill' }, { requestId: '' }, { resourceId: '' },
      { actor: { actorType: 'INTERNAL_STAFF', actorId: '', actorName: rawName, actorRoles: [] } },
      { projectId: null },
      { resourceType: 'STORE' as AuditEventInput['resourceType'] },
    ];
    for (const overrides of invalidEvents) {
      const error = await captureDomainError(() => prepareAuditLogRecord(baseEvent(overrides), clock.now()));
      expect(error.getStatus()).toBe(400);
      expect(error.errorCode).toBe('AUDIT_PAYLOAD_INVALID');
    }
    const globalStaff = prepareAuditLogRecord(baseEvent({ resourceType: 'STAFF_ACCOUNT', projectId: null, roomId: null, money: null }), clock.now());
    expect(globalStaff.chainScopeKey).toBe('GLOBAL');
  });

  it('快照剥离凭据键并拒绝 reason 内明文敏感数据', async () => {
    const record = prepareAuditLogRecord(
      baseEvent({
        beforeSnapshot: { password: '测试-勿用-secret', profile: { accessToken: '测试-勿用-token', tenantName: rawName }, signedUrl: 'https://测试-勿用' },
        reason: '  手续费减免  ',
      }),
      clock.now(),
    );
    const snapshot = record.beforeSnapshot as Record<string, unknown>;
    expect(Object.keys(snapshot)).toEqual(['profile']);
    expect(Object.keys(snapshot.profile as Record<string, unknown>)).toEqual(['tenantName']);
    expect(record.reason).toBe('手续费减免');
    const rejected = await captureDomainError(() => prepareAuditLogRecord(baseEvent({ reason: '请联系 ' + rawPhone }), clock.now()));
    expect(rejected.getStatus()).toBe(400);
    expect(rejected.errorCode).toBe('AUDIT_SENSITIVE_DATA_REJECTED');
  });
});

describe('AuditLogWriter 同事务写入与敏感读前置落库', () => {
  it('record 复用调用方事务落库并返回 UTC 与 Asia/Shanghai 回执', async () => {
    const { writer, create, transaction, fakeTx } = makeWriter();
    const receipt = await writer.record(fakeTx, baseEvent());
    expect(transaction).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
    const data = create.mock.calls[0][0].data;
    expect(data.actorType).toBe('INTERNAL_STAFF');
    expect(data.actorNameMasked).toBe(maskName(rawName));
    expect(data.occurredAt).toEqual(clock.now());
    expect(data.chainScopeKey).toBe('PROJECT:project-1');
    expect(data.deltaAmount).toBe('1200.00');
    expect(data.payloadHash).toMatch(/^[0-9a-f]{64}$/);
    expect(receipt).toEqual({ id: 'audit-1', seqNo: '42', occurredAt: occurredAtUtc, occurredAtShanghai, deltaAmount: '1200.00' });
  });

  it('record 落库失败包装 500 AUDIT_WRITE_FAILED 以回滚业务事务', async () => {
    const { writer, fakeTx } = makeWriter(async () => { throw new Error('测试-勿用：数据库不可用'); });
    const error = await captureDomainError(() => writer.record(fakeTx, baseEvent()));
    expect(error.getStatus()).toBe(500);
    expect(error.errorCode).toBe('AUDIT_WRITE_FAILED');
  });

  it('recordReadAccess 在返回数据前经 prisma.$transaction 同步落库', async () => {
    const { writer, transaction } = makeWriter();
    const receipt = await writer.recordReadAccess(baseEvent({ actionCode: 'document:view_original', resourceType: 'FILE_ASSET', money: null }));
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(receipt.seqNo).toBe('42');
    expect(receipt.deltaAmount).toBeNull();
  });

  it('recordReadAccess 落库失败返回 500 AUDIT_WRITE_FAILED 阻断数据返回', async () => {
    const { writer } = makeWriter(async () => { throw new Error('测试-勿用：审计表写入被拒绝'); });
    const error = await captureDomainError(() => writer.recordReadAccess(baseEvent()));
    expect(error.getStatus()).toBe(500);
    expect(error.errorCode).toBe('AUDIT_WRITE_FAILED');
  });
});
