import { Controller, Get, Param, Req, UseGuards } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { ProjectScopeGuard, ProjectScopeSource } from '../auth/rbac.guards';
import type { UnifiedActorContext } from '../external-auth/external-auth.constants';
import { SharedPropertyReadAuthGuard } from '../external-auth/external-auth.guards';
import { SmartMeterReadService } from './smart-meter-read.service';

type SharedReadRequest = FastifyRequest & { actor?: UnifiedActorContext };

@Controller('api/v1')
export class SmartMeterController {
  constructor(private readonly readService: SmartMeterReadService) {}

  /** RQ-009 §6.2 GET /rooms/:roomId/smart-meter：内部员工或本人房间租客/委托只读主体。 */
  @Get('rooms/:roomId/smart-meter')
  @UseGuards(SharedPropertyReadAuthGuard, ProjectScopeGuard)
  @ProjectScopeSource({ kind: 'ROOM', from: 'params', key: 'roomId' })
  getRoomSmartMeter(@Param('roomId') roomId: string, @Req() req: SharedReadRequest) {
    return this.readService.getRoomSmartMeter(roomId, req.actor);
  }
}
