import { Body, Controller, Delete, HttpCode, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { InternalAuthGuard, type AuthenticatedRequest } from '../auth/internal-auth.guard';
import { ProjectScopeSource, RequirePermission } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import { cohabitantCreateSchema, cohabitantRemoveQuerySchema, tenantCreateSchema, tenantPatchSchema } from './tenant-write.schemas';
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

  @Post('tenants/:tenantId/cohabitants')
  @HttpCode(201)
  @RequirePermission('tenant:write')
  @ProjectScopeSource({ kind: 'TENANT', from: 'params', key: 'tenantId' })
  async addCohabitant(@Req() req: AuthenticatedRequest, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.service.addCohabitant(tenantId, cohabitantCreateSchema.parse(body), idempotencyKey, req.actor, req.id);
  }

  @Patch('tenants/:tenantId')
  @HttpCode(200)
  @RequirePermission('tenant:write')
  @ProjectScopeSource({ kind: 'TENANT', from: 'params', key: 'tenantId' })
  async updateTenant(@Req() req: AuthenticatedRequest, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.service.updateTenant(tenantId, tenantPatchSchema.parse(body), idempotencyKey, req.actor, req.id);
  }

  @Delete('tenants/:tenantId/cohabitants/:cohabitantId')
  @HttpCode(200)
  @RequirePermission('tenant:write')
  @ProjectScopeSource({ kind: 'TENANT', from: 'params', key: 'tenantId' })
  async removeCohabitant(@Req() req: AuthenticatedRequest, @Param('tenantId') tenantId: string, @Param('cohabitantId') cohabitantId: string, @Query() query: Record<string, unknown>) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.service.removeCohabitant(tenantId, cohabitantId, cohabitantRemoveQuerySchema.parse(query).expectedTenantVersion, idempotencyKey, req.actor, req.id);
  }
}
