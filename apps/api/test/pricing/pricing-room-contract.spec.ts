import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { toRoomPricingDetail } from '../../src/pricing/pricing-room-mapper';
import { pricingRoomPreviewBodySchema, pricingRoomQuerySchema } from '../../src/pricing/pricing.schemas';

const ROOM_ID = '33333333-3333-4333-8333-333333333179';

const POLICY = {
  unitPriceMin: '16.00',
  unitPriceMax: '18.00',
  publicUnitPrice: '17.50',
  assessedRent: null,
  refinedRentCapRatio: '0.8000',
  sourceScope: 'PROJECT' as const,
  keySources: { unitPriceMin: 'PROJECT' as const, unitPriceMax: 'PROJECT' as const, refinedRentCapRatio: 'PROJECT' as const },
};

const ROOM = {
  id: ROOM_ID,
  areaSqm: new Prisma.Decimal('75.00'),
  areaPending: false,
  isFurnishedDecoration: true,
  readiness: true,
};

describe('RQ-003 房间定价只读契约（Zod + 详情映射）', () => {
  it('未定价房间返回 UNPRICED 与 null 版本，并透出待采集字段', () => {
    expect(toRoomPricingDetail(ROOM, null, POLICY)).toEqual({
      roomId: ROOM_ID,
      areaSqm: '75.00',
      areaPending: false,
      isFurnishedDecoration: true,
      readiness: true,
      unitPrice: null,
      monthlyRent: null,
      pricingStatus: 'UNPRICED',
      effectivePolicy: POLICY,
      pendingCollectionFields: ['assessedRent'],
      version: null,
    });
  });

  it('已定价房间输出十进制字符串金额、pricingStatus 与 version', () => {
    const detail = toRoomPricingDetail(
      ROOM,
      {
        unitPrice: new Prisma.Decimal('16.00'),
        monthlyRent: new Prisma.Decimal('1200.00'),
        pricingStatus: 'PRICED',
        version: 2,
      },
      POLICY,
    );
    expect(detail.unitPrice).toBe('16.00');
    expect(detail.monthlyRent).toBe('1200.00');
    expect(detail.pricingStatus).toBe('PRICED');
    expect(detail.version).toBe(2);
    expect(detail.pendingCollectionFields).toEqual(['assessedRent']);
  });

  it('房间查询参数校验 leaseMode 枚举，预览请求体拒绝 JSON number 与超精度单价', () => {
    expect(pricingRoomQuerySchema.parse({})).toEqual({});
    expect(pricingRoomQuerySchema.parse({ leaseMode: 'ENTERPRISE' })).toEqual({ leaseMode: 'ENTERPRISE' });
    expect(() => pricingRoomQuerySchema.parse({ leaseMode: 'TENANT' })).toThrow();
    expect(pricingRoomPreviewBodySchema.parse({ unitPrice: '16.00', leaseMode: 'INDIVIDUAL' })).toEqual({
      unitPrice: '16.00',
      leaseMode: 'INDIVIDUAL',
    });
    expect(() => pricingRoomPreviewBodySchema.parse({ unitPrice: 16 })).toThrow();
    expect(() => pricingRoomPreviewBodySchema.parse({ unitPrice: '16.001' })).toThrow();
    expect(() => pricingRoomPreviewBodySchema.parse({ unitPrice: '16.00', monthlyRent: '1200.00' })).toThrow();
  });
});
