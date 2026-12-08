import { createFixedClock } from '@sgx/domain-rules/clock';
import { describe, expect, it } from 'vitest';
import { DomainHttpException } from '../../src/common/http-envelope';
import type { PrismaService } from '../../src/common/prisma.service';
import { SIMULATED_READING_STEP_KWH, SimulatedSmartMeterGatewayAdapter } from '../../src/smart-meter/simulated-smart-meter.gateway';

interface FakeMeterRow {
  id: string;
  lastReadingKwh: string;
  balanceYuan: string;
  powerState: 'ON' | 'OFF';
  gatewayMode: 'SIMULATED_STUB' | 'REAL_GATEWAY';
}

function createFakePrisma(rows: FakeMeterRow[]): PrismaService {
  return {
    smartMeter: {
      findUnique: async (args: { where: { id: string } }) => rows.find((row) => row.id === args.where.id) ?? null,
    },
  } as unknown as PrismaService;
}

function createAdapter(rows: FakeMeterRow[]): { adapter: SimulatedSmartMeterGatewayAdapter; clock: ReturnType<typeof createFixedClock> } {
  const clock = createFixedClock('2026-12-08');
  return { adapter: new SimulatedSmartMeterGatewayAdapter(createFakePrisma(rows), clock), clock };
}

function expectDomainError(run: () => Promise<unknown>, status: number, code: string): Promise<void> {
  return run().then(
    () => { throw new Error('预期抛出 DomainHttpException，实际成功'); },
    (error: unknown) => {
      expect(error).toBeInstanceOf(DomainHttpException);
      const domainError = error as DomainHttpException;
      expect(domainError.getStatus()).toBe(status);
      expect(domainError.errorCode).toBe(code);
    },
  );
}

describe('SimulatedSmartMeterGatewayAdapter 模拟桩（RQ-009 §6.1）', () => {
  it('readMeter 返回固定步长推进的模拟读数、库内余额与通断态，来源标记 SIMULATED_STUB', async () => {
    const { adapter, clock } = createAdapter([
      { id: 'meter-1', lastReadingKwh: '12.3456', balanceYuan: '8.80', powerState: 'OFF', gatewayMode: 'SIMULATED_STUB' },
    ]);
    const reading = await adapter.readMeter('meter-1');
    expect(reading).toEqual({
      meterId: 'meter-1',
      readingKwh: '13.3456',
      balanceYuan: '8.80',
      powerState: 'OFF',
      readAtUtc: clock.now().toISOString(),
      source: 'SIMULATED_STUB',
    });
    expect(SIMULATED_READING_STEP_KWH).toBe('1.0000');
  });

  it('readMeter 对不存在电表返回 404 METER_NOT_FOUND，对 REAL_GATEWAY 返回 501 METER_GATEWAY_NOT_IMPLEMENTED', async () => {
    const { adapter } = createAdapter([
      { id: 'meter-real', lastReadingKwh: '1.0000', balanceYuan: '0.00', powerState: 'ON', gatewayMode: 'REAL_GATEWAY' },
    ]);
    await expectDomainError(() => adapter.readMeter('meter-missing'), 404, 'METER_NOT_FOUND');
    await expectDomainError(() => adapter.readMeter('meter-real'), 501, 'METER_GATEWAY_NOT_IMPLEMENTED');
  });

  it('cutOffPower / restorePower 模拟网关应答目标通断态，REAL_GATEWAY 抛 501', async () => {
    const { adapter } = createAdapter([
      { id: 'meter-1', lastReadingKwh: '0.0000', balanceYuan: '0.00', powerState: 'ON', gatewayMode: 'SIMULATED_STUB' },
      { id: 'meter-real', lastReadingKwh: '0.0000', balanceYuan: '0.00', powerState: 'ON', gatewayMode: 'REAL_GATEWAY' },
    ]);
    await expect(adapter.cutOffPower({ meterId: 'meter-1', reason: 'BALANCE_DEPLETED', idempotencyKey: 'cutoff-meter-1-20261208' })).resolves.toEqual({ powerState: 'OFF' });
    await expect(adapter.restorePower({ meterId: 'meter-1', reason: 'RECHARGED', idempotencyKey: 'restore-meter-1-20261208' })).resolves.toEqual({ powerState: 'ON' });
    await expect(adapter.cutOffPower({ meterId: 'meter-1', reason: 'MANUAL', idempotencyKey: 'cutoff-meter-1-manual-01' })).resolves.toEqual({ powerState: 'OFF' });
    await expectDomainError(
      () => adapter.cutOffPower({ meterId: 'meter-real', reason: 'MANUAL', idempotencyKey: 'cutoff-meter-real-manual' }),
      501,
      'METER_GATEWAY_NOT_IMPLEMENTED',
    );
    await expectDomainError(
      () => adapter.restorePower({ meterId: 'meter-missing', reason: 'MANUAL', idempotencyKey: 'restore-meter-missing-01' }),
      404,
      'METER_NOT_FOUND',
    );
  });
});
