import { Controller, Get, Param, Req, UseGuards } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Public } from '../auth/auth.constants';
import type { UnifiedActorContext } from '../external-auth/external-auth.constants';
import { SharedPropertyReadAuthGuard } from '../external-auth/external-auth.guards';
import { SmartMeterReadService } from './smart-meter-read.service';

type SharedReadRequest = FastifyRequest & { actor?: UnifiedActorContext };

@Controller('api/v1')
export class SmartMeterController {
  constructor(private readonly readService: SmartMeterReadService) {}

  /**
   * RQ-009 §6.2 GET /rooms/:roomId/smart-meter：内部员工或本人房间租客/委托只读主体。
   * @Public 跳过全局内部员工 JWT 守卫，由路由级共享守卫同时认证内部/外部主体；
   * 项目范围与读权限在服务层按 UnifiedActorContext 校验（跨项目/跨租客统一 403）。
   */
  @Public()
  @Get('rooms/:roomId/smart-meter')
  @UseGuards(SharedPropertyReadAuthGuard)
  getRoomSmartMeter(@Param('roomId') roomId: string, @Req() req: SharedReadRequest) {
    return this.readService.getRoomSmartMeter(roomId, req.actor);
  }
}
