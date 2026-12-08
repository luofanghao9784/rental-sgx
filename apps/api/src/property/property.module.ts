import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { AuditLogWriter } from '../audit/audit-log.writer';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { InMemoryIdempotencyStore } from '../common/concurrency';
import { PrismaService } from '../common/prisma.service';
import { FileAssetBindingService } from '../files/file-asset-binding.service';
import { PropertyReadController } from './property-read.controller';
import { PropertyReadService } from './property-read.service';
import { DOOR_LOCK_GATEWAY_PORT, type DoorLockGatewayPort } from './ports/door-lock-gateway.port';
import { StubDoorLockGateway } from './ports/door-lock-gateway.stub';
import { PropertyWriteController } from './property-write.controller';
import { PropertyWriteService, PROPERTY_IDEMPOTENCY_STORE } from './property-write.service';

export interface PropertyModuleOptions {
  clock?: ClockPort;
  /** 门锁网关端口：生产待接真实网关，测试可注入脚本化模拟桩（RQ-002 §4.4 门锁模拟桩）。 */
  doorLockGateway?: DoorLockGatewayPort;
}

@Module({})
export class PropertyModule {
  static forRoot(options: PropertyModuleOptions = {}): DynamicModule {
    return {
      module: PropertyModule,
      controllers: [PropertyReadController, PropertyWriteController],
      providers: [
        PrismaService,
        InternalAuthGuard,
        PropertyReadService,
        PropertyWriteService,
        FileAssetBindingService,
        AuditLogWriter,
        { provide: PROPERTY_IDEMPOTENCY_STORE, useValue: new InMemoryIdempotencyStore() },
        { provide: CLOCK_PORT, useValue: options.clock ?? new SystemClock() },
        { provide: DOOR_LOCK_GATEWAY_PORT, useValue: options.doorLockGateway ?? new StubDoorLockGateway() },
      ],
    };
  }
}
