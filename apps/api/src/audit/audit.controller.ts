import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Public } from '../auth/auth.constants';
import { extractIdempotencyKey } from '../common/concurrency/concurrency-guard';
import { DomainHttpException, paginated } from '../common/http-envelope';
import type { UnifiedActorContext } from '../external-auth/external-auth.constants';
import { SharedStaffAndEntrustAuthGuard } from '../external-auth/external-auth.guards';
import { AuditAccessGuard, AuditRequirePermission } from './audit-access.guard';
import { AuditExportService, type AuditExportActor } from './audit-export.service';
import { AuditIntegrityService } from './audit-integrity.service';
import { parseAuditDetailParams, parseAuditExportBody, parseAuditListQuery, parseAuditVerifyBody } from './audit-query.schemas';
import { AuditQueryService, type AuditQueryActor } from './audit-query.service';

type AuditRequest = FastifyRequest & { actor?: UnifiedActorContext };

function requireActor(request: AuditRequest): UnifiedActorContext {
  if (!request.actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未提供有效认证凭据');
  return request.actor;
}

function queryActor(actor: UnifiedActorContext): AuditQueryActor {
  return { projectScope: actor.projectScope };
}

function exportActor(actor: UnifiedActorContext): AuditExportActor {
  return { actorType: actor.actorType, actorId: actor.actorId, roles: actor.roles, projectScope: actor.projectScope };
}

/** 同一请求内导出与校验共用 requestId；缺失 x-request-id 时生成一次性标识，禁止留空审计。 */
function requestIdOf(request: AuditRequest): string {
  const header = request.headers['x-request-id'];
  const value = Array.isArray(header) ? header[0] : header;
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : `audit-api-${randomUUID()}`;
}

@Controller('api/v1/audit-logs')
@Public()
@UseGuards(SharedStaffAndEntrustAuthGuard, AuditAccessGuard)
export class AuditController {
  constructor(
    private readonly queryService: AuditQueryService,
    private readonly exportService: AuditExportService,
    private readonly integrityService: AuditIntegrityService,
  ) {}

  @Get()
  @AuditRequirePermission('audit:read')
  async list(@Req() request: AuditRequest, @Query() query: Record<string, unknown>) {
    const parsed = parseAuditListQuery(query);
    const page = await this.queryService.list(queryActor(requireActor(request)), parsed);
    return paginated(page.items, parsed.page, parsed.pageSize, page.total);
  }

  @Get(':auditId')
  @AuditRequirePermission('audit:read')
  async detail(@Req() request: AuditRequest, @Param() params: Record<string, string>) {
    return this.queryService.detail(queryActor(requireActor(request)), parseAuditDetailParams(params));
  }

  @Post('export')
  @HttpCode(200)
  @AuditRequirePermission('audit:export')
  async export(@Req() request: AuditRequest, @Body() body: unknown) {
    const actor = requireActor(request);
    extractIdempotencyKey(request.headers);
    const { filters, reason } = parseAuditExportBody(body);
    return this.exportService.export(exportActor(actor), filters, reason, requestIdOf(request));
  }

  @Post('verify')
  @HttpCode(200)
  @AuditRequirePermission('audit:verify')
  async verify(@Req() request: AuditRequest, @Body() body: unknown) {
    requireActor(request);
    extractIdempotencyKey(request.headers);
    return this.integrityService.verifyRange(parseAuditVerifyBody(body));
  }
}
