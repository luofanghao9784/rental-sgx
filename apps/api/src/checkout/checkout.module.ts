import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { AuditModule } from '../audit/audit.module';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { InMemoryIdempotencyStore, type IdempotencyStorePort } from '../common/concurrency';
import { PrismaService } from '../common/prisma.service';
import { FileAssetBindingService } from '../files/file-asset-binding.service';
import { CheckoutApprovalService } from './checkout-approval.service';
import { CheckoutInspectionService } from './checkout-inspection.service';
import { CheckoutReadController } from './checkout-read.controller';
import { CheckoutReadService } from './checkout-read.service';
import { CheckoutRefundService } from './checkout-refund.service';
import { CheckoutSettlementService } from './checkout-settlement.service';
import { CheckoutWriteController } from './checkout-write.controller';
import { CHECKOUT_IDEMPOTENCY_STORE, CheckoutWriteService } from './checkout-write.service';

export interface CheckoutModuleOptions {
  clock?: ClockPort;
  idempotencyStore?: IdempotencyStorePort;
}

@Module({})
export class CheckoutModule {
  static forRoot(options: CheckoutModuleOptions = {}): DynamicModule {
    const clock = options.clock ?? new SystemClock();
    return {
      module: CheckoutModule,
      imports: [AuditModule.forRoot({ clock })],
      controllers: [CheckoutWriteController, CheckoutReadController],
      providers: [
        PrismaService,
        InternalAuthGuard,
        CheckoutWriteService,
        CheckoutInspectionService,
        CheckoutSettlementService,
        CheckoutApprovalService,
        CheckoutReadService,
        CheckoutRefundService,
        FileAssetBindingService,
        { provide: CHECKOUT_IDEMPOTENCY_STORE, useValue: options.idempotencyStore ?? new InMemoryIdempotencyStore() },
        { provide: CLOCK_PORT, useValue: clock },
      ],
    };
  }
}