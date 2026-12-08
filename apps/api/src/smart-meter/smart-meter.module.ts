import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { ProjectScopeGuard, RbacPermissionGuard } from '../auth/rbac.guards';
import { InMemoryIdempotencyStore, type IdempotencyStorePort } from '../common/concurrency';
import { PrismaService } from '../common/prisma.service';
import { SharedPropertyReadAuthGuard } from '../external-auth/external-auth.guards';
import { NOTIFICATION_CHANNEL_PORT, SMART_METER_GATEWAY_PORT, type NotificationChannelPort, type SmartMeterGatewayPort } from '../notification/notification.rules';
import { DEFAULT_METER_NOTIFICATION_CHANNEL, MeterAlertService } from './meter-alert.service';
import { NOOP_METER_RECIPIENT_RESOLVER, SMART_METER_RECIPIENT_RESOLVER_PORT, type MeterRecipientResolverPort } from './meter-recipient.port';
import { METER_WRITE_IDEMPOTENCY_STORE } from './meter-write-support';
import { MeterPowerService } from './meter-power.service';
import { MeterReadingService } from './meter-reading.service';
import { MeterRechargeService } from './meter-recharge.service';
import { SimulatedSmartMeterGatewayAdapter } from './simulated-smart-meter.gateway';
import { METER_TARIFF_IDEMPOTENCY_STORE, MeterTariffService } from './meter-tariff.service';
import { SmartMeterController } from './smart-meter.controller';
import { SmartMeterReadService } from './smart-meter-read.service';
import { DENY_ALL_TENANT_ROOM_ACCESS, SMART_METER_TENANT_ROOM_ACCESS_PORT, type MeterTenantRoomAccessPort } from './tenant-room-access.port';

export interface SmartMeterModuleOptions {
  clock?: ClockPort;
  tenantRoomAccessPort?: MeterTenantRoomAccessPort;
  tariffIdempotencyStore?: IdempotencyStorePort;
  gateway?: SmartMeterGatewayPort;
  recipientResolver?: MeterRecipientResolverPort;
  notificationChannel?: NotificationChannelPort;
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
        MeterRechargeService,
        MeterPowerService,
        MeterReadingService,
        MeterTariffService,
        MeterAlertService,
        { provide: SMART_METER_TENANT_ROOM_ACCESS_PORT, useValue: options.tenantRoomAccessPort ?? DENY_ALL_TENANT_ROOM_ACCESS },
        { provide: SMART_METER_RECIPIENT_RESOLVER_PORT, useValue: options.recipientResolver ?? NOOP_METER_RECIPIENT_RESOLVER },
        { provide: NOTIFICATION_CHANNEL_PORT, useValue: options.notificationChannel ?? DEFAULT_METER_NOTIFICATION_CHANNEL },
        options.gateway === undefined
          ? { provide: SMART_METER_GATEWAY_PORT, useExisting: SimulatedSmartMeterGatewayAdapter }
          : { provide: SMART_METER_GATEWAY_PORT, useValue: options.gateway },
        { provide: METER_TARIFF_IDEMPOTENCY_STORE, useValue: options.tariffIdempotencyStore ?? new InMemoryIdempotencyStore() },
        { provide: METER_WRITE_IDEMPOTENCY_STORE, useValue: new InMemoryIdempotencyStore() },
        { provide: CLOCK_PORT, useValue: options.clock ?? new SystemClock() },
      ],
    };
  }
}