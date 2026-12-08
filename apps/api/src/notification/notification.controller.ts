import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { InternalRoleCode, NotificationType } from '@prisma/client';
import { z } from 'zod';
import type { InternalActorContext } from '../auth/auth.constants';
import { InternalAuthGuard, type AuthenticatedRequest } from '../auth/internal-auth.guard';
import { DomainHttpException, paginated } from '../common/http-envelope';
import { NotificationSchedulerService } from './notification.service';

const ADMIN_ROLES: readonly InternalRoleCode[] = ['BUSINESS_MANAGER', 'REGIONAL_MANAGER'];
const scanSchema = z.object({ projectId: z.string().uuid(), types: z.array(z.string()).optional(), dryRun: z.boolean().optional() });
const ackSchema = z.object({ expectedVersion: z.number().int().min(0) });
const querySchema = z.object({ projectId: z.string().uuid().optional(), type: z.string().optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(20) });

function requireAdmin(req: AuthenticatedRequest): InternalActorContext {
  const actor = req.actor;
  if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
  if (!actor.roles.some((r) => ADMIN_ROLES.includes(r))) throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '仅管理员可执行通知调度操作');
  return actor;
}

function requireIdempotencyKey(key?: string): void {
  const trimmed = key?.trim() ?? '';
  if (!trimmed) throw new DomainHttpException(400, 'IDEMPOTENCY_KEY_REQUIRED', '缺少 Idempotency-Key 请求头');
  if (trimmed.length < 16) throw new DomainHttpException(400, 'IDEMPOTENCY_KEY_TOO_SHORT', 'Idempotency-Key 长度至少 16 个字符');
}

@Controller('api/v1/notifications')
@UseGuards(InternalAuthGuard)
export class NotificationController {
  constructor(private readonly service: NotificationSchedulerService) {}

  @Post('scan')
  @HttpCode(200)
  async scan(@Req() req: AuthenticatedRequest, @Headers('idempotency-key') idemKey: string | undefined, @Body() body: unknown) {
    const actor = requireAdmin(req);
    requireIdempotencyKey(idemKey);
    const parsed = scanSchema.parse(body);
    if (actor.projectScope.mode === 'ASSIGNED_PROJECTS' && !actor.projectScope.projectIds.includes(parsed.projectId)) {
      throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权触发该项目通知扫描');
    }
    return this.service.scanProject(parsed.projectId, { types: parsed.types as NotificationType[] | undefined, dryRun: parsed.dryRun });
  }

  @Get('dispatches')
  async dispatches(@Req() req: AuthenticatedRequest, @Query() query: Record<string, unknown>) {
    const actor = requireAdmin(req);
    const q = querySchema.parse(query);
    const { items, total } = await this.service.listDispatches(actor.projectScope, { projectId: q.projectId, type: q.type as NotificationType | undefined, page: q.page, pageSize: q.pageSize });
    return paginated(items, q.page, q.pageSize, total);
  }

  @Get('alerts')
  async alerts(@Req() req: AuthenticatedRequest, @Query() query: Record<string, unknown>) {
    const actor = requireAdmin(req);
    const q = querySchema.parse(query);
    const { items, total } = await this.service.listAlerts(actor.projectScope, { projectId: q.projectId, page: q.page, pageSize: q.pageSize });
    return paginated(items, q.page, q.pageSize, total);
  }

  @Patch('alerts/:alertId/ack')
  async ack(@Req() req: AuthenticatedRequest, @Param('alertId') alertId: string, @Headers('idempotency-key') idemKey: string | undefined, @Body() body: unknown) {
    const actor = requireAdmin(req);
    requireIdempotencyKey(idemKey);
    const parsed = ackSchema.parse(body);
    return this.service.ackAlert(alertId, actor.staffId, actor.projectScope, parsed.expectedVersion);
  }
}
