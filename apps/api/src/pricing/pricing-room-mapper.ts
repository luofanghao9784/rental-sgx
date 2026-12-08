import type { Room, RoomPricing } from '@prisma/client';
import { toMoneyStr } from '@sgx/domain-rules/money';
import type { EffectivePricingPolicy, PendingPricingField, PricingViolation } from '@sgx/domain-rules/rent-pricing';
import { pendingPricingFields } from './pricing-rule-mapper';

/** GET/PUT /rooms/:roomId/pricing 的响应条目（RQ-003 §6.2，与前端 property-pricing-client 契约一致）。 */
export interface RoomPricingDetailPayload {
  roomId: string;
  areaSqm: string;
  areaPending: boolean;
  isFurnishedDecoration: boolean;
  readiness: boolean;
  unitPrice: string | null;
  monthlyRent: string | null;
  pricingStatus: RoomPricing['pricingStatus'];
  effectivePolicy: EffectivePricingPolicy;
  pendingCollectionFields: PendingPricingField[];
  version: number | null;
}

/** POST /rooms/:roomId/pricing/preview 的响应条目（零写入）。 */
export interface RoomPricingPreviewPayload {
  areaSqm: string;
  unitPrice: string;
  monthlyRent: string;
  maxAllowedRent: string | null;
  passed: boolean;
  violations: PricingViolation[];
  pendingCollectionFields: PendingPricingField[];
}

type RoomDetailRow = Pick<Room, 'id' | 'areaSqm' | 'areaPending' | 'isFurnishedDecoration' | 'readiness'>;
type RoomPricingRow = Pick<RoomPricing, 'unitPrice' | 'monthlyRent' | 'pricingStatus' | 'version'>;

/** 房间 + 定价快照 + 有效策略 → 定价详情；未定价房间 pricingStatus 取 UNPRICED、version 为 null。 */
export function toRoomPricingDetail(
  room: RoomDetailRow,
  pricing: RoomPricingRow | null,
  policy: EffectivePricingPolicy,
  pendingFields: PendingPricingField[] = pendingPricingFields(policy),
): RoomPricingDetailPayload {
  return {
    roomId: room.id,
    areaSqm: toMoneyStr(room.areaSqm),
    areaPending: room.areaPending,
    isFurnishedDecoration: room.isFurnishedDecoration,
    readiness: room.readiness,
    unitPrice: pricing?.unitPrice == null ? null : toMoneyStr(pricing.unitPrice),
    monthlyRent: pricing?.monthlyRent == null ? null : toMoneyStr(pricing.monthlyRent),
    pricingStatus: pricing?.pricingStatus ?? 'UNPRICED',
    effectivePolicy: policy,
    pendingCollectionFields: pendingFields,
    version: pricing?.version ?? null,
  };
}
