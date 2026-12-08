import { Body, Controller, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import { InternalAuthGuard, type AuthenticatedRequest } from '../auth/internal-auth.guard';
import { ProjectScopeSource, RequirePermission } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import { assertNoVacantDays, buildingCreateSchema, projectCreateSchema, roomCreateSchema, toRoomCreateCommand } from './property-write.schemas';
import { PropertyWriteService } from './property-write.service';

@Controller('api/v1')
@UseGuards(InternalAuthGuard)
export class PropertyWriteController {
  constructor(private readonly service: PropertyWriteService) {}

  @Post('projects')
  @HttpCode(201)
  @RequirePermission('project:create')
  async createProject(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    assertNoVacantDays(body);
    return this.service.createProject(projectCreateSchema.parse(body), idempotencyKey, req.actor);
  }

  @Post('projects/:projectId/buildings')
  @HttpCode(201)
  @RequirePermission('room:write')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  async createBuilding(@Req() req: AuthenticatedRequest, @Param('projectId') projectId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    assertNoVacantDays(body);
    return this.service.createBuilding(projectId, buildingCreateSchema.parse(body), idempotencyKey);
  }

  @Post('projects/:projectId/rooms')
  @HttpCode(201)
  @RequirePermission('room:write')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  async createRooms(@Req() req: AuthenticatedRequest, @Param('projectId') projectId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    assertNoVacantDays(body);
    return this.service.createRooms(projectId, toRoomCreateCommand(roomCreateSchema.parse(body)), idempotencyKey);
  }
}
