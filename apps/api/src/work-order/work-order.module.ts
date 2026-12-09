import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { ProjectScopeGuard, RbacPermissionGuard } from '../auth/rbac.guards';
import { PrismaService } from '../common/prisma.service';
import { SharedStaffAndEntrustAuthGuard } from '../external-auth/external-auth.guards';
import { FileAssetBindingService } from '../files/file-asset-binding.service';
import { InternalWorkOrdersController, SharedWorkOrdersController } from './work-order.controller';
import { WorkOrderService } from './work-order.service';

export interface WorkOrderModuleOptions {
  clock?: ClockPort;
}

@Module({})
export class WorkOrderModule {
  static forRoot(options: WorkOrderModuleOptions = {}): DynamicModule {
    return {
      module: WorkOrderModule,
      controllers: [InternalWorkOrdersController, SharedWorkOrdersController],
      providers: [
        PrismaService,
        InternalAuthGuard,
        RbacPermissionGuard,
        ProjectScopeGuard,
        SharedStaffAndEntrustAuthGuard,
        FileAssetBindingService,
        AuditLogWriter,
        WorkOrderService,
        { provide: CLOCK_PORT, useValue: options.clock ?? new SystemClock() },
      ],
      exports: [WorkOrderService, CLOCK_PORT],
    };
  }
}
