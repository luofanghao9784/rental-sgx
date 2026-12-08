import { describe, expect, it } from 'vitest';
import { RoomLifecycleError } from '@sgx/domain-rules/room-lifecycle';
import { RUNTIME_PERMISSION_MATRIX } from '../../src/auth/permission-matrix';
import { DomainHttpException } from '../../src/common/http-envelope';
import {
  HANDOVER_ERROR_STATUS,
  ROOM_LIFECYCLE_ERROR_STATUS,
  roomLifecycleHttpError,
  throwRoomLifecycleException,
} from '../../src/room-lifecycle/room-lifecycle.errors';
import {
  ROOM_LIFECYCLE_OPERATION_CODES,
  TBD_ROOM_LIFECYCLE_PERMISSION_MATRIX,
  evaluateTbdRoomLifecyclePermission,
} from '../../src/room-lifecycle/room-lifecycle.permissions';
import {
  earnestDepositSchema,
  moveInHandoverSchema,
  settleEarnestDepositSchema,
  statusTransitionSchema,
} from '../../src/room-lifecycle/room-lifecycle.schemas';

// RQ-004 §3.2 六个新操作码（LEASING 允许 / FINANCE 拒绝 / BM·RM 待确认，均为项目范围写）。
const EXPECTED_OPERATION_CODES = [
  'room:status_transition',
  'earnest:manage',
  'handover:sign',
  'contract:renew',
  'room:exchange',
  'checkout:initiate',
];

function expectDomainError(action: () => unknown, status: number, errorCode: string): DomainHttpException {
  try {
    action();
    expect.unreachable(`Expected DomainHttpException(${status}, ${errorCode})`);
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    const caught = error as DomainHttpException;
    expect(caught.getStatus()).toBe(status);
    expect(caught.errorCode).toBe(errorCode);
    return caught;
  }
  return undefined as never;
}

describe('RQ-004 房态权限待签字扩展层（分表维护，不并入 P-01 已签字 22 行）', () => {
  it('6 行扩展操作码、单元格与项目范围标记与 Spec §3.2 一致', () => {
    expect(TBD_ROOM_LIFECYCLE_PERMISSION_MATRIX).toHaveLength(6);
    expect(TBD_ROOM_LIFECYCLE_PERMISSION_MATRIX.map((entry) => entry.operationCode)).toEqual(EXPECTED_OPERATION_CODES);
    expect(ROOM_LIFECYCLE_OPERATION_CODES).toEqual(EXPECTED_OPERATION_CODES);
    for (const entry of TBD_ROOM_LIFECYCLE_PERMISSION_MATRIX) {
      expect(entry.domainIssue).toMatch(/^#/);
      expect(entry.requiresProjectScope).toBe(true);
      expect(entry.decisions).toEqual({
        LEASING: 'ALLOW',
        FINANCE: 'DENY',
        BUSINESS_MANAGER: 'PENDING',
        REGIONAL_MANAGER: 'PENDING',
      });
    }
  });

  it('运行时判定：LEASING 允许、FINANCE 拒绝、BM/RM 待确认、未知码与多角色 fail-closed', () => {
    for (const code of ROOM_LIFECYCLE_OPERATION_CODES) {
      expect(evaluateTbdRoomLifecyclePermission(code, ['LEASING'])).toBe('ALLOW');
      expect(evaluateTbdRoomLifecyclePermission(code, ['FINANCE'])).toBe('DENY');
      expect(evaluateTbdRoomLifecyclePermission(code, ['BUSINESS_MANAGER'])).toBe('PENDING');
      expect(evaluateTbdRoomLifecyclePermission(code, ['REGIONAL_MANAGER'])).toBe('PENDING');
      expect(evaluateTbdRoomLifecyclePermission(code, [])).toBe('PENDING');
      // TBD-AUTH-02 未拍板前多角色一律 PENDING（fail-closed），不得按并集放行。
      expect(evaluateTbdRoomLifecyclePermission(code, ['LEASING', 'FINANCE'])).toBe('PENDING');
    }
    // 已签字矩阵操作码不属于本扩展层，避免越权放行。
    expect(evaluateTbdRoomLifecyclePermission('room:read', ['LEASING'])).toBe('PENDING');
    expect(RUNTIME_PERMISSION_MATRIX).toHaveLength(28);
    const runtimeCodes: readonly string[] = RUNTIME_PERMISSION_MATRIX.map((entry) => entry.operationCode);
    for (const code of EXPECTED_OPERATION_CODES) {
      expect(runtimeCodes.includes(code)).toBe(false);
    }
  });
});

describe('RQ-004 §6.2 领域错误码 → HTTP 状态映射', () => {
  it('11 个领域错误码全部映射为 400/409，关键语义与 Spec 一致', () => {
    expect(Object.keys(ROOM_LIFECYCLE_ERROR_STATUS)).toHaveLength(11);
    for (const status of Object.values(ROOM_LIFECYCLE_ERROR_STATUS)) {
      expect([400, 409]).toContain(status);
    }
    expect(ROOM_LIFECYCLE_ERROR_STATUS.ROOM_STATUS_TRANSITION_INVALID).toBe(409);
    expect(ROOM_LIFECYCLE_ERROR_STATUS.DEPOSIT_ALREADY_PAID).toBe(409);
    expect(ROOM_LIFECYCLE_ERROR_STATUS.DEPOSIT_OFFSET_MODE_REQUIRED).toBe(400);
    expect(ROOM_LIFECYCLE_ERROR_STATUS.DEPOSIT_ALREADY_OFFSET).toBe(409);
    expect(ROOM_LIFECYCLE_ERROR_STATUS.EXCHANGE_REASON_REQUIRED).toBe(400);
    expect(ROOM_LIFECYCLE_ERROR_STATUS.EXCHANGE_NOT_ALLOWED).toBe(409);
    expect(HANDOVER_ERROR_STATUS).toEqual({
      HANDOVER_LIST_EMPTY: 400,
      METER_READING_REQUIRED: 400,
      HANDOVER_ALREADY_SIGNED: 409,
    });
  });

  it('领域异常转换为统一响应异常并保留错误码/文案/状态', () => {
    expectDomainError(
      () => throwRoomLifecycleException(new RoomLifecycleError('DEPOSIT_ALREADY_PAID', '当前房间已存在有效留房定金')),
      409,
      'DEPOSIT_ALREADY_PAID',
    );
    const converted = expectDomainError(
      () => throwRoomLifecycleException(new RoomLifecycleError('EXCHANGE_FEE_MUST_BE_ZERO', '换房服务费恒为 0.00')),
      400,
      'EXCHANGE_FEE_MUST_BE_ZERO',
    );
    expect(converted.message).toBe('换房服务费恒为 0.00');
  });

  it('已是统一响应异常或未知异常时原样抛出，不改变既有语义', () => {
    const existing = new DomainHttpException(403, 'AUTH_FORBIDDEN', '跨项目禁止访问');
    expectDomainError(() => throwRoomLifecycleException(existing), 403, 'AUTH_FORBIDDEN');
    const unknown = new Error('数据库连接失败');
    expect(() => throwRoomLifecycleException(unknown)).toThrow(unknown);
    expectDomainError(() => { throw roomLifecycleHttpError('METER_READING_REQUIRED', '电表初始读数缺失'); }, 400, 'METER_READING_REQUIRED');
    expectDomainError(() => { throw roomLifecycleHttpError('HANDOVER_ALREADY_SIGNED', '交接单已签署'); }, 409, 'HANDOVER_ALREADY_SIGNED');
  });
});

describe('RQ-004 §6.1 写接口载荷契约（金额/日期一律字符串，严格拒绝未知字段）', () => {
  it('房态流转：合法载荷通过，非法事件/缺 expectedVersion/未知字段被拒', () => {
    expect(statusTransitionSchema.parse({ eventType: 'CHECK_IN', reason: '签约入住', contractId: '11111111-1111-4111-8111-111111111111', expectedVersion: 3 })).toEqual({
      eventType: 'CHECK_IN',
      reason: '签约入住',
      contractId: '11111111-1111-4111-8111-111111111111',
      expectedVersion: 3,
    });
    expect(statusTransitionSchema.safeParse({ eventType: 'PREPARE_READY', reason: '配齐', expectedVersion: 0 }).success).toBe(true);
    expect(statusTransitionSchema.safeParse({ eventType: 'FLY_AWAY', reason: '非法事件', expectedVersion: 0 }).success).toBe(false);
    expect(statusTransitionSchema.safeParse({ eventType: 'CHECK_IN', reason: '缺版本' }).success).toBe(false);
    expect(statusTransitionSchema.safeParse({ eventType: 'CHECK_IN', reason: '未知字段', expectedVersion: 0, actorId: 'x' }).success).toBe(false);
    expect(statusTransitionSchema.safeParse({ eventType: 'CHECK_IN', reason: '', expectedVersion: 0 }).success).toBe(false);
  });

  it('收定金：金额为十进制字符串且可省略（默认 500.00），拒绝 JSON number', () => {
    expect(earnestDepositSchema.parse({ tenantId: '22222222-2222-4222-8222-222222222222' })).toEqual({ tenantId: '22222222-2222-4222-8222-222222222222' });
    expect(earnestDepositSchema.safeParse({ tenantId: '22222222-2222-4222-8222-222222222222', amount: '500.00', remark: '测试-勿用 定金' }).success).toBe(true);
    expect(earnestDepositSchema.safeParse({ tenantId: '22222222-2222-4222-8222-222222222222', amount: 500 }).success).toBe(false);
    expect(earnestDepositSchema.safeParse({ tenantId: 'not-a-uuid' }).success).toBe(false);
    expect(earnestDepositSchema.safeParse({ tenantId: '22222222-2222-4222-8222-222222222222', amount: '500.001' }).success).toBe(false);
  });

  it('定金处理：REFUND/FORFEIT/OFFSET 三动作与 offsetMode 组合校验', () => {
    expect(settleEarnestDepositSchema.safeParse({ action: 'REFUND', reason: '租客反悔', expectedVersion: 1 }).success).toBe(true);
    expect(settleEarnestDepositSchema.safeParse({ action: 'FORFEIT', reason: '租客反悔', expectedVersion: 1 }).success).toBe(true);
    const offset = settleEarnestDepositSchema.parse({ action: 'OFFSET', offsetMode: 'RENT', contractId: '33333333-3333-4333-8333-333333333333', reason: '签约抵扣', expectedVersion: 2 });
    expect(offset.action).toBe('OFFSET');
    expect(offset.offsetMode).toBe('RENT');
    expect(settleEarnestDepositSchema.safeParse({ action: 'REFUND', reason: '', expectedVersion: 1 }).success).toBe(false);
    expect(settleEarnestDepositSchema.safeParse({ action: 'CANCEL', reason: '非法动作', expectedVersion: 1 }).success).toBe(false);
    expect(settleEarnestDepositSchema.safeParse({ action: 'OFFSET', offsetMode: 'OTHER', reason: '非法方向', expectedVersion: 1 }).success).toBe(false);
  });

  it('入住交接单：电表读数与日期为字符串、明细逐项校验、未知字段被拒', () => {
    const valid = moveInHandoverSchema.parse({
      signedDate: '2026-12-08',
      meterReading: '12345.60',
      items: [{ sourceItemId: '44444444-4444-4444-8444-444444444444', condition: 'INTACT' }],
      lockRemark: '门锁下发失败带备注签署',
      attachmentFileId: '55555555-5555-4555-8555-555555555555',
      expectedRoomVersion: 7,
    });
    expect(valid.meterReading).toBe('12345.60');
    expect(valid.items).toHaveLength(1);
    expect(moveInHandoverSchema.safeParse({ signedDate: '2026-12-08', meterReading: 12345.6, items: [], expectedRoomVersion: 0 }).success).toBe(false);
    expect(moveInHandoverSchema.safeParse({ signedDate: '2026-02-30', meterReading: '1.00', items: [], expectedRoomVersion: 0 }).success).toBe(false);
    expect(moveInHandoverSchema.safeParse({ signedDate: '2026-12-08', meterReading: '1.00', items: [{ sourceItemId: '44444444-4444-4444-8444-444444444444', condition: 'BROKEN' }], expectedRoomVersion: 0 }).success).toBe(false);
    expect(moveInHandoverSchema.safeParse({ signedDate: '2026-12-08', meterReading: '1.00', items: [], expectedRoomVersion: 0, unknown: true }).success).toBe(false);
  });
});