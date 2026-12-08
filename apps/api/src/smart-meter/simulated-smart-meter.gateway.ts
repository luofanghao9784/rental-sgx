import { Inject, Injectable } from '@nestjs/common';
import { CLOCK_PORT, type ClockPort } from '@sgx/domain-rules/clock';
import { toDecimal, toMoneyStr, toRateStr } from '@sgx/domain-rules/money';
import { DomainHttpException } from '../common/http-envelope';
import { PrismaService } from '../common/prisma.service';
import type { SmartMeterGatewayPort } from '../notification/notification.rules';

/** 模拟桩每次读取推进的固定读数增量，保证同一输入下可确定复现（RQ-009 §6.1）。 */
export const SIMULATED_READING_STEP_KWH = '1.0000';

/**
 * RQ-009 §6.1 模拟电表网关适配器（TBD-METER-01 供应商未定稿前的官方兜底）。
 * 无真实网关时：读数在库内 lastReadingKwh 上按固定步长推进，余额/通断态以库内为准；
 * REAL_GATEWAY 适配器尚未上线，按 Spec §6.2 抛 501 METER_GATEWAY_NOT_IMPLEMENTED。
 */
@Injectable()
export class SimulatedSmartMeterGatewayAdapter implements SmartMeterGatewayPort {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CLOCK_PORT) private readonly clock: ClockPort,
  ) {}

  async readMeter(meterId: string): Promise<{
    meterId: string;
    readingKwh: string;
    balanceYuan: string;
    powerState: 'ON' | 'OFF';
    readAtUtc: string;
    source: 'GATEWAY_SYNC' | 'SIMULATED_STUB';
  }> {
    const meter = await this.prisma.smartMeter.findUnique({ where: { id: meterId } });
    if (!meter) throw new DomainHttpException(404, 'METER_NOT_FOUND', '智能电表不存在');
    if (meter.gatewayMode !== 'SIMULATED_STUB') {
      throw new DomainHttpException(501, 'METER_GATEWAY_NOT_IMPLEMENTED', '真实网关适配器尚未上线');
    }
    return {
      meterId: meter.id,
      readingKwh: toRateStr(toDecimal(meter.lastReadingKwh).plus(toDecimal(SIMULATED_READING_STEP_KWH))),
      balanceYuan: toMoneyStr(meter.balanceYuan),
      powerState: meter.powerState,
      readAtUtc: this.clock.now().toISOString(),
      source: 'SIMULATED_STUB',
    };
  }

  async cutOffPower(input: { meterId: string; reason: 'BALANCE_DEPLETED' | 'MANUAL'; idempotencyKey: string }): Promise<{ powerState: 'OFF' }> {
    await this.assertSimulatedMeter(input.meterId);
    return { powerState: 'OFF' };
  }

  async restorePower(input: { meterId: string; reason: 'RECHARGED' | 'MANUAL'; idempotencyKey: string }): Promise<{ powerState: 'ON' }> {
    await this.assertSimulatedMeter(input.meterId);
    return { powerState: 'ON' };
  }

  private async assertSimulatedMeter(meterId: string): Promise<void> {
    const meter = await this.prisma.smartMeter.findUnique({ where: { id: meterId }, select: { id: true, gatewayMode: true } });
    if (!meter) throw new DomainHttpException(404, 'METER_NOT_FOUND', '智能电表不存在');
    if (meter.gatewayMode !== 'SIMULATED_STUB') {
      throw new DomainHttpException(501, 'METER_GATEWAY_NOT_IMPLEMENTED', '真实网关适配器尚未上线');
    }
  }
}
