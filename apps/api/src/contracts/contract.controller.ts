import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { ProjectScopeSource, RequirePermission } from '../auth/rbac.guards';
import { ContractParamsService, type ContractParamsPayload } from './contract-params.service';

@Controller('api/v1')
@UseGuards(InternalAuthGuard)
export class ContractController {
  constructor(private readonly contractParamsService: ContractParamsService) {}

  // RQ-006 §6.1：最新合同参数配置与版本流水；contract:read + 项目范围守卫（跨项目统一 403 AUTH_FORBIDDEN）。
  @Get('projects/:projectId/contract-params')
  @RequirePermission('contract:read')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  async getProjectContractParams(@Param('projectId') projectId: string): Promise<ContractParamsPayload> {
    return this.contractParamsService.getProjectContractParams(projectId);
  }
}
