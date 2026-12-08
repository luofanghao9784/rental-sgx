import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import { z } from 'zod';
import { AllowRevokedSession, Public } from './auth.constants';
import { AuthService } from './auth.service';
import type { AuthenticatedRequest } from './internal-auth.guard';

/** 员工管理入参 schema 已迁至 `staff-admin.schemas.ts`；此处保留既有导出以兼容契约测试引用。 */
export { UpdateStaffProjectScopesBodySchema, UpdateStaffRolesBodySchema, UpdateStaffStatusBodySchema } from './staff-admin.schemas';

const LoginBodySchema = z.object({ username: z.string().min(1), password: z.string().min(1) });
const RefreshBodySchema = z.object({ refreshToken: z.string().min(1) });
const LogoutBodySchema = z.object({ refreshToken: z.string().min(1).optional() }).optional();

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
