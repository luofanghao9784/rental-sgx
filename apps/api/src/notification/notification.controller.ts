import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { InternalRoleCode, NotificationType } from '@prisma/client';
import { z } from 'zod';
import { InternalAuthGuard, type AuthenticatedRequest } from '../auth/internal-auth.guard';
import { DomainHttpException, paginated } from '../common/http-envelope';
import { NotificationSchedulerService } from './notification.service';

const ADMIN_ROLES: readonly InternalRoleCode[] = ['BUSINESS_MANAGER', 'REGIONAL_MANAGER'];
const scanSchema = z.object({ projectId: z.string().uuid(), types: z.array(z.string()).optional(), dryRun: z.boolean().optional() });
const ackSchema = z.object({ expectedVersion: z.number().int().min(0) });
const querySchema = z.object({ projectId: z.string().uuid().optional(), type: z.string().optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(20) });

function requireAdmin(req: AuthenticatedRequest) {
  if (!req.actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
  if (!req.actor.roles.some((r) => ADMIN_ROLES.includes(r))) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '仅管理员可执行通知调度操作');
  return req.actor;
}

function requireIdem(key?: string): void {
  const t = key?.trim() ?? '';
  if (!t) throw new DomainHttpException(400, 'IDEMPOTENCY_KEY_REQUIRED', '缺少 Idempotency-Key 请求头');
  if (t.length < 16) throw new DomainHttpException(400, 'IDEMPOTENCY_KEY_TOO_SHORT', 'Idempotency-Key 长度至少 16 个字符');
}

@Controller('api/v1/notifications')
@UseGuards(InternalAuthGuard)
export class NotificationController {
  constructor(private readonly service: NotificationSchedulerService) {}

  @Post('scan')
  @HttpCode(200)
  async scan(@Req() req: AuthenticatedRequest, @Headers('idempotency-key') idemKey: string | undefined, @Body() body: unknown) {
    const actor = requireAdmin(req);
    requireIdem(idemKey);
    const p = scanSchema.parse(body);
    if (actor.projectScope.mode === 'ASSIGNED_PROJECTS' && !actor.projectScope.projectIds.includes(p.projectId)) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权触发该项目通知扫描');
    return this.service.scanProject(p.projectId, { types: p.types as NotificationType[] | undefined, dryRun: p.dryRun });
  }

  @Get('dispatches')
  async dispatches(@Req() req: AuthenticatedRequest, @Query() query: Record<string, unknown>) {
    const actor = requireAdmin(req), q = querySchema.parse(query);
    const { items, total } = await this.service.listDispatches(actor.projectScope, { projectId: q.projectId, type: q.type as NotificationType | undefined, page: q.page, pageSize: q.pageSize });
    return paginated(items, q.page, q.pageSize, total);
  }

  @Get('alerts')
  async alerts(@Req() req: AuthenticatedRequest, @Query() query: Record<string, unknown>) {
    const actor = requireAdmin(req), q = querySchema.parse(query);
    const { items, total } = await this.service.listAlerts(actor.projectScope, { projectId: q.projectId, page: q.page, pageSize: q.pageSize });
    return paginated(items, q.page, q.pageSize, total);
  }

  @Patch('alerts/:alertId/ack')
  async ack(@Req() req: AuthenticatedRequest, @Param('alertId') alertId: string, @Headers('idempotency-key') idemKey: string | undefined, @Body() body: unknown) {
    const actor = requireAdmin(req);
    requireIdem(idemKey);
    return this.service.ackAlert(alertId, actor.staffId, actor.projectScope, ackSchema.parse(body).expectedVersion);
  }
}
