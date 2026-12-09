import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { InternalAuthGuard, type AuthenticatedRequest } from '../auth/internal-auth.guard';
import { ProjectScopeSource, RequirePermission } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import { PricingReadService } from './pricing-read.service';
import { RoomPricingWriteService } from './pricing-room-write.service';
import { PricingRuleWriteService } from './pricing-rule-write.service';
import { pricingRoomPreviewBodySchema, pricingRoomQuerySchema, pricingRoomUpdateBodySchema, pricingRuleListQuerySchema, pricingRuleUpdateBodySchema } from './pricing.schemas';

/** 只读预览不强制幂等键；若请求显式携带则按写接口同一规则校验长度与冲突，避免客户端把预览误当写接口传半截键。 */
function validateOptionalIdempotencyKey(headers: Record<string, string | string[] | undefined>): void {
  if (headers['idempotency-key'] === undefined) return;
  extractIdempotencyKey(headers);
}

@Controller('api/v1')
@UseGuards(InternalAuthGuard)
export class PricingController {
  constructor(
    private readonly pricingReadService: PricingReadService,
    private readonly pricingRuleWriteService: PricingRuleWriteService,
    private readonly roomPricingWriteService: RoomPricingWriteService,
  ) {}

  @Get('projects/:projectId/pricing-rules')
  @RequirePermission('room:read')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  async getPricingRules(@Param('projectId') projectId: string, @Query() query: unknown) {
    return this.pricingReadService.getPricingRules(projectId, pricingRuleListQuerySchema.parse(query));
  }

  // RQ-003 §6.2：写接口强制 Idempotency-Key（≥16 字符）+ expectedVersion CAS + 同事务审计。
  @Put('projects/:projectId/pricing-rules')
  @RequirePermission('pricing:write')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  async updatePricingRule(@Req() req: AuthenticatedRequest, @Param('projectId') projectId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.pricingRuleWriteService.updatePricingRule(projectId, pricingRuleUpdateBodySchema.parse(body), idempotencyKey, req.actor, req.id);
  }

  @Get('rooms/:roomId/pricing')
  @RequirePermission('room:read')
  @ProjectScopeSource({ kind: 'ROOM', from: 'params', key: 'roomId' })
  async getRoomPricing(@Param('roomId') roomId: string, @Query() query: unknown) {
    pricingRoomQuerySchema.parse(query);
    return this.pricingReadService.getRoomPricing(roomId);
  }

  // RQ-003 §5.2：房间定价写接口与签约共锁 ('room', roomId)，强制 Idempotency-Key + expectedVersion CAS。
  @Put('rooms/:roomId/pricing')
  @RequirePermission('pricing:write')
  @ProjectScopeSource({ kind: 'ROOM', from: 'params', key: 'roomId' })
  async updateRoomPricing(@Req() req: AuthenticatedRequest, @Param('roomId') roomId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.roomPricingWriteService.updateRoomPricing(roomId, pricingRoomUpdateBodySchema.parse(body), idempotencyKey, req.actor, req.id);
  }

  // RQ-003 §6.2：预览零写入，不要求 Idempotency-Key，仅返回 violations 供前端预校验。
  @Post('rooms/:roomId/pricing/preview')
  @HttpCode(200)
  @RequirePermission('room:read')
  @ProjectScopeSource({ kind: 'ROOM', from: 'params', key: 'roomId' })
  async previewRoomPricing(@Param('roomId') roomId: string, @Body() body: unknown, @Headers() headers: Record<string, string | string[] | undefined>) {
    validateOptionalIdempotencyKey(headers);
    return this.pricingReadService.previewRoomPricing(roomId, pricingRoomPreviewBodySchema.parse(body));
  }
}
