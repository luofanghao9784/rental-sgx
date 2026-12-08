import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  accumulateHandoverArea,
  calculateMonthlyRent,
  createHandoverBatch,
  createWriteIdempotencyKey,
  formatPendingFieldLabel,
  projectOccupancySummary,
  submitRoomPricing,
  validateRoomPricing,
  type EffectivePricingPolicy,
} from '@/lib/property-pricing-client';
import { clearAuthSession, startAuthSession } from '@/lib/auth-session';

const BASE_POLICY: EffectivePricingPolicy = {
  unitPriceMin: '16.00',
  unitPriceMax: '18.00',
  publicUnitPrice: null,
  assessedRent: null,
  refinedRentCapRatio: '0.8000',
  sourceScope: 'PROJECT',
  keySources: { unitPriceMin: 'PROJECT', unitPriceMax: 'PROJECT', refinedRentCapRatio: 'PROJECT' },
};

describe('房源档案与租金定价前端契约（RQ-002 / RQ-003）', () => {
  beforeEach(() => startAuthSession('test-session', 'test-token', null));
  afterEach(() => {
    clearAuthSession();
    vi.restoreAllMocks();
  });

  it('累计移交面积台账：累加保留两位小数且拒绝负数', () => {
    expect(accumulateHandoverArea('0.00', '32015.20')).toBe('32015.20');
    expect(accumulateHandoverArea('32015.20', '0.00')).toBe('32015.20');
    expect(() => accumulateHandoverArea('32015.20', '-0.01')).toThrow('HANDOVER_AREA_NEGATIVE');
  });

  it('双口径出租率投影：基线数值精确且零分母返回 null 不产出 NaN', () => {
    expect(
      projectOccupancySummary({ totalRooms: 448, readyRooms: 120, occupiedRooms: 96, availableRooms: 24, unclearedRooms: 328, occupancyTarget: '0.8500' }),
    ).toEqual({
      totalRooms: 448,
      readyRooms: 120,
      occupiedRooms: 96,
      availableRooms: 24,
      unclearedRooms: 328,
      rateByReady: '0.8000',
      rateByTotal: '0.2143',
      denominatorPending: true,
      occupancyTarget: '0.8500',
      targetGapByReady: '-0.0500',
      targetGapByTotal: '-0.6357',
    });
    const empty = projectOccupancySummary({ totalRooms: 0, readyRooms: 0, occupiedRooms: 0, availableRooms: 0, unclearedRooms: 0, occupancyTarget: null });
    expect(empty.rateByReady).toBeNull();
    expect(empty.rateByTotal).toBeNull();
    expect(empty.targetGapByReady).toBeNull();
    expect(empty.targetGapByTotal).toBeNull();
    expect(empty.denominatorPending).toBe(true);
  });

  it('面积 × 单价 Decimal 试算按 ROUND_HALF_UP 舍入并标记待采集字段', () => {
    expect(calculateMonthlyRent('75.00', '16.00')).toBe('1200.00');
    expect(calculateMonthlyRent('75.01', '16.50')).toBe('1237.67');
    const preview = validateRoomPricing({ areaSqm: '75.00', unitPrice: '16.00', isFurnishedDecoration: true, policy: BASE_POLICY });
    expect(preview.passed).toBe(true);
    expect(preview.monthlyRent).toBe('1200.00');
    expect(preview.pendingCollectionFields).toEqual(['publicUnitPrice', 'assessedRent']);
    expect(formatPendingFieldLabel('publicUnitPrice', preview.pendingCollectionFields)).toBe('待采集');
    expect(formatPendingFieldLabel('assessedRent', preview.pendingCollectionFields)).toBe('待采集');
  });

  it('三重上限校验：拦截超区间、超公示单价与超精装 80% 评估租金', () => {
    const outOfRange = validateRoomPricing({ areaSqm: '75.00', unitPrice: '15.99', isFurnishedDecoration: true, policy: BASE_POLICY });
    expect(outOfRange.passed).toBe(false);
    expect(outOfRange.violations[0]).toMatchObject({ code: 'PRICING_UNIT_PRICE_OUT_OF_RANGE' });

    const exceedsPublic = validateRoomPricing({ areaSqm: '75.00', unitPrice: '17.51', isFurnishedDecoration: true, policy: { ...BASE_POLICY, publicUnitPrice: '17.50' } });
    expect(exceedsPublic.passed).toBe(false);
    expect(exceedsPublic.violations[0]).toMatchObject({ code: 'PRICING_EXCEEDS_PUBLIC_UNIT_PRICE' });

    const exceedsCap = validateRoomPricing({ areaSqm: '75.00', unitPrice: '16.01', isFurnishedDecoration: true, policy: { ...BASE_POLICY, assessedRent: '1500.00' } });
    expect(exceedsCap.passed).toBe(false);
    expect(exceedsCap.maxAllowedRent).toBe('1200.00');
    expect(exceedsCap.violations[0]).toMatchObject({ code: 'PRICING_EXCEEDS_REFINED_CAP' });
  });

  it('写请求携带 >=16 位幂等键与 expectedVersion CAS 参数', async () => {
    expect(createWriteIdempotencyKey().length >= 16).toBe(true);
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify({ success: true, data: { version: 2, cumulativeHandoverAreaSqm: '32015.20' }, meta: { requestId: 'req-1', timestamp: '2026-12-08T00:00:00Z', pagination: null } }), { status: 200, headers: { 'Content-Type': 'application/json' } })),
    );
    vi.stubGlobal('fetch', fetchMock);

    await createHandoverBatch('proj-1', { batchNo: '测试-勿用·批次-01', handoverDate: '2026-12-31', areaSqm: '32015.20', expectedVersion: 1 });
    const batchCall = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(batchCall[0]).toBe('/api/v1/projects/proj-1/handover-batches');
    expect(batchCall[1].method).toBe('POST');
    expect(((batchCall[1].headers as Record<string, string>)['Idempotency-Key'] ?? '').length >= 16).toBe(true);
    expect(JSON.parse(String(batchCall[1].body))).toMatchObject({ expectedVersion: 1, areaSqm: '32015.20' });

    await submitRoomPricing('15-01-04', { unitPrice: '16.00', expectedVersion: null, reason: '测试-勿用·首次定价' });
    const priceCall = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(priceCall[0]).toBe('/api/v1/rooms/15-01-04/pricing');
    expect(priceCall[1].method).toBe('PUT');
    expect(((priceCall[1].headers as Record<string, string>)['Idempotency-Key'] ?? '').length >= 16).toBe(true);
    expect(JSON.parse(String(priceCall[1].body))).toMatchObject({ unitPrice: '16.00', expectedVersion: null });
  });
});
