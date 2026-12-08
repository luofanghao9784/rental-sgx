import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { AuditModule } from '../audit/audit.module';
import { ProjectScopeGuard, RbacPermissionGuard } from '../auth/rbac.guards';
import type { FileStoragePolicyConfig, ObjectStoragePort } from '../file-storage/ports';
import { PrismaService } from '../common/prisma.service';
import { SharedStaffAndEntrustAuthGuard } from '../external-auth/external-auth.guards';
import {
  FILES_CAPABILITY_SWITCHES,
  FILES_DEFAULT_CAPABILITY_SWITCHES,
  FILES_DEFAULT_POLICY_CONFIG,
  FILES_OBJECT_STORAGE_PORT,
  FILES_POLICY_CONFIG,
  type FileCapabilitySwitches,
} from './files.constants';
import { FilesDownloadService } from './files.download.service';
import { FilesService } from './files.service';
import { InMemoryObjectStorage } from './object-storage.memory';
import { FilesScanController } from './files-scan.controller';
import { ProjectFilesController } from './project-files.controller';

export interface FilesModuleOptions {
  clock?: ClockPort;
  storagePort?: ObjectStoragePort;
  policyConfig?: FileStoragePolicyConfig;
  capabilitySwitches?: Partial<FileCapabilitySwitches>;
  auditWriter?: AuditLogWriter;
}
@Module({})
export class FilesModule {
  static forRoot(options: FilesModuleOptions = {}): DynamicModule {
    const clock = options.clock ?? new SystemClock();
    return {
      module: FilesModule,
      imports: [AuditModule.forRoot({ clock })],
      controllers: [FilesScanController, ProjectFilesController],
      providers: [
        PrismaService,
        { provide: CLOCK_PORT, useValue: clock },
        { provide: FILES_OBJECT_STORAGE_PORT, useValue: options.storagePort ?? new InMemoryObjectStorage() },
        { provide: FILES_POLICY_CONFIG, useValue: options.policyConfig ?? FILES_DEFAULT_POLICY_CONFIG },
        { provide: FILES_CAPABILITY_SWITCHES, useValue: { ...FILES_DEFAULT_CAPABILITY_SWITCHES, ...options.capabilitySwitches } },
        FilesService,
        FilesDownloadService,
        SharedStaffAndEntrustAuthGuard,
        RbacPermissionGuard,
        ProjectScopeGuard,
        ...(options.auditWriter ? [{ provide: AuditLogWriter, useValue: options.auditWriter }] : []),
      ],
      exports: [CLOCK_PORT, FILES_OBJECT_STORAGE_PORT, FILES_POLICY_CONFIG, FILES_CAPABILITY_SWITCHES, FilesService],
    };
  }
}
