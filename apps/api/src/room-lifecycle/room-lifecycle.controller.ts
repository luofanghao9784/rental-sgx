import { Body, Controller, Get, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import { InternalAuthGuard, type AuthenticatedRequest } from '../auth/internal-auth.guard';
import { ProjectScopeSource, RequirePermission } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import { statusTransitionSchema } from './room-lifecycle.schemas';
import { RoomLifecycleStatusService } from './room-lifecycle.status.service';

const resolveRequestId = (req: AuthenticatedRequest): string => req.id || String(req.headers['x-request-id'] ?? 'req-local');

@Controller('api/v1')
@UseGuards(InternalAuthGuard)
export class RoomLifecycleController {
  constructor(private readonly statusService: RoomLifecycleStatusService) {}

  @Get('rooms/:roomId/status-history')
  @RequirePermission('room:read')
  @ProjectScopeSource({ kind: 'ROOM', from: 'params', key: 'roomId' })
  async getStatusHistory(@Req() req: AuthenticatedRequest, @Param('roomId') roomId: string) {
    return this.statusService.listStatusHistory(roomId, req.actor);
  }

  @Post('rooms/:roomId/status-transitions')
  @HttpCode(200)
  @ProjectScopeSource({ kind: 'ROOM', from: 'params', key: 'roomId' })
  async transitionStatus(@Req() req: AuthenticatedRequest, @Param('roomId') roomId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.statusService.transitionStatus(roomId, statusTransitionSchema.parse(body), idempotencyKey, req.actor, resolveRequestId(req));
  }
}
