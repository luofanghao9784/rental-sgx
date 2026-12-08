import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Req, UseGuards } from '@nestjs/common';
import { InternalAuthGuard, type AuthenticatedRequest } from '../auth/internal-auth.guard';
import { ProjectScopeSource, RequirePermission } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import { assertNoRoomNumber, assertNoVacantDays, broadbandActionSchema, buildingCreateSchema, doorLockActionSchema, furnitureItemsReplaceSchema, handoverBatchCreateSchema, projectCreateSchema, roomCreateSchema, roomUpdateSchema, toRoomCreateCommand } from './property-write.schemas';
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

  @Patch('rooms/:roomId')
  @RequirePermission('room:write')
  @ProjectScopeSource({ kind: 'ROOM', from: 'params', key: 'roomId' })
  async updateRoom(@Req() req: AuthenticatedRequest, @Param('roomId') roomId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    // 房号不可变（409）优先于其它校验；vacant_days 只读（400）次之。
    assertNoRoomNumber(body);
    assertNoVacantDays(body);
    return this.service.updateRoom(roomId, roomUpdateSchema.parse(body), idempotencyKey);
  }

  @Put('rooms/:roomId/furniture-items')
  @RequirePermission('room:write')
  @ProjectScopeSource({ kind: 'ROOM', from: 'params', key: 'roomId' })
  async replaceFurnitureItems(@Req() req: AuthenticatedRequest, @Param('roomId') roomId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    assertNoVacantDays(body);
    return this.service.replaceFurnitureItems(roomId, furnitureItemsReplaceSchema.parse(body), idempotencyKey, req.actor, req.id);
  }

  @Get('rooms/:roomId/readiness')
  @RequirePermission('room:read')
  @ProjectScopeSource({ kind: 'ROOM', from: 'params', key: 'roomId' })
  async getRoomReadiness(@Param('roomId') roomId: string) {
    return this.service.getRoomReadiness(roomId);
  }

  @Post('rooms/:roomId/broadband/actions')
  @HttpCode(200)
  @RequirePermission('room:write')
  @ProjectScopeSource({ kind: 'ROOM', from: 'params', key: 'roomId' })
  async broadbandAction(@Req() req: AuthenticatedRequest, @Param('roomId') roomId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    assertNoVacantDays(body);
    return this.service.broadbandAction(roomId, broadbandActionSchema.parse(body), idempotencyKey, req.actor, req.id);
  }

  // RQ-002 §3.2：room:lock_manage 尚无已签字矩阵单元格，TBD-RQ002-09 拍板前 Guard 按 PENDING fail-closed（403）。
  @Post('rooms/:roomId/door-lock/grant')
  @HttpCode(200)
  @RequirePermission('room:lock_manage')
  @ProjectScopeSource({ kind: 'ROOM', from: 'params', key: 'roomId' })
  async grantDoorLock(@Req() req: AuthenticatedRequest, @Param('roomId') roomId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    assertNoVacantDays(body);
    return this.service.doorLockAction(roomId, 'GRANT', doorLockActionSchema.parse(body), idempotencyKey, req.actor, req.id);
  }

  @Post('rooms/:roomId/door-lock/revoke')
  @HttpCode(200)
  @RequirePermission('room:lock_manage')
  @ProjectScopeSource({ kind: 'ROOM', from: 'params', key: 'roomId' })
  async revokeDoorLock(@Req() req: AuthenticatedRequest, @Param('roomId') roomId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    assertNoVacantDays(body);
    return this.service.doorLockAction(roomId, 'REVOKE', doorLockActionSchema.parse(body), idempotencyKey, req.actor, req.id);
  }

  // RQ-002 §4.6/§6.2/#60：累计移交建筑面积台账批次登记（room:write + 项目范围 + 幂等键 + 台账锁与 Project.version CAS）。
  @Post('projects/:projectId/handover-batches')
  @HttpCode(201)
  @RequirePermission('room:write')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  async createHandoverBatch(@Req() req: AuthenticatedRequest, @Param('projectId') projectId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    assertNoVacantDays(body);
    return this.service.createHandoverBatch(projectId, handoverBatchCreateSchema.parse(body), idempotencyKey, req.actor, req.id);
  }
}