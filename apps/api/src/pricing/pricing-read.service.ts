import { Injectable } from '@nestjs/common';
import type { PricingRule, Project } from '@prisma/client';
import type { EffectivePricingPolicy, LayoutScopeKey, LeaseMode } from '@sgx/domain-rules/rent-pricing';
import { RENT_PRICE_CAP_RULE_KEY, resolveEffectivePricingPolicy, validateRoomPricing } from '@sgx/domain-rules/rent-pricing';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import { pendingPricingFields, toPricingRuleInput, toPricingRulePayload, type PricingRulePayload } from './pricing-rule-mapper';
import { toRoomPricingDetail, type RoomPricingDetailPayload, type RoomPricingPreviewPayload } from './pricing-room-mapper';
import type { PricingRuleListQuery } from './pricing.schemas';

export interface PricingPolicyContext {
  buildingId?: string | null;
  roomId?: string | null;
  layoutType?: Exclude<LayoutScopeKey, 'ALL'> | null;
}

/** 只读策略解析可复用事务客户端（房间定价写路径在锁内解析，避免读到未提交前的旧规则）。 */
type PolicyReadClient = Pick<PrismaService, 'project' | 'pricingRule'>;

export interface PricingRuleListPayload {
  projectId: string;
  ruleKey: string;
  total: number;
  items: PricingRulePayload[];
  pendingCollectionFields: ReturnType<typeof pendingPricingFields>;
  effectivePolicy: EffectivePricingPolicy;
}

type ProjectBaseline = Pick<Project, 'id' | 'firstBatchPriceLow' | 'firstBatchPriceHigh'>;

/** RQ-003 只读路径：三级规则列表与有效策略解析（GET /pricing-rules、GET /rooms/:roomId/pricing 共用）。 */
@Injectable()
export class PricingReadService {
  constructor(private readonly prisma: PrismaService) {}

  async getPricingRules(projectId: string, query: PricingRuleListQuery): Promise<PricingRuleListPayload> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, firstBatchPriceLow: true, firstBatchPriceHigh: true },
    });
    if (!project) throw new DomainHttpException(404, 'PROJECT_NOT_FOUND', '项目不存在');
    if (query.scopeType !== undefined && query.scopeId !== undefined) {
      await this.assertScopeBelongsToProject(projectId, query.scopeType, query.scopeId);
    }
    const rules = await this.prisma.pricingRule.findMany({ where: { projectId, ruleKey: RENT_PRICE_CAP_RULE_KEY }, orderBy: { createdAt: 'asc' } });
    const projectBaselineRules = rules.filter((rule) => rule.scopeType === 'PROJECT' && rule.layoutScopeKey === 'ALL');
    const effectivePolicy = this.buildPolicy(project, projectBaselineRules, {});
    const items = rules
      .filter(
        (rule) =>
          (query.scopeType === undefined || rule.scopeType === query.scopeType) &&
          (query.scopeId === undefined || rule.scopeId === query.scopeId) &&
          (query.layoutScopeKey === undefined || rule.layoutScopeKey === query.layoutScopeKey),
      )
      .map(toPricingRulePayload);
    return {
      projectId,
      ruleKey: RENT_PRICE_CAP_RULE_KEY,
      total: items.length,
      items,
      pendingCollectionFields: pendingPricingFields(effectivePolicy),
      effectivePolicy,
    };
  }

  /** 按项目 + 房间上下文解析有效定价策略；fallback 采用项目首批公示单价区间（RQ-003 §4.2）。 */
  async resolvePolicy(projectId: string, context: PricingPolicyContext, client: PolicyReadClient = this.prisma): Promise<EffectivePricingPolicy> {
    const project = await client.project.findUnique({
      where: { id: projectId },
      select: { id: true, firstBatchPriceLow: true, firstBatchPriceHigh: true },
    });
    if (!project) throw new DomainHttpException(404, 'PROJECT_NOT_FOUND', '项目不存在');
    const rules = await client.pricingRule.findMany({ where: { projectId, ruleKey: RENT_PRICE_CAP_RULE_KEY }, orderBy: { createdAt: 'asc' } });
    return this.buildPolicy(project, rules, context);
  }

  /** GET /rooms/:roomId/pricing：房间定价详情 + 有效策略与待采集字段。 */
  async getRoomPricing(roomId: string): Promise<RoomPricingDetailPayload> {
    const room = await this.loadRoomPricingContext(roomId);
    const policy = await this.resolvePolicy(room.projectId, { buildingId: room.buildingId, roomId: room.id, layoutType: room.layoutType });
    return toRoomPricingDetail(room, room.roomPricing, policy);
  }

  /** POST /rooms/:roomId/pricing/preview：零写入的价格试算（RQ-003 §4.3 全量 violations 返回）。 */
  async previewRoomPricing(roomId: string, input: { unitPrice: string; leaseMode?: LeaseMode }): Promise<RoomPricingPreviewPayload> {
    const room = await this.loadRoomPricingContext(roomId);
    const policy = await this.resolvePolicy(room.projectId, { buildingId: room.buildingId, roomId: room.id, layoutType: room.layoutType });
    const areaSqm = toMoneyStr(room.areaSqm);
    const result = validateRoomPricing({
      areaSqm,
      unitPrice: input.unitPrice,
      isFurnishedDecoration: room.isFurnishedDecoration,
      policy,
      leaseMode: input.leaseMode,
    });
    return { areaSqm, unitPrice: input.unitPrice, ...result };
  }

  /** ROOM 路由共用的房间上下文；楼栋与房间 projectId 不一致按跨项目越权处理（RQ-003 §3.3）。 */
  private async loadRoomPricingContext(roomId: string) {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: {
        id: true,
        projectId: true,
        buildingId: true,
        layoutType: true,
        areaSqm: true,
        areaPending: true,
        isFurnishedDecoration: true,
        readiness: true,
        building: { select: { projectId: true } },
        roomPricing: true,
      },
    });
    if (!room) throw new DomainHttpException(404, 'ROOM_NOT_FOUND', '房间不存在');
    if (room.building.projectId !== room.projectId) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该资源');
    return room;
  }

  private buildPolicy(project: ProjectBaseline, rules: PricingRule[], context: PricingPolicyContext): EffectivePricingPolicy {
    return resolveEffectivePricingPolicy(rules.map(toPricingRuleInput), {
      projectId: project.id,
      buildingId: context.buildingId ?? null,
      roomId: context.roomId ?? null,
      layoutType: context.layoutType ?? null,
      fallbackMin: project.firstBatchPriceLow === null ? null : toMoneyStr(project.firstBatchPriceLow),
      fallbackMax: project.firstBatchPriceHigh === null ? null : toMoneyStr(project.firstBatchPriceHigh),
    });
  }

  /** RQ-003 §3.3：scopeId 归属校验；跨项目一律 403（不得泄露目标是否存在），项目内缺失才 404。 */
  private async assertScopeBelongsToProject(projectId: string, scopeType: 'PROJECT' | 'BUILDING' | 'ROOM', scopeId: string): Promise<void> {
    if (scopeType === 'PROJECT') {
      if (scopeId !== projectId) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该资源');
      return;
    }
    if (scopeType === 'BUILDING') {
      const building = await this.prisma.building.findUnique({ where: { id: scopeId }, select: { projectId: true } });
      if (!building) throw new DomainHttpException(404, 'BUILDING_NOT_FOUND', '楼栋不存在');
      if (building.projectId !== projectId) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该资源');
      return;
    }
    const room = await this.prisma.room.findUnique({
      where: { id: scopeId },
      select: { projectId: true, building: { select: { projectId: true } } },
    });
    if (!room) throw new DomainHttpException(404, 'ROOM_NOT_FOUND', '房间不存在');
    if (room.projectId !== projectId || room.building.projectId !== room.projectId) {
      throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前账号无权访问该资源');
    }
  }
}
