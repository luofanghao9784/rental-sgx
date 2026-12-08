import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { PrismaService } from '../common/prisma.service';
import { PricingController } from './pricing.controller';
import { PricingReadService } from './pricing-read.service';

export interface PricingModuleOptions {
  clock?: ClockPort;
}

/** RQ-003 定价模块：三级规则配置与房间定价读写（写服务在后续堆叠层注入）。 */
@Module({})
export class PricingModule {
  static forRoot(options: PricingModuleOptions = {}): DynamicModule {
    return {
      module: PricingModule,
      controllers: [PricingController],
      providers: [
        PrismaService,
        InternalAuthGuard,
        PricingReadService,
        { provide: CLOCK_PORT, useValue: options.clock ?? new SystemClock() },
      ],
    };
  }
}
