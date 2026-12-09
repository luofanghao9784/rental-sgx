import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { PII_CRYPTO_PORT } from '@sgx/domain-rules/masking-guard';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { AuthPiiCryptoAdapter } from '../auth/staff-pii-crypto';
import { RbacPermissionGuard } from '../auth/rbac.guards';
import { PrismaService } from '../common/prisma.service';
import { InternalBillingController } from './billing.controller';
import { InternalBillingFinanceController } from './billing-finance.controller';
import { BillingEnterpriseBillService } from './billing-enterprise-bill.service';
import { BillingEnterpriseCollectionService } from './billing-enterprise-collection.service';
import { BillingFinanceService } from './billing-finance.service';
import { BillingLandlordPayableService } from './billing-landlord-payable.service';
import { BillingService } from './billing.service';

export interface BillingModuleOptions {
  clock?: ClockPort;
}

@Module({})
export class BillingModule {
  static forRoot(options: BillingModuleOptions = {}): DynamicModule {
    const clock = options.clock ?? new SystemClock();
    return {
      module: BillingModule,
      controllers: [InternalBillingController, InternalBillingFinanceController],
      providers: [
        PrismaService, { provide: CLOCK_PORT, useValue: clock }, { provide: PII_CRYPTO_PORT, useClass: AuthPiiCryptoAdapter },
        AuditLogWriter, InternalAuthGuard, RbacPermissionGuard, BillingService, BillingFinanceService, BillingLandlordPayableService, BillingEnterpriseBillService, BillingEnterpriseCollectionService,
      ],
      exports: [BillingService, CLOCK_PORT],
    };
  }
}
