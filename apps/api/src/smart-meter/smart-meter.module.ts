import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { ProjectScopeGuard, RbacPermissionGuard } from '../auth/rbac.guards';
import { InMemoryIdempotencyStore, type IdempotencyStorePort } from '../common/concurrency';
import { PrismaService } from '../common/prisma.service';
import { SharedPropertyReadAuthGuard } from '../external-auth/external-auth.guards';
import { METER_TARIFF_IDEMPOTENCY_STORE, MeterTariffService } from './meter-tariff.service';
import { SmartMeterController } from './smart-meter.controller';
import { SmartMeterReadService } from './smart-meter-read.service';
import { DENY_ALL_TENANT_ROOM_ACCESS, SMART_METER_TENANT_ROOM_ACCESS_PORT, type MeterTenantRoomAccessPort } from './tenant-room-access.port';

export interface SmartMeterModuleOptions {
  clock?: ClockPort;
  tenantRoomAccessPort?: MeterTenantRoomAccessPort;
  tariffIdempotencyStore?: IdempotencyStorePort;
}

@Module({})
export class SmartMeterModule {
  static forRoot(options: SmartMeterModuleOptions = {}): DynamicModule {
    return {
      module: SmartMeterModule,
      controllers: [SmartMeterController],
      providers: [
        PrismaService,
        InternalAuthGuard,
        RbacPermissionGuard,
        ProjectScopeGuard,
        SharedPropertyReadAuthGuard,
        AuditLogWriter,
        SmartMeterReadService,
        MeterTariffService,
        { provide: SMART_METER_TENANT_ROOM_ACCESS_PORT, useValue: options.tenantRoomAccessPort ?? DENY_ALL_TENANT_ROOM_ACCESS },
        { provide: METER_TARIFF_IDEMPOTENCY_STORE, useValue: options.tariffIdempotencyStore ?? new InMemoryIdempotencyStore() },
        { provide: CLOCK_PORT, useValue: options.clock ?? new SystemClock() },
      ],
    };
  }
}
