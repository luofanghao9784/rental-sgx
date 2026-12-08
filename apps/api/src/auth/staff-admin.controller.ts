import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { extractIdempotencyKey } from '../common/concurrency';
import { paginated } from '../common/http-envelope';
import { AuthService } from './auth.service';
import type { AuthenticatedRequest } from './internal-auth.guard';
import { RequirePermission } from './rbac.guards';
import {
  CreateStaffBodySchema,
  ListStaffQuerySchema,
  ResetStaffPasswordBodySchema,
  UpdateStaffProjectScopesBodySchema,
  UpdateStaffRolesBodySchema,
  UpdateStaffStatusBodySchema,
} from './staff-admin.schemas';

/** P-01 §6.2 员工管理接口：全部受 `staff:manage` 保护，写接口强制 Idempotency-Key >= 16。 */
@Controller('api/v1/staff')
export class StaffAdminController {
  constructor(private readonly authService: AuthService) {}

  @Post()
  @RequirePermission('staff:manage')
  @HttpCode(201)
  createStaff(@Body() body: unknown, @Req() req: AuthenticatedRequest) {
    extractIdempotencyKey(req.headers);
    return this.authService.createStaff(CreateStaffBodySchema.parse(body), req.headers, req.actor!, req.id);
  }

  @Get()
  @RequirePermission('staff:manage')
  async listStaff(@Query() query: unknown) {
    const q = ListStaffQuerySchema.parse(query);
    const result = await this.authService.listStaff(q);
    return paginated(result.items, result.page, result.pageSize, result.total);
  }

  @Patch(':staffId/status')
  @RequirePermission('staff:manage')
  updateStatus(@Param('staffId') staffId: string, @Body() body: unknown, @Req() req: AuthenticatedRequest) {
    extractIdempotencyKey(req.headers);
    return this.authService.updateStaffStatus(z.string().uuid().parse(staffId), UpdateStaffStatusBodySchema.parse(body), req.headers);
  }

  @Put(':staffId/roles')
  @RequirePermission('staff:manage')
  updateRoles(@Param('staffId') staffId: string, @Body() body: unknown, @Req() req: AuthenticatedRequest) {
    extractIdempotencyKey(req.headers);
    return this.authService.updateStaffRoles(z.string().uuid().parse(staffId), UpdateStaffRolesBodySchema.parse(body), req.headers, req.actor!.staffId);
  }

  @Put(':staffId/project-scopes')
  @RequirePermission('staff:manage')
  updateProjectScopes(@Param('staffId') staffId: string, @Body() body: unknown, @Req() req: AuthenticatedRequest) {
    extractIdempotencyKey(req.headers);
    return this.authService.updateStaffProjectScopes(z.string().uuid().parse(staffId), UpdateStaffProjectScopesBodySchema.parse(body), req.headers, req.actor!.staffId);
  }

  @Post(':staffId/reset-password')
  @RequirePermission('staff:manage')
  @HttpCode(200)
  resetPassword(@Param('staffId') staffId: string, @Body() body: unknown, @Req() req: AuthenticatedRequest) {
    extractIdempotencyKey(req.headers);
    return this.authService.resetStaffPassword(z.string().uuid().parse(staffId), ResetStaffPasswordBodySchema.parse(body), req.headers, req.actor!, req.id);
  }
}