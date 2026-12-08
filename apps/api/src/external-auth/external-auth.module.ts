import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, type ClockPort, SystemClock } from '@sgx/domain-rules/clock';
import { PrismaService } from '../common/prisma.service';
import { EXTERNAL_AUDIT_WRITER_PORT, EXTERNAL_CREDENTIAL_VERIFIER_PORT, type ExternalAuditWriterPort, type ExternalCredentialVerifierPort } from './external-auth.constants';
import { EntrustPartyAdminController, ExternalAuthController, ExternalSubjectAdminController } from './external-auth.controller';
import { ExternalAuthGuard, SharedPropertyReadAuthGuard, SharedStaffAndEntrustAuthGuard } from './external-auth.guards';
import { ExternalAuthService } from './external-auth.service';

@Module({})
export class ExternalAuthModule {
  static forRoot(options?: { clock?: ClockPort; verifier?: ExternalCredentialVerifierPort; auditWriter?: ExternalAuditWriterPort }): DynamicModule {
    return {
      module: ExternalAuthModule,
      controllers: [ExternalAuthController, ExternalSubjectAdminController, EntrustPartyAdminController],
      providers: [
        PrismaService, { provide: CLOCK_PORT, useValue: options?.clock ?? new SystemClock() },
        ...(options?.verifier ? [{ provide: EXTERNAL_CREDENTIAL_VERIFIER_PORT, useValue: options.verifier }] : []),
        ...(options?.auditWriter ? [{ provide: EXTERNAL_AUDIT_WRITER_PORT, useValue: options.auditWriter }] : []),
        ExternalAuthService, ExternalAuthGuard, SharedStaffAndEntrustAuthGuard, SharedPropertyReadAuthGuard,
      ],
      exports: [ExternalAuthService, ExternalAuthGuard, SharedStaffAndEntrustAuthGuard, SharedPropertyReadAuthGuard, CLOCK_PORT],
    };
  }
}
