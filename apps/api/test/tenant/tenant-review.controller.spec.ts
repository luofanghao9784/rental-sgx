import { describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import type { AuthenticatedRequest } from '../../src/auth/internal-auth.guard';
import { PROJECT_SCOPE_SOURCE_KEY, REQUIRE_PERMISSION_KEY } from '../../src/auth/rbac.guards';
import { DomainHttpException } from '../../src/common/http-envelope';
import type { TenantReviewAuthorizer } from '../../src/tenant/tenant-review.authorizer';
import { TenantReviewController } from '../../src/tenant/tenant-review.controller';
import type { TenantReviewService } from '../../src/tenant/tenant-review.service';

const TENANT_ID = '0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';
const IDEMPOTENCY_KEY = '测试-勿用-idempotency-key-0001';
const ACTOR: InternalActorContext = {
  actorType: 'INTERNAL_STAFF',
  staffId: 'staff-reviewer-1',
  sessionId: 'session-1',
  roles: ['LEASING'],
  projectScope: { mode: 'ALL_PROJECTS', projectIds: [] },
  permissions: ['tenant:initial_review'],
};
const SERVICE_RESULT = { tenantId: TENANT_ID, stage: 'PENDING_FINAL' as const, version: 1, reviewRecord: { id: 'review-1' } };
const metadataReader = Reflect as unknown as { getMetadata(key: string, target: object): unknown };

function createHarness(options: { authorize?: () => void } = {}) {
  const service = {
    reviewInitial: vi.fn(async () => SERVICE_RESULT),
    reviewFinal: vi.fn(async () => SERVICE_RESULT),
  };
  const authorizer = { assertAllowed: vi.fn(options.authorize ?? (() => undefined)) };
  const controller = new TenantReviewController(
    service as unknown as TenantReviewService,
    authorizer as unknown as TenantReviewAuthorizer,
  );
  return { controller, service, authorizer };
}

function request(options: { idempotencyKey?: string; actor?: InternalActorContext | undefined } = {}): AuthenticatedRequest {
  const headers: Record<string, string> = {};
  if (options.idempotencyKey !== undefined) headers['idempotency-key'] = options.idempotencyKey;
  return { headers, id: 'req-001', actor: options.actor === undefined ? ACTOR : options.actor } as unknown as AuthenticatedRequest;
}

async function captureError(work: Promise<unknown>): Promise<unknown> {
  return work.then(
    () => {
      throw new Error('预期调用失败，但实际成功');
    },
    (error: unknown) => error,
  );
}

describe('TenantReviewController 两级审核 HTTP 装配', () => {
  it('初审路由声明 tenant:initial_review 权限与 TENANT 级项目范围来源', () => {
    expect(metadataReader.getMetadata(REQUIRE_PERMISSION_KEY, TenantReviewController.prototype.reviewInitial)).toEqual(['tenant:initial_review']);
    expect(metadataReader.getMetadata(PROJECT_SCOPE_SOURCE_KEY, TenantReviewController.prototype.reviewInitial)).toEqual([
      { kind: 'TENANT', from: 'params', key: 'tenantId' },
    ]);
  });

  it('终审路由不挂 RBAC 权限（由可注入授权端口 fail-closed），但保留 TENANT 级项目范围来源', () => {
    expect(metadataReader.getMetadata(REQUIRE_PERMISSION_KEY, TenantReviewController.prototype.reviewFinal)).toBeUndefined();
    expect(metadataReader.getMetadata(PROJECT_SCOPE_SOURCE_KEY, TenantReviewController.prototype.reviewFinal)).toEqual([
      { kind: 'TENANT', from: 'params', key: 'tenantId' },
    ]);
  });

  it('初审提取幂等键、解析入参并传递 actor 与 requestId', async () => {
    const { controller, service } = createHarness();
    const result = await controller.reviewInitial(
      request({ idempotencyKey: IDEMPOTENCY_KEY }),
      TENANT_ID,
      { conclusion: 'PASS', opinion: ' 材料齐全 ', expectedVersion: 0 },
    );
    expect(result).toBe(SERVICE_RESULT);
    expect(service.reviewInitial).toHaveBeenCalledTimes(1);
    expect(service.reviewInitial).toHaveBeenCalledWith(
      TENANT_ID,
      { conclusion: 'PASS', opinion: '材料齐全', expectedVersion: 0 },
      IDEMPOTENCY_KEY,
      ACTOR,
      'req-001',
    );
  });

  it('初审缺少 Idempotency-Key → 400 且不调用服务', async () => {
    const { controller, service } = createHarness();
    const error = await captureError(controller.reviewInitial(request(), TENANT_ID, { conclusion: 'PASS', expectedVersion: 0 }));
    expect(error).toMatchObject({ errorCode: 'IDEMPOTENCY_KEY_REQUIRED' });
    expect(service.reviewInitial).not.toHaveBeenCalled();
  });

  it('初审驳回未填写审核意见 → 校验失败且不调用服务', async () => {
    const { controller, service } = createHarness();
    const error = await captureError(
      controller.reviewInitial(request({ idempotencyKey: IDEMPOTENCY_KEY }), TENANT_ID, { conclusion: 'REJECT', expectedVersion: 0 }),
    );
    expect(error).toBeInstanceOf(ZodError);
    expect((error as ZodError).issues[0]?.path).toEqual(['opinion']);
    expect(service.reviewInitial).not.toHaveBeenCalled();
  });

  it('初审拒绝未知字段', async () => {
    const { controller, service } = createHarness();
    const error = await captureError(
      controller.reviewInitial(request({ idempotencyKey: IDEMPOTENCY_KEY }), TENANT_ID, {
        conclusion: 'PASS',
        expectedVersion: 0,
        reviewerId: 'staff-forged',
      }),
    );
    expect(error).toBeInstanceOf(ZodError);
    expect((error as ZodError).issues.some((issue) => issue.code === 'unrecognized_keys')).toBe(true);
    expect(service.reviewInitial).not.toHaveBeenCalled();
  });

  it('终审先校验授权端口，再解析入参并透传 externalRefNo', async () => {
    const calls: string[] = [];
    const { controller, service, authorizer } = createHarness({
      authorize: () => {
        calls.push('authorize');
      },
    });
    service.reviewFinal.mockImplementation(async () => {
      calls.push('service');
      return SERVICE_RESULT;
    });
    const result = await controller.reviewFinal(
      request({ idempotencyKey: IDEMPOTENCY_KEY }),
      TENANT_ID,
      { conclusion: 'PASS', opinion: '复核通过', externalRefNo: ' 建审-2026-001 ', expectedVersion: 1 },
    );
    expect(result).toBe(SERVICE_RESULT);
    expect(calls).toEqual(['authorize', 'service']);
    expect(authorizer.assertAllowed).toHaveBeenCalledWith('tenant:final_review', ACTOR);
    expect(service.reviewFinal).toHaveBeenCalledWith(
      TENANT_ID,
      { conclusion: 'PASS', opinion: '复核通过', externalRefNo: '建审-2026-001', expectedVersion: 1 },
      IDEMPOTENCY_KEY,
      ACTOR,
      'req-001',
    );
  });

  it('终审默认授权判定拒绝时 403 且不调用服务、零写入', async () => {
    const { controller, service } = createHarness({
      authorize: () => {
        throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前角色无权执行该审核操作');
      },
    });
    const error = await captureError(
      controller.reviewFinal(request({ idempotencyKey: IDEMPOTENCY_KEY }), TENANT_ID, {
        conclusion: 'PASS',
        expectedVersion: 1,
      }),
    );
    expect(error).toMatchObject({ errorCode: 'AUTH_FORBIDDEN' });
    expect(service.reviewFinal).not.toHaveBeenCalled();
  });

  it('终审缺少 Idempotency-Key → 400 且不调用服务', async () => {
    const { controller, service } = createHarness();
    const error = await captureError(controller.reviewFinal(request(), TENANT_ID, { conclusion: 'PASS', expectedVersion: 1 }));
    expect(error).toMatchObject({ errorCode: 'IDEMPOTENCY_KEY_REQUIRED' });
    expect(service.reviewFinal).not.toHaveBeenCalled();
  });

  it('终审驳回未填写审核意见 → 校验失败且不调用服务', async () => {
    const { controller, service } = createHarness();
    const error = await captureError(
      controller.reviewFinal(request({ idempotencyKey: IDEMPOTENCY_KEY }), TENANT_ID, { conclusion: 'REJECT', expectedVersion: 1 }),
    );
    expect(error).toBeInstanceOf(ZodError);
    expect((error as ZodError).issues[0]?.path).toEqual(['opinion']);
    expect(service.reviewFinal).not.toHaveBeenCalled();
  });
});
