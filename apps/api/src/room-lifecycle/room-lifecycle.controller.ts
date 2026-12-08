import { Body, Controller, Get, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import { InternalAuthGuard, type AuthenticatedRequest } from '../auth/internal-auth.guard';
import { ProjectScopeSource, RequirePermission } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import {
  contractRenewalSchema, earlyTerminationSchema, roomExchangeSchema,
} from './room-lifecycle.contract.schemas';
import { RoomLifecycleEarlyTerminationService } from './room-lifecycle.early-termination.service';
import { RoomLifecycleEarnestService } from './room-lifecycle.earnest.service';
import { RoomLifecycleExchangeReadService } from './room-lifecycle.exchange-read.service';
import { RoomLifecycleExchangeService } from './room-lifecycle.exchange.service';
import { RoomLifecycleRenewalService } from './room-lifecycle.renewal.service';
import { earnestDepositSchema, settleEarnestDepositSchema, statusTransitionSchema } from './room-lifecycle.schemas';
import { RoomLifecycleStatusService } from './room-lifecycle.status.service';

const resolveRequestId = (req: AuthenticatedRequest): string => req.id || String(req.headers['x-request-id'] ?? 'req-local');

@Controller('api/v1')
@UseGuards(InternalAuthGuard)
export class RoomLifecycleController {
  constructor(
    private readonly statusService: RoomLifecycleStatusService,
    private readonly earnestService: RoomLifecycleEarnestService,
    private readonly renewalService: RoomLifecycleRenewalService,
    private readonly exchangeService: RoomLifecycleExchangeService,
    private readonly exchangeReadService: RoomLifecycleExchangeReadService,
    private readonly earlyTerminationService: RoomLifecycleEarlyTerminationService,
  ) {}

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

  @Post('rooms/:roomId/earnest-deposits')
  @HttpCode(201)
  @ProjectScopeSource({ kind: 'ROOM', from: 'params', key: 'roomId' })
  async receiveEarnestDeposit(@Req() req: AuthenticatedRequest, @Param('roomId') roomId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.earnestService.receiveDeposit(roomId, earnestDepositSchema.parse(body), idempotencyKey, req.actor, resolveRequestId(req));
  }

  @Post('earnest-deposits/:depositId/settle')
  @HttpCode(200)
  async settleEarnestDeposit(@Req() req: AuthenticatedRequest, @Param('depositId') depositId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.earnestService.settleDeposit(depositId, settleEarnestDepositSchema.parse(body), idempotencyKey, req.actor, resolveRequestId(req));
  }

  @Post('contracts/:contractId/renew')
  @HttpCode(201)
  async renewContract(@Req() req: AuthenticatedRequest, @Param('contractId') contractId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.renewalService.renewContract(contractId, contractRenewalSchema.parse(body), idempotencyKey, req.actor, resolveRequestId(req));
  }

  @Post('contracts/:contractId/exchange')
  @HttpCode(201)
  async exchangeContract(@Req() req: AuthenticatedRequest, @Param('contractId') contractId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.exchangeService.exchangeContract(contractId, roomExchangeSchema.parse(body), idempotencyKey, req.actor, resolveRequestId(req));
  }

  @Get('exchange-chains/:chainId')
  async getExchangeChain(@Req() req: AuthenticatedRequest, @Param('chainId') chainId: string) {
    return this.exchangeReadService.getExchangeChain(chainId, req.actor);
  }

  @Post('contracts/:contractId/early-termination')
  @HttpCode(201)
  async triggerEarlyTermination(@Req() req: AuthenticatedRequest, @Param('contractId') contractId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.earlyTerminationService.earlyTermination(contractId, earlyTerminationSchema.parse(body), idempotencyKey, req.actor, resolveRequestId(req));
  }
}
