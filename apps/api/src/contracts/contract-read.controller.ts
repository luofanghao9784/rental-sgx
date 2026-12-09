import { Controller, Get, Param, Req, UseGuards } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { Public } from '../auth/auth.constants';
import { SharedAuthRoute } from '../auth/rbac.guards';
import type { UnifiedActorContext } from '../external-auth/external-auth.constants';
import { SharedPropertyReadAuthGuard } from '../external-auth/external-auth.guards';
import { ContractReadService } from './contract-read.service';
import type { ContractDetailPayload } from './contract-signing';

type SharedRequest = FastifyRequest & { actor?: UnifiedActorContext };

/** RQ-006 §3.1：共享合同详情（内部员工 + 委托方只读 + TENANT 本人），细粒度判定在服务层。 */
@Controller('api/v1')
@Public()
@SharedAuthRoute()
@UseGuards(SharedPropertyReadAuthGuard)
export class ContractReadController {
  constructor(private readonly contractReadService: ContractReadService) {}

  @Get('contracts/:contractId')
  async getContractDetail(@Param('contractId') contractId: string, @Req() request: SharedRequest): Promise<ContractDetailPayload> {
    return this.contractReadService.getContractDetail(contractId, request.actor);
  }
}
