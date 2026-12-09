import { Body, Controller, Get, HttpCode, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import { InternalAuthGuard, type AuthenticatedRequest } from '../auth/internal-auth.guard';
import { ProjectScopeSource, RequirePermission } from '../auth/rbac.guards';
import { extractIdempotencyKey } from '../common/concurrency';
import { ContractParamsService, type ContractParamsPayload } from './contract-params.service';
import { ContractParamsWriteService } from './contract-params-write.service';
import { ContractWriteService } from './contract-write.service';
import { ContractLifecycleService } from './contract-lifecycle.service';
import { contractIdSchema, contractLifecycleBodySchema, contractParamsUpdateBodySchema, createContractBodySchema, housingFilingTransitionBodySchema, policeFilingUpdateBodySchema } from './contract.schemas';
import { HousingFilingService } from './housing-filing.service';
import { PoliceFilingService } from './police-filing.service';

@Controller('api/v1')
@UseGuards(InternalAuthGuard)
export class ContractController {
  constructor(
    private readonly contractParamsService: ContractParamsService,
    private readonly contractParamsWriteService: ContractParamsWriteService,
    private readonly contractWriteService: ContractWriteService,
    private readonly housingFilingService: HousingFilingService,
    private readonly policeFilingService: PoliceFilingService,
    private readonly contractLifecycleService: ContractLifecycleService,
  ) {}

  // RQ-006 §6.1：最新合同参数配置与版本流水；contract:read + 项目范围守卫（跨项目统一 403 AUTH_FORBIDDEN）。
  @Get('projects/:projectId/contract-params')
  @RequirePermission('contract:read')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  async getProjectContractParams(@Param('projectId') projectId: string): Promise<ContractParamsPayload> {
    return this.contractParamsService.getProjectContractParams(projectId);
  }

  // RQ-006 §5.2：写接口强制 Idempotency-Key（≥16）+ expectedVersion CAS + 同事务版本流水/审计。
  @Put('projects/:projectId/contract-params')
  @RequirePermission('contract:write')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  async updateProjectContractParams(@Req() req: AuthenticatedRequest, @Param('projectId') projectId: string, @Body() body: unknown): Promise<ContractParamsPayload> {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.contractParamsWriteService.updateProjectContractParams(projectId, contractParamsUpdateBodySchema.parse(body), idempotencyKey, req.actor, req.id);
  }

  // RQ-006 §5.2/§6.1：参数化签约（room+household 双锁、参数快照、扫描件绑定、定金核销、锁价、房态 CHECK_IN、审计）。
  @Post('projects/:projectId/contracts')
  @RequirePermission('contract:write')
  @ProjectScopeSource({ kind: 'PROJECT', from: 'params', key: 'projectId' })
  async createContract(@Req() req: AuthenticatedRequest, @Param('projectId') projectId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.contractWriteService.createContract(projectId, createContractBodySchema.parse(body), idempotencyKey, req.actor, req.id);
  }

  // RQ-006 §4.2/§5.2：住建五态流转（合同级锁 + 幂等 + expectedVersion CAS + 同事务流水/审计）。
  @Post('contracts/:contractId/housing-filing/transitions')
  @HttpCode(200)
  @RequirePermission('contract:housing_filing')
  async transitionHousingFiling(@Req() req: AuthenticatedRequest, @Param('contractId') contractId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.housingFilingService.transitionHousingFiling(contractIdSchema.parse(contractId), housingFilingTransitionBodySchema.parse(body), idempotencyKey, req.actor, req.id);
  }

  // RQ-006 §4.2/§5.2：公安备案只记状态（不对接平台）；合同级锁 + 幂等 + expectedVersion CAS + 同事务留痕/审计。
  @Put('contracts/:contractId/police-filing')
  @HttpCode(200)
  @RequirePermission('contract:police_filing')
  async updatePoliceFiling(@Req() req: AuthenticatedRequest, @Param('contractId') contractId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.policeFilingService.updatePoliceFiling(contractIdSchema.parse(contractId), policeFilingUpdateBodySchema.parse(body), idempotencyKey, req.actor, req.id);
  }
  // RQ-006 §4.2/§5.2：生命周期 AMEND/RENEW/TERMINATE/RESCIND（合同级锁 + 幂等 + CAS + 同事务留痕/审计）。
  @Post('contracts/:contractId/lifecycle')
  @HttpCode(200)
  @RequirePermission('contract:write')
  async applyContractLifecycle(@Req() req: AuthenticatedRequest, @Param('contractId') contractId: string, @Body() body: unknown) {
    const idempotencyKey = extractIdempotencyKey(req.headers);
    return this.contractLifecycleService.applyLifecycle(contractIdSchema.parse(contractId), contractLifecycleBodySchema.parse(body), idempotencyKey, req.actor, req.id);
  }
}