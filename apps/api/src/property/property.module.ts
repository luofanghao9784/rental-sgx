import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { PrismaService } from '../common/prisma.service';
import { PropertyReadController } from './property-read.controller';
import { PropertyReadService } from './property-read.service';

export interface PropertyModuleOptions {
  clock?: ClockPort;
}

@Module({})
export class PropertyModule {
  static forRoot(options: PropertyModuleOptions = {}): DynamicModule {
    return {
      module: PropertyModule,
      controllers: [PropertyReadController],
      providers: [
        PrismaService,
        InternalAuthGuard,
        PropertyReadService,
        { provide: CLOCK_PORT, useValue: options.clock ?? new SystemClock() },
      ],
    };
  }
}
