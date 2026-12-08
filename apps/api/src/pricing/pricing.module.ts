import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { InMemoryIdempotencyStore } from '../common/concurrency';
import { PrismaService } from '../common/prisma.service';
import { PricingController } from './pricing.controller';
import { PricingReadService } from './pricing-read.service';
import { RoomPricingWriteService } from './pricing-room-write.service';
import { PRICING_IDEMPOTENCY_STORE, PricingRuleWriteService } from './pricing-rule-write.service';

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
        PricingRuleWriteService,
        RoomPricingWriteService,
        AuditLogWriter,
        { provide: PRICING_IDEMPOTENCY_STORE, useValue: new InMemoryIdempotencyStore() },
        { provide: CLOCK_PORT, useValue: options.clock ?? new SystemClock() },
      ],
    };
  }
}
