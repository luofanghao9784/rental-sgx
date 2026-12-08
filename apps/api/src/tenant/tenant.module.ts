import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { PrismaService } from '../common/prisma.service';
import { TenantDetailService } from './tenant-detail.service';
import { TenantReadController } from './tenant-read.controller';
import { TenantReadService } from './tenant-read.service';

export interface TenantModuleOptions { clock?: ClockPort }

@Module({})
export class TenantModule {
  static forRoot(options: TenantModuleOptions = {}): DynamicModule {
    return {
      module: TenantModule,
      controllers: [TenantReadController],
      providers: [
        PrismaService,
        InternalAuthGuard,
        TenantReadService,
        TenantDetailService,
        { provide: CLOCK_PORT, useValue: options.clock ?? new SystemClock() },
      ],
    };
  }
}
