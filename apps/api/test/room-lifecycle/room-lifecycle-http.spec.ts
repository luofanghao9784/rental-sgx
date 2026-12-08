import { ZodError } from 'zod';
import { describe, expect, it, vi } from 'vitest';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import type { AuthenticatedRequest } from '../../src/auth/internal-auth.guard';
import { DomainHttpException } from '../../src/common/http-envelope';
import { RoomLifecycleController as Controller } from '../../src/room-lifecycle/room-lifecycle.controller';
import type { RoomLifecycleEarlyTerminationService } from '../../src/room-lifecycle/room-lifecycle.early-termination.service';
import type { RoomLifecycleEarnestService } from '../../src/room-lifecycle/room-lifecycle.earnest.service';
import type { RoomLifecycleExchangeReadService } from '../../src/room-lifecycle/room-lifecycle.exchange-read.service';
import type { RoomLifecycleExchangeService } from '../../src/room-lifecycle/room-lifecycle.exchange.service';
import type { RoomLifecycleRenewalService } from '../../src/room-lifecycle/room-lifecycle.renewal.service';
import type { RoomLifecycleStatusService } from '../../src/room-lifecycle/room-lifecycle.status.service';

const CONTRACT_ID = '77777777-7777-4777-8777-777777777194';
const CHAIN_ID = '99999999-9999-4999-8999-999999999194';
const TARGET_ROOM_ID = '44444444-4444-4444-8444-444444444195';
const VALID_KEY = 'test-勿用-idempotency-194-http';
const ACTOR: InternalActorContext = {
  actorType: 'INTERNAL_STAFF', staffId: '11111111-1111-4111-8111-111111111194', sessionId: 'session-194',
  roles: ['LEASING'], projectScope: { mode: 'ALL_PROJECTS', projectIds: [] }, permissions: [],
};

function fakeRequest(overrides: Record<string, unknown> = {}): AuthenticatedRequest {
  return { id: 'req-1', headers: { 'idempotency-key': VALID_KEY }, actor: ACTOR, ...overrides } as unknown as AuthenticatedRequest;
}

function createController() {
  const renewalService = { renewContract: vi.fn(async () => ({ renewed: true })) };
  const exchangeService = { exchangeContract: vi.fn(async () => ({ chain: true })) };
  const exchangeReadService = { getExchangeChain: vi.fn(async () => ({ chainId: CHAIN_ID })) };
  const earlyTerminationService = { earlyTermination: vi.fn(async () => ({ trigger: true })) };
  const controller = new Controller(
    {} as unknown as RoomLifecycleStatusService,
    {} as unknown as RoomLifecycleEarnestService,
    renewalService as unknown as RoomLifecycleRenewalService,
    exchangeService as unknown as RoomLifecycleExchangeService,
    exchangeReadService as unknown as RoomLifecycleExchangeReadService,
    earlyTerminationService as unknown as RoomLifecycleEarlyTerminationService,
  );
  return { controller, renewalService, exchangeService, exchangeReadService, earlyTerminationService };
}

async function expectHttpError(action: () => Promise<unknown>, status: number, errorCode: string): Promise<void> {
  try {
    await action();
    expect.unreachable('预期返回 ' + errorCode + '，实际成功');
  } catch (error) {
    expect(error).toBeInstanceOf(DomainHttpException);
    expect((error as DomainHttpException).getStatus()).toBe(status);
    expect((error as DomainHttpException).errorCode).toBe(errorCode);
    return;
  }
}

describe('RQ-004 续租/换房/提前退租 HTTP 入口（#194）', () => {
  it('续租路由解析载荷并透传幂等键与请求号', async () => {
    const harness = createController();
    await harness.controller.renewContract(fakeRequest(), CONTRACT_ID, { expectedContractVersion: 3, expectedRoomVersion: 5, signDate: '2026-11-09' });
    expect(harness.renewalService.renewContract).toHaveBeenCalledWith(
      CONTRACT_ID, { expectedContractVersion: 3, expectedRoomVersion: 5, signDate: '2026-11-09' }, VALID_KEY, ACTOR, 'req-1',
    );
  });
  it('续租路由缺幂等键 400、未知字段 ZodError', async () => {
    const harness = createController();
    const req = fakeRequest({ headers: {} });
    await expectHttpError(() => harness.controller.renewContract(req, CONTRACT_ID, { expectedContractVersion: 3, expectedRoomVersion: 5 }), 400, 'IDEMPOTENCY_KEY_REQUIRED');
    await expect(async () => harness.controller.renewContract(fakeRequest(), CONTRACT_ID, { expectedContractVersion: 3, expectedRoomVersion: 5, monthlyRent: 1200 })).rejects.toBeInstanceOf(ZodError);
  });
  it('换房路由解析目标房间与版本并透传', async () => {
    const harness = createController();
    await harness.controller.exchangeContract(fakeRequest(), CONTRACT_ID, {
      targetRoomId: TARGET_ROOM_ID, reasonCategory: 'HOUSE_ISSUE', houseIssueReason: '测试-勿用-房屋漏水',
      expectedContractVersion: 3, expectedSourceRoomVersion: 5, expectedTargetRoomVersion: 1,
    });
    expect(harness.exchangeService.exchangeContract).toHaveBeenCalledWith(
      CONTRACT_ID,
      {
        targetRoomId: TARGET_ROOM_ID, reasonCategory: 'HOUSE_ISSUE', houseIssueReason: '测试-勿用-房屋漏水',
        expectedContractVersion: 3, expectedSourceRoomVersion: 5, expectedTargetRoomVersion: 1,
      },
      VALID_KEY, ACTOR, 'req-1',
    );
  });
  it('换房链只读路由透传链号与操作人，无需幂等键', async () => {
    const harness = createController();
    await harness.controller.getExchangeChain(fakeRequest({ headers: {} }), CHAIN_ID);
    expect(harness.exchangeReadService.getExchangeChain).toHaveBeenCalledWith(CHAIN_ID, ACTOR);
  });
  it('提前退租路由解析起始日与版本并透传', async () => {
    const harness = createController();
    await harness.controller.triggerEarlyTermination(fakeRequest(), CONTRACT_ID, {
      expectedDate: '2026-12-20', reason: '测试-勿用-工作调动提前退租', expectedContractVersion: 3, expectedRoomVersion: 5,
    });
    expect(harness.earlyTerminationService.earlyTermination).toHaveBeenCalledWith(
      CONTRACT_ID,
      { expectedDate: '2026-12-20', reason: '测试-勿用-工作调动提前退租', expectedContractVersion: 3, expectedRoomVersion: 5 },
      VALID_KEY, ACTOR, 'req-1',
    );
  });
  it('提前退租路由过短幂等键 400 IDEMPOTENCY_KEY_TOO_SHORT', async () => {
    const harness = createController();
    const req = fakeRequest({ headers: { 'idempotency-key': 'short-key' } });
    await expectHttpError(
      () => harness.controller.triggerEarlyTermination(req, CONTRACT_ID, { expectedDate: '2026-12-20', reason: '测试-勿用-工作调动提前退租', expectedContractVersion: 3, expectedRoomVersion: 5 }),
      400, 'IDEMPOTENCY_KEY_TOO_SHORT',
    );
  });
});
