import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { ProjectScopeSource, RequirePermission } from '../auth/rbac.guards';
import { PropertyReadService, type RoomListFilters } from './property-read.service';

const roomListQuerySchema = z.object({
  buildingId: z.string().uuid().optional(),
  floor: z.coerce.number().int().min(1).optional(),
  layoutType: z.enum(['TWO_BEDROOM', 'THREE_BEDROOM']).optional(),
  status: z.enum(['UNCLEARED', 'AVAILABLE', 'OCCUPIED', 'CHECKING_OUT']).optional(),
  readiness: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === 'true')),
});
const roomDetailQuerySchema = z.object({ today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'today 必须为 YYYY-MM-DD').optional() });

@Controller('api/v1')
@UseGuards(InternalAuthGuard)
export class PropertyReadController {
  constructor(private readonly service: PropertyReadService) {}

  @Get('projects/:projectId')
  @RequirePermission('room:read')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  getProject(@Param('projectId') projectId: string) {
    return this.service.getProjectDetail(projectId);
  }

  @Get('projects/:projectId/rooms')
  @RequirePermission('room:read')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  listRooms(@Param('projectId') projectId: string, @Query() query: Record<string, unknown>) {
    return this.service.listRooms(projectId, roomListQuerySchema.parse(query) as RoomListFilters);
  }

  @Get('rooms/:roomId')
  @RequirePermission('room:read')
  @ProjectScopeSource({ kind: 'ROOM', from: 'params', key: 'roomId' })
  getRoom(@Param('roomId') roomId: string, @Query() query: Record<string, unknown>) {
    return this.service.getRoomDetail(roomId, roomDetailQuerySchema.parse(query).today);
  }

  @Get('projects/:projectId/handover-batches')
  @RequirePermission('room:read')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  listHandoverBatches(@Param('projectId') projectId: string) {
    return this.service.listHandoverBatches(projectId);
  }
}