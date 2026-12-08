import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { ProjectScopeSource, RequirePermission } from '../auth/rbac.guards';
import { TenantReadService } from './tenant-read.service';
import { tenantListQuerySchema, type TenantListQuery } from './tenant.schemas';

@Controller('api/v1')
@UseGuards(InternalAuthGuard)
export class TenantReadController {
  constructor(private readonly service: TenantReadService) {}

  @Get('projects/:projectId/tenants')
  @RequirePermission('tenant:read')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  listProjectTenants(@Param('projectId') projectId: string, @Query() query: Record<string, unknown>) {
    return this.service.listProjectTenants(projectId, tenantListQuerySchema.parse(query) as TenantListQuery);
  }
}
