import 'reflect-metadata';
import type { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { DomainHttpException } from '../../src/common/http-envelope';
import {
  assertIdempotentResult,
  assertInternalPermission,
  assertProjectInScope,
  fingerprint,
  loadMeterForWrite,
  updateMeterWithVersion,
} from '../../src/smart-meter/meter-write-support';
import { meterRechargeSchema } from '../../src/smart-meter/smart-meter.schemas';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const METER_ID = '44444444-4444-4444-8444-444444444444';

function internalActor(roles: Array<'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER'>): InternalActorContext {
  return { actorType: 'INTERNAL_STAFF', staffId: 'stf-test', sessionId: 'sess-internal', roles, projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [PROJECT_ID] }, permissions: [] };
}

function expectDomainError(run: () => unknown, status: number, code: string): void {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    expect((error as DomainHttpException).getStatus()).toBe(status);
    expect((error as DomainHttpException).errorCode).toBe(code);
    return;
  }
  throw new Error('预期抛出 DomainHttpException，实际成功');
}

describe('智能电表写通道公共能力（RQ-009 §5.2，无库单测）', () => {
  it('幂等指纹与载荷一致性校验：同键同载荷返回原值，异载荷 409', () => {
    const payload = { kind: 'meter-recharge', meterId: METER_ID, amount: '100.00' };
    const stored = { fingerprint: fingerprint(payload), value: { rechargeId: 'rcg-1' } };
    expect(assertIdempotentResult(stored, fingerprint({ ...payload }))).toEqual({ rechargeId: 'rcg-1' });
    expectDomainError(() => assertIdempotentResult(stored, fingerprint({ ...payload, amount: '200.00' })), 409, 'IDEMPOTENCY_KEY_CONFLICT');
  });

  it('项目数据范围与操作码判定：越权 403，PENDING/DENY fail-closed', () => {
    const actor = internalActor(['FINANCE']);
    expect(assertProjectInScope(actor, PROJECT_ID)).toBeUndefined();
    expect(assertProjectInScope({ projectScope: { mode: 'ALL_PROJECTS', projectIds: [] } }, PROJECT_ID)).toBeUndefined();
    expectDomainError(() => assertProjectInScope(actor, '99999999-9999-4999-8999-999999999999'), 403, 'AUTH_FORBIDDEN');
    expect(assertInternalPermission(actor, 'smart_meter:recharge')).toBeUndefined();
    expectDomainError(() => assertInternalPermission(internalActor(['LEASING']), 'smart_meter:recharge'), 403, 'AUTH_FORBIDDEN');
    expectDomainError(() => assertInternalPermission(internalActor(['BUSINESS_MANAGER']), 'smart_meter:recharge'), 403, 'AUTH_FORBIDDEN');
    expectDomainError(() => assertInternalPermission(actor, 'smart_meter:power_control'), 403, 'AUTH_FORBIDDEN');
  });

  it('电表存在性与 version CAS：缺失 404、版本不符 409、更新竞争 409', async () => {
    const missingTx = { smartMeter: { findUnique: async () => null } } as unknown as Prisma.TransactionClient;
    await expect(loadMeterForWrite(missingTx, METER_ID)).rejects.toMatchObject({ errorCode: 'METER_NOT_FOUND' });

    const meter = { id: METER_ID, version: 2 };
    const foundTx = { smartMeter: { findUnique: async () => ({ ...meter, balanceYuan: '0.00' }) } } as unknown as Prisma.TransactionClient;
    await expect(loadMeterForWrite(foundTx, METER_ID)).resolves.toMatchObject({ id: METER_ID, version: 2 });

    const updateTx = { smartMeter: { updateMany: async () => ({ count: 1 }) } } as unknown as Prisma.TransactionClient;
    await expect(updateMeterWithVersion(updateTx, meter, 2, { balanceYuan: '10.00' })).resolves.toBe(3);
    await expect(updateMeterWithVersion(updateTx, meter, 1, { balanceYuan: '10.00' })).rejects.toMatchObject({ errorCode: 'VERSION_CONFLICT' });
    const racedTx = { smartMeter: { updateMany: async () => ({ count: 0 }) } } as unknown as Prisma.TransactionClient;
    await expect(updateMeterWithVersion(racedTx, meter, 2, { balanceYuan: '10.00' })).rejects.toMatchObject({ errorCode: 'VERSION_CONFLICT' });
  });
});

describe('充值请求校验（RQ-009 §6.2，无库单测）', () => {
  it('接受正金额十进制字符串与渠道，拒绝浮点/负数/超精度/未知字段', () => {
    expect(meterRechargeSchema.parse({ amount: '100.00', channel: 'WECHAT', expectedVersion: 0 })).toEqual({ amount: '100.00', channel: 'WECHAT', expectedVersion: 0 });
    expect(meterRechargeSchema.safeParse({ amount: '0.00', channel: 'WECHAT', expectedVersion: 0 }).success).toBe(true);
    expect(meterRechargeSchema.safeParse({ amount: 100, channel: 'WECHAT', expectedVersion: 0 }).success).toBe(false);
    expect(meterRechargeSchema.safeParse({ amount: '-0.01', channel: 'WECHAT', expectedVersion: 0 }).success).toBe(false);
    expect(meterRechargeSchema.safeParse({ amount: '100.001', channel: 'WECHAT', expectedVersion: 0 }).success).toBe(false);
    expect(meterRechargeSchema.safeParse({ amount: '100.00', channel: '  ', expectedVersion: 0 }).success).toBe(false);
    expect(meterRechargeSchema.safeParse({ amount: '100.00', channel: 'WECHAT', expectedVersion: -1 }).success).toBe(false);
    expect(meterRechargeSchema.safeParse({ amount: '100.00', channel: 'WECHAT', expectedVersion: 1.5 }).success).toBe(false);
    expect(meterRechargeSchema.safeParse({ amount: '100.00', channel: 'WECHAT', expectedVersion: 0, extra: true }).success).toBe(false);
  });
});