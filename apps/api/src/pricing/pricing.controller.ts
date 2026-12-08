import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { ProjectScopeSource, RequirePermission } from '../auth/rbac.guards';
import { PricingReadService } from './pricing-read.service';
import { pricingRuleListQuerySchema } from './pricing.schemas';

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
}
