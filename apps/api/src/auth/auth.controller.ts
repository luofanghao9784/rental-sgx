import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Req } from '@nestjs/common';
import { z } from 'zod';
import { extractIdempotencyKey } from '../common/concurrency';
import { AllowRevokedSession, Public } from './auth.constants';
import { AuthService } from './auth.service';
import type { AuthenticatedRequest } from './internal-auth.guard';
import { RequirePermission } from './rbac.guards';

const LoginBodySchema = z.object({ username: z.string().min(1), password: z.string().min(1) });
const RefreshBodySchema = z.object({ refreshToken: z.string().min(1) });
const LogoutBodySchema = z.object({ refreshToken: z.string().min(1).optional() }).optional();
const UpdateStaffStatusBodySchema = z.object({ status: z.enum(['ACTIVE', 'DISABLED', 'RESIGNED']), reason: z.string().min(1), expectedVersion: z.number().int().nonnegative() });
export const UpdateStaffRolesBodySchema = z.object({ roleCodes: z.array(z.enum(['LEASING', 'FINANCE', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER'])), expectedVersion: z.number().int().nonnegative() });
export const UpdateStaffProjectScopesBodySchema = z.object({ mode: z.enum(['ALL_PROJECTS', 'ASSIGNED_PROJECTS']), projectIds: z.array(z.string().uuid()), expectedVersion: z.number().int().nonnegative() });

@Controller('api/v1/auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}
  @Public() @Post('login') @HttpCode(200)
  login(@Body() body: unknown) { const p = LoginBodySchema.parse(body); return this.authService.login(p.username, p.password); }
  @Public() @Post('refresh') @HttpCode(200)
  refresh(@Body() body: unknown) { return this.authService.refresh(RefreshBodySchema.parse(body).refreshToken); }
  @AllowRevokedSession() @Post('logout') @HttpCode(200)
  logout(@Req() req: AuthenticatedRequest, @Body() body: unknown) { LogoutBodySchema.parse(body); return this.authService.logout(req.actor!); }
  @Get('me')
  me(@Req() req: AuthenticatedRequest) { return this.authService.getMe(req.actor!); }
}

@Controller('api/v1/staff')
export class StaffStatusController {
  constructor(private readonly authService: AuthService) {}
  @Patch(':staffId/status')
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
}
