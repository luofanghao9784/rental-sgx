import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { AllowRevokedSession, Public, type InternalActorContext } from '../auth/auth.constants';
import { extractIdempotencyKey } from '../common/concurrency';
import { ExternalAuthGuard, type ExternalAuthenticatedRequest } from './external-auth.guards';
import { ExternalAuthService } from './external-auth.service';

const LoginSchema = z.object({ credentialType: z.enum(['PASSWORD', 'WECHAT_CODE', 'SMS_CODE']), identifier: z.string().min(1), secretOrCode: z.string().min(1) });
const RefreshSchema = z.object({ refreshToken: z.string().min(1) });
const LogoutSchema = z.object({ refreshToken: z.string().min(1).optional() }).optional();
const CreateSubjectSchema = z.object({ subjectType: z.enum(['CLIENT_READONLY', 'TENANT']), username: z.string().min(1).optional(), password: z.string().min(8).optional(), displayName: z.string().min(1), phone: z.string().min(1), tenantProfileId: z.string().uuid().optional(), entrustPartyId: z.string().uuid().optional(), projectIds: z.array(z.string().uuid()).optional() });
const UpdateStatusSchema = z.object({ status: z.enum(['ACTIVE', 'DISABLED', 'REVOKED']), reason: z.string().min(1), expectedVersion: z.number().int().nonnegative() });
const UpdateScopesSchema = z.object({ projectIds: z.array(z.string().uuid()), expectedVersion: z.number().int().nonnegative() });
const UpdateEntrustSchema = z.object({ oralName: z.string().min(1).optional(), agreementPartyName: z.string().min(1).optional(), legalName: z.string().min(1).optional(), verificationStatus: z.enum(['PENDING_VERIFICATION', 'VERIFIED']).optional(), expectedVersion: z.number().int().nonnegative() });
type InternalReq = { actor?: InternalActorContext; headers: Record<string, string | string[] | undefined>; id?: string };

@Controller('api/v1/external/auth')
export class ExternalAuthController {
  constructor(private readonly svc: ExternalAuthService) {}
  @Public() @Post('login') @HttpCode(200) login(@Body() body: unknown) { return this.svc.login(LoginSchema.parse(body)); }
  @Public() @Post('refresh') @HttpCode(200) refresh(@Body() body: unknown) { return this.svc.refresh(RefreshSchema.parse(body).refreshToken); }
  @Public() @UseGuards(ExternalAuthGuard) @AllowRevokedSession() @Post('logout') @HttpCode(200) logout(@Req() req: ExternalAuthenticatedRequest, @Body() body: unknown) { LogoutSchema.parse(body); return this.svc.logout(req.actor!); }
  @Public() @UseGuards(ExternalAuthGuard) @Get('me') me(@Req() req: ExternalAuthenticatedRequest) { return this.svc.getMe(req.actor!); }
}

@Controller('api/v1/external-subjects')
export class ExternalSubjectAdminController {
  constructor(private readonly svc: ExternalAuthService) {}
  @Post() create(@Body() body: unknown, @Req() req: InternalReq) { extractIdempotencyKey(req.headers); return this.svc.createSubject(CreateSubjectSchema.parse(body), req.headers, req.actor!, req.id); }
  @Patch(':subjectId/status') updateStatus(@Param('subjectId') subjectId: string, @Body() body: unknown, @Req() req: InternalReq) { extractIdempotencyKey(req.headers); return this.svc.updateSubjectStatus(z.string().uuid().parse(subjectId), UpdateStatusSchema.parse(body), req.headers, req.actor!, req.id); }
  @Put(':subjectId/project-scopes') updateScopes(@Param('subjectId') subjectId: string, @Body() body: unknown, @Req() req: InternalReq) { extractIdempotencyKey(req.headers); return this.svc.updateProjectScopes(z.string().uuid().parse(subjectId), UpdateScopesSchema.parse(body), req.headers, req.actor!, req.id); }
}

@Controller('api/v1/entrust-parties')
export class EntrustPartyAdminController {
  constructor(private readonly svc: ExternalAuthService) {}
  @Patch(':partyId') update(@Param('partyId') partyId: string, @Body() body: unknown, @Req() req: InternalReq) { extractIdempotencyKey(req.headers); return this.svc.updateEntrustParty(z.string().uuid().parse(partyId), UpdateEntrustSchema.parse(body), req.headers, req.actor!, req.id); }
}
