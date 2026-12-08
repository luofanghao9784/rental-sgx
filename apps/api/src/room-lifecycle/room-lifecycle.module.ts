import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { AuditModule } from '../audit/audit.module';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { InMemoryIdempotencyStore } from '../common/concurrency';
import { PrismaService } from '../common/prisma.service';
import { RoomLifecycleController } from './room-lifecycle.controller';
import { RoomLifecycleEarnestService } from './room-lifecycle.earnest.service';
import { CHECKOUT_SETTLEMENT_READ_PORT, UnavailableCheckoutSettlementReadPort, type CheckoutSettlementReadPort } from './room-lifecycle.ports';
import { RoomLifecycleStatusService, ROOM_LIFECYCLE_IDEMPOTENCY_STORE } from './room-lifecycle.status.service';

export interface RoomLifecycleModuleOptions {
  clock?: ClockPort;
  checkoutSettlement?: CheckoutSettlementReadPort;
}

@Module({})
export class RoomLifecycleModule {
  static forRoot(options: RoomLifecycleModuleOptions = {}): DynamicModule {
    const clock = options.clock ?? new SystemClock();
    return {
      module: RoomLifecycleModule,
      imports: [AuditModule.forRoot({ clock })],
      controllers: [RoomLifecycleController],
      providers: [
        PrismaService,
        InternalAuthGuard,
        RoomLifecycleStatusService,
        RoomLifecycleEarnestService,
        { provide: ROOM_LIFECYCLE_IDEMPOTENCY_STORE, useValue: new InMemoryIdempotencyStore() },
        { provide: CHECKOUT_SETTLEMENT_READ_PORT, useValue: options.checkoutSettlement ?? new UnavailableCheckoutSettlementReadPort() },
        { provide: CLOCK_PORT, useValue: clock },
      ],
    };
  }
}