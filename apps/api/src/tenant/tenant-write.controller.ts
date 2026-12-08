import { Body, Controller, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import { InternalAuthGuard, type AuthenticatedRequest } from '../auth/internal-auth.guard';
import { ProjectScopeSource, RequirePermission } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import { tenantCreateSchema } from './tenant-write.schemas';
import { TenantWriteService } from './tenant-write.service';

@Controller('api/v1')
@UseGuards(InternalAuthGuard)
export class TenantWriteController {
  constructor(private readonly service: TenantWriteService) {}

  @Post('projects/:projectId/tenants')
  @HttpCode(201)
  @RequirePermission('tenant:write')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  async createTenant(@Req() req: AuthenticatedRequest, @Param('projectId') projectId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.service.createTenant(projectId, tenantCreateSchema.parse(body), idempotencyKey, req.actor, req.id);
  }
}
