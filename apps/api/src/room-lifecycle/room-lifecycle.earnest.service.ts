import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { maskName } from '@sgx/domain-rules/masking';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { receiveEarnestDeposit, settleEarnestDeposit, type EarnestStatus } from '@sgx/domain-rules/room-lifecycle';
import { AuditLogWriter } from '../audit/audit-log.writer';
import type { InternalActorContext } from '../auth/auth.constants';
import { FAIL_CLOSED_MULTI_ROLE_STRATEGY } from '../auth/permission-matrix';
import { PgAdvisoryLockAdapter, assertCasUpdated, assertExpectedVersion, executeGuardedWrite, type IdempotencyStorePort, type PrismaLikeClient } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { throwRoomLifecycleException } from './room-lifecycle.errors';
import { evaluateTbdRoomLifecyclePermission } from './room-lifecycle.permissions';
import type { EarnestDepositInput, SettleEarnestDepositInput } from './room-lifecycle.schemas';
import { ROOM_LIFECYCLE_IDEMPOTENCY_STORE } from './room-lifecycle.status.service';

interface IdempotentResult<T> { fingerprint: string; value: T; }

export interface EarnestDepositPayload {
  depositId: string;
  roomId: string;
  tenantId: string;
  amount: string;
  status: EarnestStatus;
  offsetMode: 'RENT' | 'DEPOSIT' | null;
  refundAmount: string | null;
  version: number;
  receivedAt: string;
  settledAt: string | null;
}

// 幂等指纹只做「同一 Idempotency-Key 的载荷是否一致」的相等比较，无需密码学摘要。
const earnFingerprint = (payload: unknown): string => JSON.stringify(payload);

function requireActor(actor: InternalActorContext | undefined): InternalActorContext {
  if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
  return actor;
}

function assertEarnestManageAllowed(actor: InternalActorContext): void {
  if (evaluateTbdRoomLifecyclePermission('earnest:manage', actor.roles, FAIL_CLOSED_MULTI_ROLE_STRATEGY) !== 'ALLOW') {
    throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前角色无权管理留房定金');
  }
}

function assertProjectVisible(actor: InternalActorContext, projectId: string): void {
  // 跨项目与不存在统一 403（RQ-004 §6.2：禁止用 404 暴露房间/定金存在性）。
  if (actor.projectScope.mode === 'ALL_PROJECTS' || actor.projectScope.projectIds.includes(projectId)) return;
  throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该项目留房定金');
}

@Injectable()
export class RoomLifecycleEarnestService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditWriter: AuditLogWriter,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
    @Inject(ROOM_LIFECYCLE_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }

  /** RQ-004 §6.1：POST /rooms/:roomId/earnest-deposits，共锁 room + 单房至多一笔 HELD + 同事务审计。 */
  async receiveDeposit(
    roomId: string,
    input: EarnestDepositInput,
    idempotencyKey: string | undefined,
    actorInput: InternalActorContext | undefined,
    requestId: string,
  ): Promise<EarnestDepositPayload> {
    const actor = requireActor(actorInput);
    assertEarnestManageAllowed(actor);
    const expectedFingerprint = earnFingerprint({ kind: 'room:earnest_deposit', roomId, ...input });
    const result = await executeGuardedWrite<IdempotentResult<EarnestDepositPayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: [{ namespace: 'room', resourceId: roomId }],
      idempotencyScope: 'room-lifecycle:earnest-deposit',
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => {
        const client = tx.client;
        const room = await client.room.findUnique({ where: { id: roomId }, select: { id: true, projectId: true, roomNumber: true } });
        if (!room) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该项目房间');
        assertProjectVisible(actor, room.projectId);
        const tenant = await client.tenant.findUnique({ where: { id: input.tenantId }, select: { id: true, projectId: true, archiveLabel: true } });
        if (!tenant || tenant.projectId !== room.projectId) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该项目租客');
        const heldCount = await client.roomEarnestDeposit.count({ where: { roomId, status: 'HELD' } });
        let received: ReturnType<typeof receiveEarnestDeposit>;
        try {
          received = receiveEarnestDeposit({ roomLabel: room.roomNumber, tenantLabel: tenant.archiveLabel, amount: input.amount, hasActiveHeldEarnest: heldCount > 0 });
        } catch (error) {
          throwRoomLifecycleException(error);
        }
        const receivedAt = this.clock.now();
        const deposit = await client.roomEarnestDeposit.create({
          data: { projectId: room.projectId, roomId, tenantRefId: tenant.id, amount: received.amount, status: 'HELD', receivedAt },
        });
        await this.auditWriter.record(client, {
          actor: { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles },
          actionCode: 'earnest:manage',
          resourceType: 'ROOM',
          resourceId: roomId,
          projectId: room.projectId,
          roomId,
          beforeSnapshot: { status: null },
          afterSnapshot: { depositId: deposit.id, status: received.status, amount: received.amount },
          money: { amountBefore: '0.00', amountAfter: received.amount },
          requestId,
          idempotencyKey: key,
          outcome: 'SUCCESS',
          reason: input.remark ?? '收取留房定金',
        });
        const value: EarnestDepositPayload = {
          depositId: deposit.id,
          roomId,
          tenantId: tenant.id,
          amount: received.amount,
          status: received.status,
          offsetMode: null,
          refundAmount: null,
          version: 0,
          receivedAt: receivedAt.toISOString(),
          settledAt: null,
        };
        return { fingerprint: expectedFingerprint, value };
      },
    });
    if (result.fingerprint !== expectedFingerprint) throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一幂等键的载荷不一致');
    return result.value;
  }

  /** RQ-004 §6.1：POST /earnest-deposits/:id/settle，按定金所属房间共锁 + version CAS + 同事务审计。 */
  async settleDeposit(
    depositId: string,
    input: SettleEarnestDepositInput,
    idempotencyKey: string | undefined,
    actorInput: InternalActorContext | undefined,
    requestId: string,
  ): Promise<EarnestDepositPayload> {
    const actor = requireActor(actorInput);
    assertEarnestManageAllowed(actor);
    const existing = await this.prisma.roomEarnestDeposit.findUnique({ where: { id: depositId }, select: { roomId: true } });
    if (!existing) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该留房定金');
    const expectedFingerprint = earnFingerprint({ kind: 'room:earnest_settle', depositId, ...input });
    const result = await executeGuardedWrite<IdempotentResult<EarnestDepositPayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: [{ namespace: 'room', resourceId: existing.roomId }],
      idempotencyScope: 'room-lifecycle:earnest-settle',
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => {
        const client = tx.client;
        const deposit = await client.roomEarnestDeposit.findUnique({ where: { id: depositId } });
        if (!deposit) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该留房定金');
        assertProjectVisible(actor, deposit.projectId);
        assertExpectedVersion(input.expectedVersion, deposit.version, 'room_earnest_deposits');
        let settled: ReturnType<typeof settleEarnestDeposit>;
        try {
          settled = settleEarnestDeposit({ currentStatus: deposit.status, amount: deposit.amount, action: input.action, offsetMode: input.offsetMode, reason: input.reason });
        } catch (error) {
          throwRoomLifecycleException(error);
        }
        const settledAt = this.clock.now();
        const updated = await client.roomEarnestDeposit.updateMany({
          where: { id: depositId, version: input.expectedVersion },
          data: {
            status: settled.status,
            offsetMode: settled.offsetMode,
            offsetContractId: input.action === 'OFFSET' ? (input.contractId ?? null) : null,
            forfeitReason: input.action === 'FORFEIT' ? input.reason : null,
            settledAt,
            version: { increment: 1 },
          },
        });
        assertCasUpdated(updated.count, input.expectedVersion, 'room_earnest_deposits');
        await this.auditWriter.record(client, {
          actor: { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles },
          actionCode: 'earnest:manage',
          resourceType: 'ROOM',
          resourceId: deposit.roomId,
          projectId: deposit.projectId,
          roomId: deposit.roomId,
          beforeSnapshot: { depositId, status: deposit.status, offsetMode: deposit.offsetMode, version: deposit.version },
          afterSnapshot: { depositId, status: settled.status, offsetMode: settled.offsetMode, refundAmount: settled.refundAmount, version: input.expectedVersion + 1 },
          money: { amountBefore: toMoneyStr(deposit.amount), amountAfter: '0.00' },
          requestId,
          idempotencyKey: key,
          outcome: 'SUCCESS',
          reason: input.reason,
        });
        const value: EarnestDepositPayload = {
          depositId,
          roomId: deposit.roomId,
          tenantId: deposit.tenantRefId,
          amount: toMoneyStr(deposit.amount),
          status: settled.status,
          offsetMode: settled.offsetMode,
          refundAmount: settled.refundAmount,
          version: input.expectedVersion + 1,
          receivedAt: deposit.receivedAt.toISOString(),
          settledAt: settledAt.toISOString(),
        };
        return { fingerprint: expectedFingerprint, value };
      },
    });
    if (result.fingerprint !== expectedFingerprint) throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一幂等键的载荷不一致');
    return result.value;
  }
}