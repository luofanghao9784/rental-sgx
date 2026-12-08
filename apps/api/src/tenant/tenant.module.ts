import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { PII_CRYPTO_PORT, type PiiCryptoPort } from '@sgx/domain-rules/masking-guard';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { AuthPiiCryptoAdapter } from '../auth/staff-pii-crypto';
import { PrismaService } from '../common/prisma.service';
import { FileAssetBindingService } from '../files/file-asset-binding.service';
import { TenantDetailService } from './tenant-detail.service';
import { TenantReadController } from './tenant-read.controller';
import { TenantReadService } from './tenant-read.service';

export interface TenantModuleOptions { clock?: ClockPort; piiCrypto?: PiiCryptoPort }

@Module({})
export class TenantModule {
  static forRoot(options: TenantModuleOptions = {}): DynamicModule {
    return {
      module: TenantModule,
      controllers: [TenantReadController],
      providers: [
        PrismaService,
        InternalAuthGuard,
        TenantReadService,
        TenantDetailService,
        AuditLogWriter,
        FileAssetBindingService,
        { provide: CLOCK_PORT, useValue: options.clock ?? new SystemClock() },
        { provide: PII_CRYPTO_PORT, useValue: options.piiCrypto ?? new AuthPiiCryptoAdapter() },
      ],
    };
  }
}
