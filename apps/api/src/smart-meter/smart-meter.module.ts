import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { ProjectScopeGuard, RbacPermissionGuard } from '../auth/rbac.guards';
import { InMemoryIdempotencyStore, type IdempotencyStorePort } from '../common/concurrency';
import { PrismaService } from '../common/prisma.service';
import { SharedPropertyReadAuthGuard } from '../external-auth/external-auth.guards';
import { SMART_METER_GATEWAY_PORT, type SmartMeterGatewayPort } from '../notification/notification.rules';
import { METER_TARIFF_IDEMPOTENCY_STORE, MeterTariffService } from './meter-tariff.service';
import { SimulatedSmartMeterGatewayAdapter } from './simulated-smart-meter.gateway';
import { SmartMeterController } from './smart-meter.controller';
import { SmartMeterReadService } from './smart-meter-read.service';
import { DENY_ALL_TENANT_ROOM_ACCESS, SMART_METER_TENANT_ROOM_ACCESS_PORT, type MeterTenantRoomAccessPort } from './tenant-room-access.port';

export interface SmartMeterModuleOptions {
  clock?: ClockPort;
  gateway?: SmartMeterGatewayPort;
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
        SimulatedSmartMeterGatewayAdapter,
        SmartMeterReadService,
        MeterTariffService,
        options.gateway === undefined
          ? { provide: SMART_METER_GATEWAY_PORT, useExisting: SimulatedSmartMeterGatewayAdapter }
          : { provide: SMART_METER_GATEWAY_PORT, useValue: options.gateway },
        { provide: SMART_METER_TENANT_ROOM_ACCESS_PORT, useValue: options.tenantRoomAccessPort ?? DENY_ALL_TENANT_ROOM_ACCESS },
        { provide: METER_TARIFF_IDEMPOTENCY_STORE, useValue: options.tariffIdempotencyStore ?? new InMemoryIdempotencyStore() },
        { provide: CLOCK_PORT, useValue: options.clock ?? new SystemClock() },
      ],
    };
  }
}
