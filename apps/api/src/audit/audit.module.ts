import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { PrismaService } from '../common/prisma.service';
import { AuditIntegrityService } from './audit-integrity.service';
import { AuditLogWriter } from './audit-log.writer';

export interface AuditModuleOptions {
  clock?: ClockPort;
}

@Module({})
export class AuditModule {
  static forRoot(options: AuditModuleOptions = {}): DynamicModule {
    return {
      module: AuditModule,
      providers: [
        PrismaService,
        AuditLogWriter,
        AuditIntegrityService,
        { provide: CLOCK_PORT, useValue: options.clock ?? new SystemClock() },
      ],
      exports: [AuditLogWriter, AuditIntegrityService],
    };
  }
}
