import { DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { CLOCK_PORT, type ClockPort, SystemClock } from '@sgx/domain-rules/clock';
import { PII_CRYPTO_PORT } from '@sgx/domain-rules/masking-guard';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { PrismaService } from '../common/prisma.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { InternalAuthGuard } from './internal-auth.guard';
import { ProjectScopeGuard, RbacPermissionGuard } from './rbac.guards';
import { StaffAdminController } from './staff-admin.controller';
import { AuthPiiCryptoAdapter } from './staff-pii-crypto';

@Module({})
export class AuthModule {
  static forRoot(clock?: ClockPort): DynamicModule {
    const resolvedClock = clock ?? new SystemClock();
    return {
      module: AuthModule,
      controllers: [AuthController, StaffAdminController],
      providers: [
        PrismaService,
        { provide: CLOCK_PORT, useValue: resolvedClock },
        { provide: PII_CRYPTO_PORT, useClass: AuthPiiCryptoAdapter },
        AuditLogWriter,
        AuthService,
        InternalAuthGuard,
        RbacPermissionGuard,
        ProjectScopeGuard,
        { provide: APP_GUARD, useClass: InternalAuthGuard },
        { provide: APP_GUARD, useClass: RbacPermissionGuard },
        { provide: APP_GUARD, useClass: ProjectScopeGuard },
      ],
      exports: [AuthService, CLOCK_PORT],
    };
  }
}
