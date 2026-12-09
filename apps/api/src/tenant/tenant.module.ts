import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { PII_CRYPTO_PORT, type PiiCryptoPort } from '@sgx/domain-rules/masking-guard';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { ProjectScopeGuard, RbacPermissionGuard } from '../auth/rbac.guards';
import { AuthPiiCryptoAdapter } from '../auth/staff-pii-crypto';
import { InMemoryIdempotencyStore, type IdempotencyStorePort } from '../common/concurrency';
import { PrismaService } from '../common/prisma.service';
import { SharedStaffAndEntrustAuthGuard } from '../external-auth/external-auth.guards';
import { FileAssetBindingService } from '../files/file-asset-binding.service';
import { TenantDetailService } from './tenant-detail.service';
import { TenantReadAuthorizer } from './tenant-read.authorizer';
import { TenantReadController } from './tenant-read.controller';
import { TenantReadService } from './tenant-read.service';
import { TenantReviewAuthorizer } from './tenant-review.authorizer';
import { TenantReviewController } from './tenant-review.controller';
import { TenantReviewService } from './tenant-review.service';
import { TenantWriteController } from './tenant-write.controller';
import { TENANT_IDEMPOTENCY_STORE, TenantWriteService } from './tenant-write.service';

export interface TenantModuleOptions { clock?: ClockPort; piiCrypto?: PiiCryptoPort; idempotencyStore?: IdempotencyStorePort }

@Module({})
export class TenantModule {
  static forRoot(options: TenantModuleOptions = {}): DynamicModule {
    return {
      module: TenantModule,
      controllers: [TenantReadController, TenantReviewController, TenantWriteController],
      providers: [
        PrismaService,
        InternalAuthGuard,
        SharedStaffAndEntrustAuthGuard,
        RbacPermissionGuard,
        ProjectScopeGuard,
        TenantReadAuthorizer,
        TenantReadService,
        TenantDetailService,
        TenantWriteService,
        TenantReviewService,
        TenantReviewAuthorizer,
        AuditLogWriter,
        FileAssetBindingService,
        { provide: CLOCK_PORT, useValue: options.clock ?? new SystemClock() },
        { provide: PII_CRYPTO_PORT, useValue: options.piiCrypto ?? new AuthPiiCryptoAdapter() },
        { provide: TENANT_IDEMPOTENCY_STORE, useValue: options.idempotencyStore ?? new InMemoryIdempotencyStore() },
      ],
    };
  }
}
