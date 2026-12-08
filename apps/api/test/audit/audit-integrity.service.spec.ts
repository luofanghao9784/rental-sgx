import Decimal from 'decimal.js';
import { createFixedClock } from '@sgx/domain-rules/clock';
import { describe, expect, it, vi } from 'vitest';
import { AuditIntegrityService } from '../../src/audit/audit-integrity.service';
import { computeAuditPayloadHash, prepareAuditLogRecord, type AuditEventInput } from '../../src/audit/audit-log.writer';
import { DomainHttpException } from '../../src/common/http-envelope';
import { PrismaService } from '../../src/common/prisma.service';

const clock = createFixedClock('2026-12-08');
const rawName = '测试-勿用张三';
const rawPhone = '13800001111';

const baseEvent = (overrides: Partial<AuditEventInput> = {}): AuditEventInput => ({
  actor: { actorType: 'INTERNAL_STAFF', actorId: 'staff-1', actorName: rawName, actorRoles: ['LEASING'] },
  actionCode: 'bill:collect', resourceType: 'BILL', resourceId: 'bill-1', projectId: 'project-1', roomId: 'room-1',
  beforeSnapshot: { tenantName: rawName, contactPhone: rawPhone }, afterSnapshot: { tenantName: rawName, contactPhone: rawPhone },
  money: { amountBefore: '0.00', amountAfter: '1200.00' }, requestId: 'req-1', outcome: 'SUCCESS', ...overrides,
});

type AuditRow = Record<string, unknown> & { id: string; seqNo: bigint };

function makeRow(seqNo: bigint, overrides: Partial<AuditEventInput> = {}): AuditRow {
  const record = prepareAuditLogRecord(baseEvent(overrides), clock.now());
  return {
    id: `audit-${seqNo}`, seqNo, ...record,
    amountBefore: record.amountBefore === null ? null : new Decimal(record.amountBefore.toString()),
    amountAfter: record.amountAfter === null ? null : new Decimal(record.amountAfter.toString()),
    deltaAmount: record.deltaAmount === null ? null : new Decimal(record.deltaAmount.toString()),
    payloadHash: computeAuditPayloadHash(record),
  };
}

async function captureDomainError(execute: () => unknown): Promise<DomainHttpException> {
  try {
    await execute();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    return error as DomainHttpException;
  }
  expect.unreachable('测试-勿用：预期抛出 DomainHttpException');
}

function makeService(rows: AuditRow[]) {
  const findMany = vi.fn(async (_args: { where: Record<string, unknown>; orderBy: Record<string, unknown> }) => rows);
  const create = vi.fn(async (args: { data: Record<string, unknown> }) => ({ id: 'check-1', ...args.data }));
  const update = vi.fn(async () => { throw new Error('测试-勿用：审计日志只追加，禁止 UPDATE'); });
  const deleteFn = vi.fn(async () => { throw new Error('测试-勿用：审计日志只追加，禁止 DELETE'); });
  const prisma = { auditLog: { findMany, update, delete: deleteFn }, auditIntegrityCheck: { create } } as unknown as PrismaService;
  return { service: new AuditIntegrityService(prisma, clock), findMany, create, update, deleteFn };
}

describe('P-03 审计完整性校验（payloadHash 重算、seqNo 空洞与只写校验表）', () => {
  it('seqNo 存在天然空洞时仍判 PASSED，不误报 GAP_DETECTED，并写校验行', async () => {
    const rows = [makeRow(2n), makeRow(5n), makeRow(9n)];
    const { service, create, update, deleteFn } = makeService(rows);
    const result = await service.verifyRange();
    expect(result).toEqual({ checkId: 'check-1', status: 'PASSED', checkedCount: 3, firstBrokenSeqNo: null });
    expect(create).toHaveBeenCalledTimes(1);
    const data = create.mock.calls[0][0].data;
    expect(data.checkedAt).toEqual(clock.now());
    expect(data.chainScopeKey).toBe('ALL');
    expect(data.fromSeqNo).toBe(2n);
    expect(data.toSeqNo).toBe(9n);
    expect(data.checkedCount).toBe(3);
    expect(data.status).toBe('PASSED');
    expect(update).not.toHaveBeenCalled();
    expect(deleteFn).not.toHaveBeenCalled();
  });

  it('payloadHash 被篡改的行判 MISMATCH 并记录首个断裂 seqNo，且绝不 UPDATE 审计日志', async () => {
    const rows = [makeRow(3n), makeRow(4n), makeRow(8n)];
    rows[1] = { ...rows[1], amountAfter: new Decimal('999.00') };
    const { service, create, update, deleteFn } = makeService(rows);
    const result = await service.verifyRange({ chainScopeKey: 'PROJECT:project-1' });
    expect(result.status).toBe('MISMATCH');
    expect(result.checkedCount).toBe(3);
    expect(result.firstBrokenSeqNo).toBe('4');
    const data = create.mock.calls[0][0].data;
    expect(data.status).toBe('MISMATCH');
    expect(data.firstBrokenSeqNo).toBe(4n);
    expect(update).not.toHaveBeenCalled();
    expect(deleteFn).not.toHaveBeenCalled();
  });

  it('按链作用域与 seqNo 范围过滤并把范围写入校验行', async () => {
    const { service, findMany, create } = makeService([makeRow(6n), makeRow(7n)]);
    const result = await service.verifyRange({ chainScopeKey: 'PROJECT:project-1', fromSeqNo: 6n, toSeqNo: 7n });
    expect(result.status).toBe('PASSED');
    const query = findMany.mock.calls[0][0] as { where: Record<string, unknown>; orderBy: Record<string, unknown> };
    expect(query.where.chainScopeKey).toBe('PROJECT:project-1');
    expect(query.where.seqNo).toEqual({ gte: 6n, lte: 7n });
    expect(query.orderBy).toEqual({ seqNo: 'asc' });
    const data = create.mock.calls[0][0].data;
    expect(data.chainScopeKey).toBe('PROJECT:project-1');
    expect(data.fromSeqNo).toBe(6n);
    expect(data.toSeqNo).toBe(7n);
  });

  it('空范围校验判 PASSED 且 checkedCount 为 0', async () => {
    const { service, create } = makeService([]);
    const result = await service.verifyRange();
    expect(result).toEqual({ checkId: 'check-1', status: 'PASSED', checkedCount: 0, firstBrokenSeqNo: null });
    expect(create.mock.calls[0][0].data.fromSeqNo).toBe(0n);
    expect(create.mock.calls[0][0].data.toSeqNo).toBe(0n);
  });

  it('seqNo 范围非法时返回 400 AUDIT_PAYLOAD_INVALID 且不读库', async () => {
    const { service, findMany } = makeService([]);
    const error = await captureDomainError(() => service.verifyRange({ fromSeqNo: -1n }));
    expect(error.getStatus()).toBe(400);
    expect(error.errorCode).toBe('AUDIT_PAYLOAD_INVALID');
    expect(findMany).not.toHaveBeenCalled();
  });
});
