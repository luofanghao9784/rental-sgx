import { Body, Controller, Get, HttpCode, Param, Put, Req, UseGuards } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Public } from '../auth/auth.constants';
import { InternalAuthGuard, type AuthenticatedRequest } from '../auth/internal-auth.guard';
import { ProjectScopeGuard, ProjectScopeSource, RbacPermissionGuard, RequirePermission } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import type { UnifiedActorContext } from '../external-auth/external-auth.constants';
import { SharedPropertyReadAuthGuard } from '../external-auth/external-auth.guards';
import { MeterTariffService } from './meter-tariff.service';
import { meterTariffUpdateSchema } from './smart-meter.schemas';
import { SmartMeterReadService } from './smart-meter-read.service';

type SharedReadRequest = FastifyRequest & { actor?: UnifiedActorContext };

@Controller('api/v1')
export class SmartMeterController {
  constructor(
    private readonly readService: SmartMeterReadService,
    private readonly tariffService: MeterTariffService,
  ) {}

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

  /** RQ-009 §6.2 PUT /projects/:projectId/meter-tariff-rules：三级电价配置（smart_meter:config 待签字）。 */
  @Put('projects/:projectId/meter-tariff-rules')
  @HttpCode(200)
  @UseGuards(InternalAuthGuard, RbacPermissionGuard, ProjectScopeGuard)
  @RequirePermission('smart_meter:config')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  updateMeterTariff(
    @Param('projectId') projectId: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ) {
    const input = meterTariffUpdateSchema.parse(body);
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.tariffService.updateTariff(projectId, input, idempotencyKey, req.actor, req.id ?? 'req-local');
  }
}
