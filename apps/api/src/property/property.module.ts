import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { InMemoryIdempotencyStore } from '../common/concurrency';
import { PrismaService } from '../common/prisma.service';
import { PropertyReadController } from './property-read.controller';
import { PropertyReadService } from './property-read.service';
import { PropertyWriteController } from './property-write.controller';
import { PropertyWriteService, PROPERTY_IDEMPOTENCY_STORE } from './property-write.service';

export interface PropertyModuleOptions {
  clock?: ClockPort;
}

@Module({})
export class PropertyModule {
  static forRoot(options: PropertyModuleOptions = {}): DynamicModule {
    return {
      module: PropertyModule,
      controllers: [PropertyReadController, PropertyWriteController],
      providers: [
        PrismaService,
        InternalAuthGuard,
        PropertyReadService,
        PropertyWriteService,
        AuditLogWriter,
        { provide: PROPERTY_IDEMPOTENCY_STORE, useValue: new InMemoryIdempotencyStore() },
        { provide: CLOCK_PORT, useValue: options.clock ?? new SystemClock() },
      ],
    };
  }
}
