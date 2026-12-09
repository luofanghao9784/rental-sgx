import { Body, Controller, Get, HttpCode, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Public } from '../auth/auth.constants';
import { InternalAuthGuard, type AuthenticatedRequest } from '../auth/internal-auth.guard';
import { ProjectScopeGuard, ProjectScopeSource, RbacPermissionGuard, RequirePermission } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import type { UnifiedActorContext } from '../external-auth/external-auth.constants';
import { SharedPropertyReadAuthGuard } from '../external-auth/external-auth.guards';
import { MeterPowerService } from './meter-power.service';
import { MeterReadingService } from './meter-reading.service';
import { MeterRechargeService } from './meter-recharge.service';
import { MeterTariffService } from './meter-tariff.service';
import { meterPowerControlSchema, meterRechargeSchema, meterSimulateReadingSchema, meterTariffUpdateSchema } from './smart-meter.schemas';
import { SmartMeterReadService } from './smart-meter-read.service';

type SharedReadRequest = FastifyRequest & { actor?: UnifiedActorContext };

@Controller('api/v1')
export class SmartMeterController {
  constructor(
    private readonly readService: SmartMeterReadService,
    private readonly tariffService: MeterTariffService,
    private readonly rechargeService: MeterRechargeService,
    private readonly powerService: MeterPowerService,
    private readonly readingService: MeterReadingService,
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

  /** RQ-009 §6.2 POST /smart-meters/:meterId/recharges：内部 FINANCE 或本人房 TENANT 充值（@Public 跳过全局内部员工守卫，由路由级共享守卫认证）。 */
  @Public()
  @Post('smart-meters/:meterId/recharges')
  @HttpCode(201)
  @UseGuards(SharedPropertyReadAuthGuard)
  rechargeMeter(@Param('meterId') meterId: string, @Body() body: unknown, @Req() req: SharedReadRequest) {
    const input = meterRechargeSchema.parse(body);
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.rechargeService.recharge(meterId, input, idempotencyKey, req.actor, req.id ?? 'req-local');
  }

  /** RQ-009 §6.2 POST /smart-meters/:meterId/power-control：手动控电（smart_meter:power_control 待签字 -> 403）。 */
  @Post('smart-meters/:meterId/power-control')
  @HttpCode(200)
  @UseGuards(InternalAuthGuard, RbacPermissionGuard)
  @RequirePermission('smart_meter:power_control')
  controlMeterPower(@Param('meterId') meterId: string, @Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const input = meterPowerControlSchema.parse(body);
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.powerService.controlPower(meterId, input, idempotencyKey, req.actor, req.id ?? 'req-local');
  }

  /** RQ-009 §6.2 POST /smart-meters/:meterId/simulate-reading：模拟桩读数扣费（权限待签字 -> 403）。 */
  @Post('smart-meters/:meterId/simulate-reading')
  @HttpCode(200)
  @UseGuards(InternalAuthGuard, RbacPermissionGuard)
  @RequirePermission('smart_meter:simulate_reading')
  simulateMeterReading(@Param('meterId') meterId: string, @Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const input = meterSimulateReadingSchema.parse(body);
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.readingService.simulateReading(meterId, input, idempotencyKey, req.actor, req.id ?? 'req-local');
  }
}