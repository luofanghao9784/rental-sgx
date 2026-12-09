import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { ProjectScopeGuard } from '../auth/rbac.guards';
import { PrismaService } from '../common/prisma.service';
import { SharedPropertyReadAuthGuard } from '../external-auth/external-auth.guards';
import { SmartMeterController } from './smart-meter.controller';
import { SmartMeterReadService } from './smart-meter-read.service';
import { DENY_ALL_TENANT_ROOM_ACCESS, SMART_METER_TENANT_ROOM_ACCESS_PORT, type MeterTenantRoomAccessPort } from './tenant-room-access.port';

export interface SmartMeterModuleOptions {
  clock?: ClockPort;
  tenantRoomAccessPort?: MeterTenantRoomAccessPort;
}

@Module({})
export class SmartMeterModule {
  static forRoot(options: SmartMeterModuleOptions = {}): DynamicModule {
    return {
      module: SmartMeterModule,
      controllers: [SmartMeterController],
      providers: [
        PrismaService,
        ProjectScopeGuard,
        SharedPropertyReadAuthGuard,
        SmartMeterReadService,
        { provide: SMART_METER_TENANT_ROOM_ACCESS_PORT, useValue: options.tenantRoomAccessPort ?? DENY_ALL_TENANT_ROOM_ACCESS },
        { provide: CLOCK_PORT, useValue: options.clock ?? new SystemClock() },
      ],
    };
  }
}
