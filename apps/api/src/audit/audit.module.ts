import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { PrismaService } from '../common/prisma.service';
import { SharedStaffAndEntrustAuthGuard } from '../external-auth/external-auth.guards';
import { AuditAccessGuard } from './audit-access.guard';
import { AuditController } from './audit.controller';
import { AUDIT_EXPORT_ENABLED, AuditExportService } from './audit-export.service';
import { AuditIntegrityService } from './audit-integrity.service';
import { AuditLogWriter } from './audit-log.writer';
import { AuditQueryService } from './audit-query.service';

export interface AuditModuleOptions {
  clock?: ClockPort;
  /** 导出开关；缺省读环境变量 AUDIT_EXPORT_ENABLED，TBD-AUDIT-03 拍板前默认关闭。 */
  exportEnabled?: boolean;
}

/** 审计日志装配：请求级守卫依赖的 PrismaService 与业务时钟在此统一提供，服务对上层模块导出。 */
@Module({})
export class AuditModule {
  static forRoot(options: AuditModuleOptions = {}): DynamicModule {
    const exportEnabled = options.exportEnabled ?? process.env.AUDIT_EXPORT_ENABLED === 'true';
    return {
      module: AuditModule,
      controllers: [AuditController],
      providers: [
        PrismaService,
        SharedStaffAndEntrustAuthGuard,
        AuditAccessGuard,
        { provide: CLOCK_PORT, useValue: options.clock ?? new SystemClock() },
        { provide: AUDIT_EXPORT_ENABLED, useValue: exportEnabled },
        AuditLogWriter,
        AuditIntegrityService,
        AuditQueryService,
        AuditExportService,
      ],
      exports: [AuditLogWriter, AuditIntegrityService, AuditQueryService, AuditExportService],
    };
  }
}
