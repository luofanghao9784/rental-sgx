import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { InMemoryIdempotencyStore } from '../common/concurrency';
import { PrismaService } from '../common/prisma.service';
import { FileAssetBindingService } from '../files/file-asset-binding.service';
import { ContractController } from './contract.controller';
import { ContractParamsService } from './contract-params.service';
import { CONTRACT_IDEMPOTENCY_STORE, ContractParamsWriteService } from './contract-params-write.service';
import { ContractWriteService } from './contract-write.service';

export interface ContractsModuleOptions {
  clock?: ClockPort;
}

/** RQ-006 合同模块：参数化签约、住建/公安备案与生命周期（写服务在后续堆叠层注入）。 */
@Module({})
export class ContractsModule {
  static forRoot(options: ContractsModuleOptions = {}): DynamicModule {
    return {
      module: ContractsModule,
      controllers: [ContractController],
      providers: [
        PrismaService,
        InternalAuthGuard,
        AuditLogWriter,
        ContractParamsService,
        ContractParamsWriteService,
        ContractWriteService,
        FileAssetBindingService,
        { provide: CONTRACT_IDEMPOTENCY_STORE, useValue: new InMemoryIdempotencyStore() },
        { provide: CLOCK_PORT, useValue: options.clock ?? new SystemClock() },
      ],
    };
  }
}
