import type { Prisma } from '@prisma/client';
import type { InternalActorContext } from '../auth/auth.constants';
import { evaluateTbdSmartMeterPermission } from '../auth/permission-matrix';
import { assertCasUpdated, assertExpectedVersion, nextVersion, type ConcurrencyLockPort } from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';

/** 锁内事务句柄：由调用方 ConcurrencyLockPort.withAdvisoryLock 提供，本文件只做 CAS 写。 */
export type MeterWriteLockPort = ConcurrencyLockPort<Prisma.TransactionClient>;

/** 智能电表写操作幂等记录存储令牌（与电价写共用进程内实现，见 PR 风险）。 */
export const METER_WRITE_IDEMPOTENCY_STORE = Symbol('sgx:smart-meter:write-idempotencyStore');

export interface IdempotentResult<T> {
  fingerprint: string;
  value: T;
}

/** 稳定 JSON 序列化指纹：Zod strict 解析后键序固定，可直接作为幂等载荷指纹。 */
export const fingerprint = (payload: unknown): string => JSON.stringify(payload);

export function assertIdempotentResult<T>(result: IdempotentResult<T>, expectedFingerprint: string): T {
  if (result.fingerprint !== expectedFingerprint) {
    throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一 Idempotency-Key 不允许提交不同载荷');
  }
  return result.value;
}

/** 锁内读取电表；仅在已通过鉴权上下文后调用，缺失统一 404 METER_NOT_FOUND。 */
export async function loadMeterForWrite(tx: Prisma.TransactionClient, meterId: string) {
  const meter = await tx.smartMeter.findUnique({ where: { id: meterId } });
  if (!meter) throw new DomainHttpException(404, 'METER_NOT_FOUND', '智能电表不存在');
  return meter;
}

/** version CAS 更新电表；返回更新后的 version。 */
export async function updateMeterWithVersion(
  tx: Prisma.TransactionClient,
  meter: { id: string; version: number },
  expectedVersion: number,
  data: Prisma.SmartMeterUpdateManyMutationInput,
): Promise<number> {
  assertExpectedVersion(expectedVersion, meter.version, 'smartMeter');
  const updatedVersion = nextVersion(meter.version);
  const updated = await tx.smartMeter.updateMany({
    where: { id: meter.id, version: meter.version },
    data: { ...data, version: updatedVersion },
  });
  assertCasUpdated(updated.count, expectedVersion, 'smartMeter');
  return updatedVersion;
}

/** 内部员工操作码判定：非 ALLOW（含 PENDING/DENY/未知码）一律 403 fail-closed。 */
export function assertInternalPermission(actor: InternalActorContext, operationCode: string): void {
  if (evaluateTbdSmartMeterPermission(operationCode, actor.roles) !== 'ALLOW') {
    throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权执行该操作');
  }
}

/** 项目数据范围校验：ASSIGNED_PROJECTS 必须包含资源项目，越权统一 403（不区分资源存在性）。 */
export function assertProjectInScope(actor: { projectScope: { mode: string; projectIds: string[] } }, projectId: string): void {
  if (actor.projectScope.mode === 'ALL_PROJECTS') return;
  if (actor.projectScope.projectIds.includes(projectId)) return;
  throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该项目资源');
}

export function toMeterAuditActor(actor: { actorType: 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT'; actorId: string; roles: string[] }) {
  return { actorType: actor.actorType, actorId: actor.actorId, actorName: actor.actorId, actorRoles: actor.roles };
}