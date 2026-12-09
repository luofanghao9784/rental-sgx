import { randomUUID } from 'node:crypto';
import type { InternalRoleCode, TenantQualificationStage } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import type { InternalActorContext } from '../../src/auth/auth.constants';
import { DomainHttpException } from '../../src/common/http-envelope';
import { TenantReviewAuthorizer } from '../../src/tenant/tenant-review.authorizer';
import { evaluatePermission } from '../../src/auth/permission-matrix';
import {
  REVIEW_OPINION_MAX_LENGTH,
  assertReviewOpinion,
  assertReviewOrder,
  nextTenantStage,
  type ReviewConclusion,
  type TenantReviewStage,
} from '../../src/tenant/tenant-review.rules';
import { tenantFinalReviewSchema, tenantInitialReviewSchema } from '../../src/tenant/tenant-review.schemas';

const ACTOR_BASE = {
  actorType: 'INTERNAL_STAFF' as const,
  staffId: randomUUID(),
  sessionId: randomUUID(),
  projectScope: { mode: 'ASSIGNED_PROJECTS' as const, projectIds: [] as string[] },
  permissions: [] as string[],
};

function actor(roles: InternalRoleCode[]): InternalActorContext {
  return { ...ACTOR_BASE, roles };
}

function catchDomain(fn: () => unknown): DomainHttpException {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainHttpException) return error;
    throw error;
  }
  throw new Error('预期抛出 DomainHttpException，但未抛出');
}

function catchZod(fn: () => unknown): ZodError {
  try {
    fn();
  } catch (error) {
    if (error instanceof ZodError) return error;
    throw error;
  }
  throw new Error('预期抛出 ZodError，但未抛出');
}

const ALL_STAGES: TenantQualificationStage[] = ['PENDING_INITIAL', 'PENDING_FINAL', 'APPROVED', 'REJECTED'];
const REVIEW_STAGES: TenantReviewStage[] = ['INITIAL', 'FINAL'];
const CONCLUSIONS: ReviewConclusion[] = ['PASS', 'REJECT'];

describe('RQ-005 两级审核状态机（纯规则，TDD 先失败）', () => {
  it('只允许四条合法迁移，其余 12 种组合全部返回 null（§5.3 严格顺序）', () => {
    expect(nextTenantStage('PENDING_INITIAL', 'INITIAL', 'PASS')).toBe('PENDING_FINAL');
    expect(nextTenantStage('PENDING_INITIAL', 'INITIAL', 'REJECT')).toBe('REJECTED');
    expect(nextTenantStage('PENDING_FINAL', 'FINAL', 'PASS')).toBe('APPROVED');
    expect(nextTenantStage('PENDING_FINAL', 'FINAL', 'REJECT')).toBe('REJECTED');

    let invalidCount = 0;
    for (const currentStage of ALL_STAGES) {
      for (const reviewStage of REVIEW_STAGES) {
        for (const conclusion of CONCLUSIONS) {
          const expected =
            (currentStage === 'PENDING_INITIAL' && reviewStage === 'INITIAL') ||
            (currentStage === 'PENDING_FINAL' && reviewStage === 'FINAL');
          if (!expected) {
            invalidCount += 1;
            expect(nextTenantStage(currentStage, reviewStage, conclusion)).toBeNull();
          }
        }
      }
    }
    expect(invalidCount).toBe(12);
  });

  it('顺序非法统一抛 409 REVIEW_ORDER_INVALID，合法顺序不抛', () => {
    const illegal: Array<[TenantQualificationStage, TenantReviewStage]> = [
      ['PENDING_FINAL', 'INITIAL'],
      ['PENDING_INITIAL', 'FINAL'],
      ['APPROVED', 'INITIAL'],
      ['APPROVED', 'FINAL'],
      ['REJECTED', 'INITIAL'],
      ['REJECTED', 'FINAL'],
    ];
    for (const [currentStage, reviewStage] of illegal) {
      const error = catchDomain(() => assertReviewOrder(currentStage, reviewStage));
      expect(error.getStatus()).toBe(409);
      expect(error.errorCode).toBe('REVIEW_ORDER_INVALID');
    }
    expect(() => assertReviewOrder('PENDING_INITIAL', 'INITIAL')).not.toThrow();
    expect(() => assertReviewOrder('PENDING_FINAL', 'FINAL')).not.toThrow();
  });

  it('驳回必须填写审核意见：空白/缺失 400 VALIDATION_ERROR，PASS 可省略，超长 400', () => {
    expect(assertReviewOpinion('FINAL', 'REJECT', '  测试-勿用-材料不全  ')).toBe('测试-勿用-材料不全');
    expect(assertReviewOpinion('INITIAL', 'PASS', undefined)).toBe('');
    expect(assertReviewOpinion('INITIAL', 'PASS', '  测试-勿用-通过  ')).toBe('测试-勿用-通过');

    for (const opinion of [undefined, '', '   ']) {
      const error = catchDomain(() => assertReviewOpinion('FINAL', 'REJECT', opinion));
      expect(error.getStatus()).toBe(400);
      expect(error.errorCode).toBe('VALIDATION_ERROR');
    }
    const tooLong = catchDomain(() => assertReviewOpinion('INITIAL', 'REJECT', '测'.repeat(REVIEW_OPINION_MAX_LENGTH + 1)));
    expect(tooLong.getStatus()).toBe(400);
    expect(tooLong.errorCode).toBe('VALIDATION_ERROR');
  });
});

describe('RQ-005 审核请求契约（zod，§6.1）', () => {
  it('初审 PASS 允许省略意见，并返回规范化后的载荷', () => {
    expect(tenantInitialReviewSchema.parse({ conclusion: 'PASS', expectedVersion: 0 })).toEqual({ conclusion: 'PASS', expectedVersion: 0 });
    expect(tenantInitialReviewSchema.parse({ conclusion: 'PASS', opinion: '  测试-勿用-初审通过  ', expectedVersion: 2 })).toEqual({
      conclusion: 'PASS', opinion: '测试-勿用-初审通过', expectedVersion: 2,
    });
  });

  it('终审 PASS 接受 externalRefNo，且拒绝未知字段（strict）', () => {
    expect(tenantFinalReviewSchema.parse({ conclusion: 'PASS', expectedVersion: 1, externalRefNo: '测试-勿用-EXT-001' })).toEqual({
      conclusion: 'PASS', expectedVersion: 1, externalRefNo: '测试-勿用-EXT-001',
    });
    const error = catchZod(() => tenantFinalReviewSchema.parse({ conclusion: 'PASS', expectedVersion: 1, tenantId: randomUUID() }));
    expect(error.issues.length).toBeGreaterThan(0);
    expect(error.issues.every((issue) => issue.code === 'unrecognized_keys')).toBe(true);
  });

  it('终审 REJECT 必须带非空意见，否则 zod 断言失败并给出业务提示', () => {
    for (const opinion of [undefined, '', '   ']) {
      const error = catchZod(() => tenantFinalReviewSchema.parse({ conclusion: 'REJECT', opinion, expectedVersion: 1 }));
      expect(error.issues.some((issue) => issue.path.join('.') === 'opinion' && issue.message.includes('驳回必须填写审核意见'))).toBe(true);
    }
    expect(tenantFinalReviewSchema.parse({ conclusion: 'REJECT', opinion: '测试-勿用-终审驳回', expectedVersion: 1 })).toEqual({
      conclusion: 'REJECT', opinion: '测试-勿用-终审驳回', expectedVersion: 1,
    });
  });

  it('expectedVersion 必须是非负整数，externalRefNo 最长 64 字符', () => {
    for (const expectedVersion of [-1, 1.5, '1' as unknown as number]) {
      expect(catchZod(() => tenantInitialReviewSchema.parse({ conclusion: 'PASS', expectedVersion })).issues.length).toBeGreaterThan(0);
    }
    const error = catchZod(() => tenantFinalReviewSchema.parse({ conclusion: 'PASS', expectedVersion: 0, externalRefNo: '测试-勿用-' + 'X'.repeat(60) }));
    expect(error.issues.some((issue) => issue.path.join('.') === 'externalRefNo')).toBe(true);
  });
});

describe('RQ-005 审核权限定位（§3.2 / 拍板点①：默认矩阵 fail-closed）', () => {
  const authorizer = new TenantReviewAuthorizer();

  it('初审沿用已签字矩阵：仅 LEASING ALLOW，其余内部角色与多角色/空角色 403', () => {
    expect(() => authorizer.assertAllowed('tenant:initial_review', actor(['LEASING']))).not.toThrow();
    for (const role of ['FINANCE', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER'] as InternalRoleCode[]) {
      const error = catchDomain(() => authorizer.assertAllowed('tenant:initial_review', actor([role])));
      expect(error.getStatus()).toBe(403);
      expect(error.errorCode).toBe('AUTH_FORBIDDEN');
    }
    const multiRole = catchDomain(() => authorizer.assertAllowed('tenant:initial_review', actor(['LEASING', 'FINANCE'])));
    expect(multiRole.getStatus()).toBe(403);
    const emptyRole = catchDomain(() => authorizer.assertAllowed('tenant:initial_review', actor([])));
    expect(emptyRole.getStatus()).toBe(403);
  });

  it('终审矩阵四角色全 PENDING（TBD-RQ005-01 未拍板）：默认实现一律 403，不写死角色', () => {
    expect(evaluatePermission('tenant:final_review', ['LEASING'])).toBe('PENDING');
    expect(evaluatePermission('tenant:final_review', ['FINANCE'])).toBe('PENDING');
    expect(evaluatePermission('tenant:final_review', ['BUSINESS_MANAGER'])).toBe('PENDING');
    expect(evaluatePermission('tenant:final_review', ['REGIONAL_MANAGER'])).toBe('PENDING');
    for (const role of ['LEASING', 'FINANCE', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER'] as InternalRoleCode[]) {
      const error = catchDomain(() => authorizer.assertAllowed('tenant:final_review', actor([role])));
      expect(error.getStatus()).toBe(403);
      expect(error.errorCode).toBe('AUTH_FORBIDDEN');
    }
  });

  it('未认证（actor 缺失）返回 401 AUTH_UNAUTHORIZED', () => {
    const error = catchDomain(() => authorizer.assertAllowed('tenant:initial_review', undefined));
    expect(error.getStatus()).toBe(401);
    expect(error.errorCode).toBe('AUTH_UNAUTHORIZED');
  });
});
