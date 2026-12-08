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
  FILES_DEV_STREAM_TOKEN_SECRET,
  FILES_OBJECT_STORAGE_PORT,
  FILES_POLICY_CONFIG,
  FILES_STREAM_TOKEN_SECRET,
  type FileCapabilitySwitches,
} from './files.constants';
import { FileAssetBindingService } from './file-asset-binding.service';
import { FilesDownloadService } from './files.download.service';
import { FilesLifecycleService } from './files.lifecycle.service';
import { FilesOriginalGrantService } from './files.original-grant.service';
import { FilesService } from './files.service';
import { InMemoryObjectStorage } from './object-storage.memory';
import { FilesScanController } from './files-scan.controller';
import { ProjectFileLifecycleController } from './files.lifecycle.controller';
import { FilesStreamController } from './files.stream.controller';
import { ProjectFilesController } from './project-files.controller';

export interface FilesModuleOptions {
  clock?: ClockPort;
  storagePort?: ObjectStoragePort;
  policyConfig?: FileStoragePolicyConfig;
  capabilitySwitches?: Partial<FileCapabilitySwitches>;
  auditWriter?: AuditLogWriter;
  streamTokenSecret?: string;
}
@Module({})
export class FilesModule {
  static forRoot(options: FilesModuleOptions = {}): DynamicModule {
    const clock = options.clock ?? new SystemClock();
    return {
      module: FilesModule,
      imports: [AuditModule.forRoot({ clock })],
      controllers: [FilesScanController, FilesStreamController, ProjectFileLifecycleController, ProjectFilesController],
      providers: [
        PrismaService,
        { provide: CLOCK_PORT, useValue: clock },
        { provide: FILES_OBJECT_STORAGE_PORT, useValue: options.storagePort ?? new InMemoryObjectStorage() },
        { provide: FILES_POLICY_CONFIG, useValue: options.policyConfig ?? FILES_DEFAULT_POLICY_CONFIG },
        { provide: FILES_CAPABILITY_SWITCHES, useValue: { ...FILES_DEFAULT_CAPABILITY_SWITCHES, ...options.capabilitySwitches } },
        { provide: FILES_STREAM_TOKEN_SECRET, useValue: options.streamTokenSecret ?? process.env.FILES_STREAM_TOKEN_SECRET ?? FILES_DEV_STREAM_TOKEN_SECRET },
        FilesService,
        FilesDownloadService,
        FilesLifecycleService,
        FilesOriginalGrantService,
        FileAssetBindingService,
        SharedStaffAndEntrustAuthGuard,
        RbacPermissionGuard,
        ProjectScopeGuard,
        ...(options.auditWriter ? [{ provide: AuditLogWriter, useValue: options.auditWriter }] : []),
      ],
      exports: [CLOCK_PORT, FILES_OBJECT_STORAGE_PORT, FILES_POLICY_CONFIG, FILES_CAPABILITY_SWITCHES, FilesService, FilesLifecycleService, FilesOriginalGrantService, FileAssetBindingService],
    };
  }
}
