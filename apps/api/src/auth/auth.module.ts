import { DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { CLOCK_PORT, type ClockPort, SystemClock } from '@sgx/domain-rules/clock';
import { PrismaService } from '../common/prisma.service';
import { AuthController, StaffStatusController } from './auth.controller';
import { AuthService } from './auth.service';
import { InternalAuthGuard } from './internal-auth.guard';

@Module({})
export class AuthModule {
  static forRoot(clock?: ClockPort): DynamicModule {
    return {
      module: AuthModule,
      controllers: [AuthController, StaffStatusController],
      providers: [PrismaService, { provide: CLOCK_PORT, useValue: clock ?? new SystemClock() }, AuthService, InternalAuthGuard, { provide: APP_GUARD, useClass: InternalAuthGuard }],
      exports: [AuthService, CLOCK_PORT],
    };
  }
}
