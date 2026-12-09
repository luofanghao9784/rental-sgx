import { DynamicModule, Module } from '@nestjs/common';
import { CLOCK_PORT, SystemClock, type ClockPort } from '@sgx/domain-rules/clock';
import { InternalAuthGuard } from '../auth/internal-auth.guard';
import { PrismaService } from '../common/prisma.service';
import { NotificationController } from './notification.controller';
import {
  NOTIFICATION_CHANNEL_PORT, NOTIFICATION_SCANNER_PORT, SMART_METER_GATEWAY_PORT,
  type NotificationChannelPort, type NotificationScannerPort, type SmartMeterGatewayPort,
} from './notification.rules';
import { NotificationSchedulerService } from './notification.service';

export interface NotificationModuleOptions {
  clock?: ClockPort;
  channelPort?: NotificationChannelPort;
  meterGateway?: SmartMeterGatewayPort;
  scannerPort?: NotificationScannerPort;
}

const noopChannel: NotificationChannelPort = { channel: 'IN_APP_TODO', send: async (i) => ({ accepted: true, providerMsgId: `stub-${i.dispatchId}` }) };
const noopScanner: NotificationScannerPort = { loadSnapshot: async () => ({ rentBills: [], meters: [], contracts: [], checkouts: [], deposits: [] }) };

@Module({})
export class NotificationModule {
  static forRoot(options: NotificationModuleOptions = {}): DynamicModule {
    const clock = options.clock ?? new SystemClock();
    const noopMeter: SmartMeterGatewayPort = {
      readMeter: async (meterId) => ({ meterId, readingKwh: '0.0000', balanceYuan: '0.00', powerState: 'ON', readAtUtc: clock.now().toISOString(), source: 'SIMULATED_STUB' }),
      cutOffPower: async () => ({ powerState: 'OFF' }),
      restorePower: async () => ({ powerState: 'ON' }),
    };
    return {
      module: NotificationModule,
      controllers: [NotificationController],
      providers: [
        PrismaService, InternalAuthGuard, NotificationSchedulerService,
        { provide: CLOCK_PORT, useValue: clock },
        { provide: NOTIFICATION_CHANNEL_PORT, useValue: options.channelPort ?? noopChannel },
        { provide: SMART_METER_GATEWAY_PORT, useValue: options.meterGateway ?? noopMeter },
        { provide: NOTIFICATION_SCANNER_PORT, useValue: options.scannerPort ?? noopScanner },
      ],
      exports: [NotificationSchedulerService],
    };
  }
}
