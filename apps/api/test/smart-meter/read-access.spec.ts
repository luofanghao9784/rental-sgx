import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { DomainHttpException } from '../../src/common/http-envelope';
import type { UnifiedActorContext } from '../../src/external-auth/external-auth.constants';
import { assertMeterReadAccess, classifyMeterReader } from '../../src/smart-meter/smart-meter-read.service';
import type { MeterTenantRoomAccessPort, MeterTenantRoomAccessQuery } from '../../src/smart-meter/tenant-room-access.port';

const PROJECT_ID = '11111111-1111-4111-8111-111111111111';
const ROOM_ID = '22222222-2222-4222-8222-222222222222';
const TENANT_ID = '33333333-3333-4333-8333-333333333333';

function internalActor(roles: Array<'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER'>): UnifiedActorContext {
  return {
    actorType: 'INTERNAL_STAFF',
    actorId: 'stf-test',
    sessionId: 'sess-internal',
    roles,
    projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [PROJECT_ID] },
    permissions: [],
  };
}

function externalActor(subjectType: 'TENANT' | 'CLIENT_READONLY', tenantProfileId?: string): UnifiedActorContext {
  return {
    actorType: 'EXTERNAL_SUBJECT',
    actorId: 'ext-test',
    sessionId: 'sess-external',
    roles: [subjectType],
    projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [PROJECT_ID] },
    permissions: [],
    externalSubjectType: subjectType,
    tenantProfileId,
  };
}

function portWithDecision(allowed: boolean, seen: MeterTenantRoomAccessQuery[] = []): MeterTenantRoomAccessPort {
  return {
    async canAccessTenantRoom(query: MeterTenantRoomAccessQuery): Promise<boolean> {
      seen.push(query);
      return allowed;
    },
  };
}

async function expectForbidden(run: () => Promise<void>, message: string): Promise<void> {
  await run().then(
    () => { throw new Error('预期抛出 403 DomainHttpException，实际通过'); },
    (error: unknown) => {
      expect(error).toBeInstanceOf(DomainHttpException);
      const domainError = error as DomainHttpException;
      expect(domainError.getStatus()).toBe(403);
      expect(domainError.errorCode).toBe('AUTH_FORBIDDEN');
      expect(domainError.message).toBe(message);
    },
  );
}

const QUERY = { projectId: PROJECT_ID, roomId: ROOM_ID };
const TENANT_FORBIDDEN_MESSAGE = '当前账号无权读取该房间的智能电表';

describe('智能电表读权限分类与判定（RQ-009 §3.2/§6.2，无库单测）', () => {
  it('主体分类与读权限矩阵一致：内部 LEASING/FINANCE ALLOW，BM/RM PENDING 拒绝，外部租客仅本人房', async () => {
    expect(classifyMeterReader(undefined)).toBeNull();
    expect(classifyMeterReader(internalActor(['FINANCE']))).toBe('INTERNAL');
    expect(classifyMeterReader(externalActor('CLIENT_READONLY'))).toBe('CLIENT_READONLY');
    expect(classifyMeterReader(externalActor('TENANT', TENANT_ID))).toBe('TENANT');

    await expect(assertMeterReadAccess(internalActor(['FINANCE']), QUERY, portWithDecision(false))).resolves.toBeUndefined();
    await expect(assertMeterReadAccess(internalActor(['LEASING']), QUERY, portWithDecision(false))).resolves.toBeUndefined();
    await expectForbidden(
      () => assertMeterReadAccess(internalActor(['BUSINESS_MANAGER']), QUERY, portWithDecision(true)),
      '当前账号无权读取智能电表',
    );
    await expectForbidden(
      () => assertMeterReadAccess(internalActor(['REGIONAL_MANAGER']), QUERY, portWithDecision(true)),
      '当前账号无权读取智能电表',
    );
    await expect(assertMeterReadAccess(externalActor('CLIENT_READONLY'), QUERY, portWithDecision(false))).resolves.toBeUndefined();
    await expectForbidden(
      () => assertMeterReadAccess({ ...internalActor(['FINANCE']), projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [] } }, QUERY, portWithDecision(true)),
      '当前账号无权访问该项目资源',
    );
    await expectForbidden(
      () => assertMeterReadAccess({ ...externalActor('CLIENT_READONLY'), projectScope: { mode: 'ASSIGNED_PROJECTS', projectIds: [] } }, QUERY, portWithDecision(true)),
      '当前账号无权访问该项目资源',
    );
    await expect(assertMeterReadAccess({ ...externalActor('CLIENT_READONLY'), projectScope: { mode: 'ALL_PROJECTS', projectIds: [] } }, QUERY, portWithDecision(false))).resolves.toBeUndefined();
  });

  it('外部 TENANT 必须经端口确认本人房间；未认证/未知主体/无 tenantProfileId 一律 403', async () => {
    const seen: MeterTenantRoomAccessQuery[] = [];
    await expect(assertMeterReadAccess(externalActor('TENANT', TENANT_ID), QUERY, portWithDecision(true, seen))).resolves.toBeUndefined();
    expect(seen).toEqual([{ tenantProfileId: TENANT_ID, projectId: PROJECT_ID, roomId: ROOM_ID }]);

    await expectForbidden(
      () => assertMeterReadAccess(externalActor('TENANT', TENANT_ID), QUERY, portWithDecision(false)),
      TENANT_FORBIDDEN_MESSAGE,
    );
    await expectForbidden(
      () => assertMeterReadAccess(externalActor('TENANT'), QUERY, portWithDecision(true)),
      TENANT_FORBIDDEN_MESSAGE,
    );
    await expectForbidden(
      () => assertMeterReadAccess({ ...internalActor(['FINANCE']), actorType: 'EXTERNAL_SUBJECT' } as unknown as UnifiedActorContext, QUERY, portWithDecision(true)),
      TENANT_FORBIDDEN_MESSAGE,
    );

    await assertMeterReadAccess(undefined, QUERY, portWithDecision(true)).then(
      () => { throw new Error('预期未认证抛 401'); },
      (error: unknown) => {
        expect(error).toBeInstanceOf(DomainHttpException);
        expect((error as DomainHttpException).getStatus()).toBe(401);
        expect((error as DomainHttpException).errorCode).toBe('AUTH_UNAUTHORIZED');
      },
    );
  });
});
