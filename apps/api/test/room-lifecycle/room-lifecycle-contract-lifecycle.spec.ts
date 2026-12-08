import { createFixedClock } from '@sgx/domain-rules/clock';
import { maskName } from '@sgx/domain-rules/masking';
import { describe, expect, it } from 'vitest';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { DomainHttpException } from '../../src/common/http-envelope';
import {
  auditActorFields,
  assertOperationAllowed,
  assertProjectVisible,
  nextRenewalContractNo,
  requireInternalActor,
} from '../../src/room-lifecycle/room-lifecycle.contract-lifecycle';
import {
  contractRenewalSchema,
  earlyTerminationSchema,
  roomExchangeSchema,
} from '../../src/room-lifecycle/room-lifecycle.contract.schemas';

const PROJECT_ID = '22222222-2222-4222-8222-222222222194';
const OTHER_PROJECT_ID = '22222222-2222-4222-8222-222222222195';
const ROOM_ID = '44444444-4444-4444-8444-444444444194';
const TARGET_ROOM_ID = '44444444-4444-4444-8444-444444444195';
const STAFF_ID = '11111111-1111-4111-8111-111111111194';

const actor = (overrides: Partial<InternalActorContext> = {}): InternalActorContext => ({
  actorType: 'INTERNAL_STAFF',
  staffId: STAFF_ID,
  sessionId: 'session-194',
  roles: ['LEASING'],
  projectScope: { mode: 'ALL_PROJECTS', projectIds: [] },
  permissions: [],
  ...overrides,
});

async function expectDomainError(action: () => unknown, status: number, errorCode: string): Promise<void> {
  try {
    action();
    expect.unreachable(`预期返回 ${errorCode}，实际成功`);
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    const domainError = error as DomainHttpException;
    expect(domainError.getStatus()).toBe(status);
    expect(domainError.errorCode).toBe(errorCode);
    return;
  }
}

describe('RQ-004 §6.2 续租/换房/提前退租权限与项目范围判定', () => {
  it('LEASING 允许三类操作，FINANCE 与待确认角色 fail-closed 403', () => {
    for (const operationCode of ['contract:renew', 'room:exchange', 'checkout:initiate'] as const) {
      expect(() => assertOperationAllowed(operationCode, actor())).not.toThrow();
      expect(() =>
        assertOperationAllowed(operationCode, actor({ roles: ['FINANCE'] })),
      ).toThrowError(DomainHttpException);
      expect(() =>
        assertOperationAllowed(operationCode, actor({ roles: ['BUSINESS_MANAGER'] })),
      ).toThrowError(DomainHttpException);
      expect(() => assertOperationAllowed(operationCode, actor({ roles: [] }))).toThrowError(DomainHttpException);
    }
  });

  it('未认证 401、跨项目 403、白名单项目放行', async () => {
    await expectDomainError(() => requireInternalActor(undefined), 401, 'AUTH_UNAUTHORIZED');
    expect(() => assertProjectVisible(actor(), PROJECT_ID)).not.toThrow();
    const scoped = actor({ projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [PROJECT_ID] } });
    expect(() => assertProjectVisible(scoped, PROJECT_ID)).not.toThrow();
    await expectDomainError(() => assertProjectVisible(scoped, OTHER_PROJECT_ID), 403, 'AUTH_FORBIDDEN');
  });

  it('审计操作人字段使用统一脱敏工具且不含明文姓名', () => {
    const fields = auditActorFields(actor());
    expect(fields.actorType).toBe('INTERNAL_STAFF');
    expect(fields.actorId).toBe(STAFF_ID);
    expect(fields.actorName).toBe(maskName(STAFF_ID));
    expect(fields.actorRoles).toEqual(['LEASING']);
  });

  it('续租派生合同编号可确定且同血缘递增', () => {
    expect(nextRenewalContractNo('测试-勿用-HT-001', 0)).toBe('测试-勿用-HT-001-R1');
    expect(nextRenewalContractNo('测试-勿用-HT-001', 1)).toBe('测试-勿用-HT-001-R2');
    expect(() => nextRenewalContractNo('测试-勿用-HT-001', -1)).toThrowError('existingChildCount 必须为非负整数');
  });
});

describe('RQ-004 §6.1 续租/换房/提前退租载荷契约', () => {
  it('续租载荷接受可选签约日与改价字段，拒绝未知字段与浮点金额', () => {
    const valid = contractRenewalSchema.parse({ expectedContractVersion: 0, expectedRoomVersion: 3 });
    expect(valid.expectedRoomVersion).toBe(3);
    const withSignDate = contractRenewalSchema.parse({
      signDate: '2026-12-08', newMonthlyRent: '1200.00', newUnitPrice: '16.00',
      expectedContractVersion: 2, expectedRoomVersion: 5,
    });
    expect(withSignDate.signDate).toBe('2026-12-08');
    expect(() => contractRenewalSchema.parse({ expectedContractVersion: 0, expectedRoomVersion: 3, unknown: true })).toThrowError();
    expect(() =>
      contractRenewalSchema.parse({ newMonthlyRent: 1200, expectedContractVersion: 0, expectedRoomVersion: 3 }),
    ).toThrowError();
  });

  it('换房载荷保留必填目标房与三版本号，服务费按十进制字符串校验', () => {
    const valid = roomExchangeSchema.parse({
      targetRoomId: TARGET_ROOM_ID, reasonCategory: 'HOUSE_ISSUE', houseIssueReason: '测试-勿用-房屋问题',
      serviceFee: '0.00', evidenceFileId: ROOM_ID,
      expectedContractVersion: 1, expectedSourceRoomVersion: 2, expectedTargetRoomVersion: 3,
    });
    expect(valid.serviceFee).toBe('0.00');
    expect(valid.targetRoomId).toBe(TARGET_ROOM_ID);
    expect(() =>
      roomExchangeSchema.parse({ targetRoomId: 'not-a-uuid', reasonCategory: 'HOUSE_ISSUE', expectedContractVersion: 1, expectedSourceRoomVersion: 2, expectedTargetRoomVersion: 3 }),
    ).toThrowError();
    expect(() =>
      roomExchangeSchema.parse({ targetRoomId: TARGET_ROOM_ID, reasonCategory: 'HOUSE_ISSUE', serviceFee: '0.001', expectedContractVersion: 1, expectedSourceRoomVersion: 2, expectedTargetRoomVersion: 3 }),
    ).toThrowError();
  });

  it('提前退租载荷要求自然日预计退租日与原因，未知字段拒绝', () => {
    const parsed = earlyTerminationSchema.parse({
      expectedDate: '2026-12-11', reason: '测试-勿用-提前退租', houseIssueReason: '测试-勿用-房屋问题',
      expectedContractVersion: 4, expectedRoomVersion: 7,
    });
    expect(parsed.expectedDate).toBe('2026-12-11');
    expect(() =>
      earlyTerminationSchema.parse({ expectedDate: '2026-13-01', reason: '测试-勿用', expectedContractVersion: 4, expectedRoomVersion: 7 }),
    ).toThrowError();
    expect(() =>
      earlyTerminationSchema.parse({ expectedDate: '2026-12-11', reason: '', expectedContractVersion: 4, expectedRoomVersion: 7 }),
    ).toThrowError();
  });
});

describe('RQ-004 固定业务时钟', () => {
  it('业务时钟固定 2026-12-08（Asia/Shanghai）', () => {
    expect(createFixedClock('2026-12-08').todayIso()).toBe('2026-12-08');
  });
});
