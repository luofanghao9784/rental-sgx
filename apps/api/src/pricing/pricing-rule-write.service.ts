import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { maskName } from '@sgx/domain-rules/masking';
import { RENT_PRICE_CAP_RULE_KEY, type LayoutScopeKey } from '@sgx/domain-rules/rent-pricing';
import { AuditLogWriter } from '../audit/audit-log.writer';
import type { InternalActorContext } from '../auth/auth.constants';
import {
  PgAdvisoryLockAdapter,
  assertCasUpdated,
  assertExpectedVersion,
  executeGuardedWrite,
  type IdempotencyStorePort,
  type PrismaLikeClient,
} from '../common/concurrency';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { normalizeLayoutScopeKey, toPricingRulePayload, type PricingRulePayload } from './pricing-rule-mapper';
import { assertNoRangeInversion, type PricingRangeRuleRow, type PricingRangeTarget, type PricingScopeChain } from './pricing-rule-range';
import { mergeRuleValues, pickPrimaryMoneyChange, toPricingRuleValues, toRuleAuditSnapshot, type PricingRulePatch } from './pricing-rule-merge';
import type { PricingRuleUpdateBody } from './pricing.schemas';

/** 幂等记录存储注入令牌：当前 main 无持久化幂等表，先用进程内存储（同 PropertyModule 口径，见 PR「风险与回滚」）。 */
export const PRICING_IDEMPOTENCY_STORE = Symbol('sgx:pricing:idempotencyStore');

interface IdempotentResult<T> { fingerprint: string; value: T; }

// 幂等指纹只做「同一 Idempotency-Key 是否同载荷」的相等比较；载荷由 Zod 严格模式解析、键顺序固定。
const fingerprint = (payload: unknown): string => JSON.stringify(payload);

function assertIdempotentResult<T>(result: IdempotentResult<T>, expectedFingerprint: string): T {
  if (result.fingerprint !== expectedFingerprint) throw new DomainHttpException(409, 'IDEMPOTENCY_KEY_CONFLICT', '同一幂等键已用于不同的请求载荷');
  return result.value;
}

const RULE_META = { ruleKey: RENT_PRICE_CAP_RULE_KEY };

/**
 * 定价规则写服务（RQ-003 §5.2）：项目级串行化 → 幂等 → 归属校验 + expectedVersion CAS →
 * 区间合并防倒挂 → 落库 → 同事务审计（'pricing:unit_price_update'）→ 幂等记录 → 提交。
 */
@Injectable()
export class PricingRuleWriteService {
  private readonly lockPort: PgAdvisoryLockAdapter<Prisma.TransactionClient>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogWriter: AuditLogWriter,
    @Inject(PRICING_IDEMPOTENCY_STORE) private readonly idempotencyStore: IdempotencyStorePort,
  ) {
    this.lockPort = new PgAdvisoryLockAdapter<Prisma.TransactionClient>(prisma as unknown as PrismaLikeClient<Prisma.TransactionClient>);
  }

  async updatePricingRule(
    projectId: string,
    command: PricingRuleUpdateBody,
    idempotencyKey: string | undefined,
    actor: InternalActorContext | undefined,
    requestId: string,
  ): Promise<PricingRulePayload> {
    if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证的请求');
    const layoutScopeKey = normalizeLayoutScopeKey(command.layoutScopeKey ?? 'ALL');
    const patch: PricingRulePatch = {
      unitPriceMin: command.unitPriceMin,
      unitPriceMax: command.unitPriceMax,
      publicUnitPrice: command.publicUnitPrice,
      assessedRent: command.assessedRent,
      refinedRentCapRatio: command.refinedRentCapRatio,
    };
    const expectedFingerprint = fingerprint({ kind: 'pricing_rule:update', projectId, scopeType: command.scopeType, scopeId: command.scopeId, layoutScopeKey, patch, expectedVersion: command.expectedVersion, reason: command.reason });
    const result = await executeGuardedWrite<IdempotentResult<PricingRulePayload>, Prisma.TransactionClient>({
      lockPort: this.lockPort,
      idempotencyStore: this.idempotencyStore,
      lockKeys: { namespace: 'pricing_rule_project', resourceId: projectId },
      idempotencyScope: `pricing_rule_write:${projectId}`,
      idempotencyHeader: idempotencyKey,
      execute: async (tx, key) => ({ fingerprint: expectedFingerprint, value: await this.applyUpdate(tx.client, projectId, command, layoutScopeKey, patch, actor, requestId, key) }),
    });
    return assertIdempotentResult(result, expectedFingerprint);
  }

  private async applyUpdate(
    tx: Prisma.TransactionClient,
    projectId: string,
    command: PricingRuleUpdateBody,
    layoutScopeKey: LayoutScopeKey,
    patch: PricingRulePatch,
    actor: InternalActorContext,
    requestId: string,
    idempotencyKey: string,
  ): Promise<PricingRulePayload> {
    const project = await tx.project.findUnique({ where: { id: projectId }, select: { id: true } });
    if (!project) throw new DomainHttpException(404, 'PROJECT_NOT_FOUND', '项目不存在');
    const candidateChain = await this.resolveScopeChain(tx, projectId, command.scopeType, command.scopeId);
    const existing = await tx.pricingRule.findFirst({ where: { projectId, scopeType: command.scopeType, scopeId: command.scopeId, ...RULE_META, layoutScopeKey } });
    // RQ-003 §5.2：首次创建 expectedVersion 必须为 null；更新必须携带当前版本。
    if (command.expectedVersion === null) {
      if (existing) throw new DomainHttpException(409, 'VERSION_CONFLICT', '定价规则已存在，请刷新后重试', [{ expectedVersion: null, currentVersion: existing.version }]);
    } else if (!existing) {
      throw new DomainHttpException(409, 'VERSION_CONFLICT', '定价规则不存在，无法按指定版本更新', [{ expectedVersion: command.expectedVersion, currentVersion: null }]);
    } else {
      assertExpectedVersion(command.expectedVersion, existing.version);
    }
    const beforeValues = toPricingRuleValues(existing);
    const nextValues = mergeRuleValues(beforeValues, patch);
    const rules = await tx.pricingRule.findMany({ where: { projectId, ruleKey: RENT_PRICE_CAP_RULE_KEY } });
    const rangeRows: PricingRangeRuleRow[] = rules.map((row) => ({
      scopeType: row.scopeType,
      scopeId: row.scopeId,
      layoutScopeKey: normalizeLayoutScopeKey(row.layoutScopeKey),
      unitPriceMin: row.unitPriceMin == null ? null : toMoneyStr(row.unitPriceMin),
      unitPriceMax: row.unitPriceMax == null ? null : toMoneyStr(row.unitPriceMax),
    }));
    const targets = await this.collectRangeTargets(tx, projectId, command, layoutScopeKey, candidateChain, rules);
    assertNoRangeInversion(rangeRows, { scopeType: command.scopeType, scopeId: command.scopeId, layoutScopeKey, unitPriceMin: nextValues.unitPriceMin, unitPriceMax: nextValues.unitPriceMax }, targets);
    const data = { ...nextValues, updatedBy: actor.staffId };
    let saved;
    if (existing === null) {
      saved = await tx.pricingRule.create({ data: { projectId, scopeType: command.scopeType, scopeId: command.scopeId, ...RULE_META, layoutScopeKey, ...data, version: 0 } });
    } else {
      const updated = await tx.pricingRule.updateMany({ where: { id: existing.id, version: existing.version }, data: { ...data, version: { increment: 1 } } });
      assertCasUpdated(updated.count, existing.version);
      saved = await tx.pricingRule.findUniqueOrThrow({ where: { id: existing.id } });
    }
    const meta = { ...RULE_META, scopeType: command.scopeType, scopeId: command.scopeId, layoutScopeKey };
    const beforeSnapshot = existing === null ? null : toRuleAuditSnapshot(beforeValues, { ...meta, version: existing.version });
    const afterSnapshot = toRuleAuditSnapshot(nextValues, { ...meta, version: saved.version });
    // RQ-003 §6.3：审计与业务写同一事务，审计失败整体回滚。
    await this.auditLogWriter.record(tx, {
      actor: { actorType: 'INTERNAL_STAFF', actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles },
      actionCode: 'pricing:unit_price_update',
      resourceType: 'PRICING_RULE',
      resourceId: saved.id,
      projectId,
      roomId: command.scopeType === 'ROOM' ? command.scopeId : null,
      beforeSnapshot,
      afterSnapshot,
      money: pickPrimaryMoneyChange(beforeSnapshot, afterSnapshot),
      requestId,
      idempotencyKey,
      outcome: 'SUCCESS',
      reason: command.reason,
    });
    return toPricingRulePayload(saved);
  }

  /** RQ-003 §3.3：跨项目目标 403、缺失目标 404；返回目标链路供区间校验使用。 */
  private async resolveScopeChain(tx: Prisma.TransactionClient, projectId: string, scopeType: PricingRuleUpdateBody['scopeType'], scopeId: string): Promise<PricingScopeChain> {
    if (scopeType === 'PROJECT') {
      if (scopeId !== projectId) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该项目资源');
      return { projectId, buildingId: null, roomId: null };
    }
    if (scopeType === 'BUILDING') {
      const building = await tx.building.findUnique({ where: { id: scopeId }, select: { id: true, projectId: true } });
      if (!building) throw new DomainHttpException(404, 'BUILDING_NOT_FOUND', '楼栋不存在');
      if (building.projectId !== projectId) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该项目资源');
      return { projectId, buildingId: scopeId, roomId: null };
    }
    const room = await tx.room.findUnique({ where: { id: scopeId }, select: { id: true, projectId: true, buildingId: true } });
    if (!room) throw new DomainHttpException(404, 'ROOM_NOT_FOUND', '房间不存在');
    if (room.projectId !== projectId) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该项目资源');
    return { projectId, buildingId: room.buildingId, roomId: scopeId };
  }

  /** 改上层规则时还要校验所有受影响下级既有覆写（含户型专项），逐链路求有效区间防倒挂（RQ-003 §4.2）。 */
  private async collectRangeTargets(
    tx: Prisma.TransactionClient,
    projectId: string,
    command: PricingRuleUpdateBody,
    layoutScopeKey: LayoutScopeKey,
    candidateChain: PricingScopeChain,
    rules: { scopeType: PricingRuleUpdateBody['scopeType']; scopeId: string; layoutScopeKey: string }[],
  ): Promise<PricingRangeTarget[]> {
    const roomRuleIds = rules.filter((row) => row.scopeType === 'ROOM').map((row) => row.scopeId);
    const buildingIdByRoom = new Map<string, string>();
    if (roomRuleIds.length > 0) {
      const rooms = await tx.room.findMany({ where: { id: { in: roomRuleIds } }, select: { id: true, buildingId: true } });
      for (const room of rooms) buildingIdByRoom.set(room.id, room.buildingId);
    }
    const targets: PricingRangeTarget[] = [];
    const seen = new Set<string>();
    const push = (chain: PricingScopeChain, targetLayout: LayoutScopeKey): void => {
      const key = `${chain.buildingId ?? ''}|${chain.roomId ?? ''}|${targetLayout}`;
      if (seen.has(key)) return;
      seen.add(key);
      targets.push({ chain, layoutScopeKey: targetLayout });
    };
    if (command.scopeType === 'PROJECT') {
      for (const row of rules) {
        const targetLayout = normalizeLayoutScopeKey(row.layoutScopeKey);
        if (row.scopeType === 'BUILDING') push({ projectId, buildingId: row.scopeId, roomId: null }, targetLayout);
        const buildingId = row.scopeType === 'ROOM' ? buildingIdByRoom.get(row.scopeId) : undefined;
        if (buildingId !== undefined) push({ projectId, buildingId, roomId: row.scopeId }, targetLayout);
      }
    } else if (command.scopeType === 'BUILDING') {
      for (const row of rules) {
        if (row.scopeType !== 'ROOM' || buildingIdByRoom.get(row.scopeId) !== command.scopeId) continue;
        push({ projectId, buildingId: command.scopeId, roomId: row.scopeId }, normalizeLayoutScopeKey(row.layoutScopeKey));
      }
    }
    push(candidateChain, layoutScopeKey);
    return targets;
  }
}
