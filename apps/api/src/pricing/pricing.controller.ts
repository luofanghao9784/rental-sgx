import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { ProjectScopeSource, RequirePermission } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import { PricingReadService } from './pricing-read.service';
import { pricingRoomPreviewBodySchema, pricingRoomQuerySchema, pricingRuleListQuerySchema } from './pricing.schemas';

/** 只读预览不强制幂等键；若请求显式携带则按写接口同一规则校验长度与冲突，避免客户端把预览误当写接口传半截键。 */
function validateOptionalIdempotencyKey(headers: Record<string, string | string[] | undefined>): void {
  if (headers['idempotency-key'] === undefined) return;
  extractIdempotencyKey(headers);
}

@Controller('api/v1')
@UseGuards(InternalAuthGuard)
export class PricingController {
  constructor(private readonly pricingReadService: PricingReadService) {}

  @Get('projects/:projectId/pricing-rules')
  @RequirePermission('room:read')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  async getPricingRules(@Param('projectId') projectId: string, @Query() query: unknown) {
    return this.pricingReadService.getPricingRules(projectId, pricingRuleListQuerySchema.parse(query));
  }

  @Get('rooms/:roomId/pricing')
  @RequirePermission('room:read')
  @ProjectScopeSource({ kind: 'ROOM', from: 'params', key: 'roomId' })
  async getRoomPricing(@Param('roomId') roomId: string, @Query() query: unknown) {
    pricingRoomQuerySchema.parse(query);
    return this.pricingReadService.getRoomPricing(roomId);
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
