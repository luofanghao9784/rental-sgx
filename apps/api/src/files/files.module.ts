import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import type { FileStoragePolicyConfig, ObjectStoragePort } from '../file-storage/ports';
import { PrismaService } from '../common/prisma.service';
import {
  FILES_CAPABILITY_SWITCHES,
  FILES_DEFAULT_CAPABILITY_SWITCHES,
  FILES_DEFAULT_POLICY_CONFIG,
  FILES_OBJECT_STORAGE_PORT,
  FILES_POLICY_CONFIG,
  type FileCapabilitySwitches,
} from './files.constants';
import { InMemoryObjectStorage } from './object-storage.memory';

export interface FilesModuleOptions {
  clock?: ClockPort;
  storagePort?: ObjectStoragePort;
  policyConfig?: FileStoragePolicyConfig;
  capabilitySwitches?: Partial<FileCapabilitySwitches>;
}

@Module({})
export class FilesModule {
  static forRoot(options: FilesModuleOptions = {}): DynamicModule {
    const clock = options.clock ?? new SystemClock();
    return {
      module: FilesModule,
      providers: [
        PrismaService,
        { provide: CLOCK_PORT, useValue: clock },
        { provide: FILES_OBJECT_STORAGE_PORT, useValue: options.storagePort ?? new InMemoryObjectStorage() },
        { provide: FILES_POLICY_CONFIG, useValue: options.policyConfig ?? FILES_DEFAULT_POLICY_CONFIG },
        { provide: FILES_CAPABILITY_SWITCHES, useValue: { ...FILES_DEFAULT_CAPABILITY_SWITCHES, ...options.capabilitySwitches } },
      ],
      exports: [CLOCK_PORT, FILES_OBJECT_STORAGE_PORT, FILES_POLICY_CONFIG, FILES_CAPABILITY_SWITCHES],
    };
  }
}
