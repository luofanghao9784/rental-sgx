'use client';

import { addMoney, compareMoney, isZeroMoney, mulMoney, mulRate, toDecimal, toMoneyStr, toRateStr } from '@sgx/domain-rules/money';
import { apiRequest, generateIdempotencyKey, IDEMPOTENCY_KEY_MIN_LENGTH } from '@/lib/api';

export type ScopeTier = 'PROJECT' | 'BUILDING' | 'ROOM';
export type PendingPricingField = 'publicUnitPrice' | 'assessedRent';
export type PendingCollectionField = PendingPricingField | 'areaSqm';

export interface HandoverBatchItem { id: string; batchNo: string; handoverDate: string; areaSqm: string; cumulativeAreaSqm: string; remark?: string | null; }
export interface HandoverLedgerResponse { projectId: string; contractedAreaSqm: string; cumulativeHandoverAreaSqm: string; version: number; batches: HandoverBatchItem[]; }
export interface CreateHandoverBatchInput { batchNo: string; handoverDate: string; areaSqm: string; attachmentFileId?: string | null; remark?: string | null; expectedVersion: number; }
export interface ProjectOccupancySummary {
  totalRooms: number; readyRooms: number; occupiedRooms: number; availableRooms: number; unclearedRooms: number;
  rateByReady: string | null; rateByTotal: string | null; denominatorPending: true;
  occupancyTarget: string | null; targetGapByReady: string | null; targetGapByTotal: string | null;
}
export interface EffectivePricingPolicy {
  unitPriceMin: string; unitPriceMax: string; publicUnitPrice: string | null; assessedRent: string | null;
  refinedRentCapRatio: string; sourceScope: ScopeTier; keySources: Record<string, ScopeTier>;
}
export type PricingViolationCode =
  | 'PRICING_AREA_REQUIRED' | 'PRICING_UNIT_PRICE_INVALID' | 'PRICING_RULE_RANGE_INVALID'
  | 'PRICING_UNIT_PRICE_OUT_OF_RANGE' | 'PRICING_EXCEEDS_PUBLIC_UNIT_PRICE' | 'PRICING_EXCEEDS_REFINED_CAP';
export interface PricingViolation { code: PricingViolationCode; message: string; actual: string; limit: string; }
export interface RoomPricingDetail {
  roomId: string; areaSqm: string; areaPending: boolean; isFurnishedDecoration: boolean; readiness: boolean;
  unitPrice: string | null; monthlyRent: string | null; pricingStatus: 'UNPRICED' | 'PRICED' | 'LOCKED_BY_CONTRACT';
  effectivePolicy: EffectivePricingPolicy; pendingCollectionFields: PendingPricingField[]; version: number | null;
}

const DECIMAL_2_RE = /^\d+(\.\d{1,2})?$/;

export function createWriteIdempotencyKey(): string {
  const key = generateIdempotencyKey();
  return key.length >= IDEMPOTENCY_KEY_MIN_LENGTH ? key : key.padEnd(IDEMPOTENCY_KEY_MIN_LENGTH, '0');
}

export function accumulateHandoverArea(currentCumulativeSqm: string, batchAreaSqm: string): string {
  if (compareMoney(batchAreaSqm, '0.00') < 0) throw new Error('HANDOVER_AREA_NEGATIVE');
  return isZeroMoney(batchAreaSqm) ? toMoneyStr(currentCumulativeSqm) : addMoney(currentCumulativeSqm, batchAreaSqm);
}

export function projectOccupancySummary(input: {
  totalRooms: number; readyRooms: number; occupiedRooms: number; availableRooms: number; unclearedRooms: number; occupancyTarget: string | null;
}): ProjectOccupancySummary {
  const occupied = toDecimal(String(input.occupiedRooms));
  const rateByReady = input.readyRooms > 0 ? toRateStr(occupied.div(toDecimal(String(input.readyRooms)))) : null;
  const rateByTotal = input.totalRooms > 0 ? toRateStr(occupied.div(toDecimal(String(input.totalRooms)))) : null;
  const target = input.occupancyTarget;
  return {
    ...input, rateByReady, rateByTotal, denominatorPending: true,
    targetGapByReady: target !== null && rateByReady !== null ? toRateStr(toDecimal(rateByReady).minus(toDecimal(target))) : null,
    targetGapByTotal: target !== null && rateByTotal !== null ? toRateStr(toDecimal(rateByTotal).minus(toDecimal(target))) : null,
  };
}

export function calculateMonthlyRent(areaSqm: string, unitPrice: string): string {
  return mulMoney(areaSqm, unitPrice);
}

export function formatPendingFieldLabel(field: PendingCollectionField, pendingFields: PendingCollectionField[]): string {
  return pendingFields.includes(field) ? '待采集' : '已采集';
}

export function validateRoomPricing(input: {
  areaSqm: string; unitPrice: string; isFurnishedDecoration: boolean; policy: EffectivePricingPolicy;
}): { monthlyRent: string; maxAllowedRent: string | null; passed: boolean; violations: PricingViolation[]; pendingCollectionFields: PendingPricingField[] } {
  const { areaSqm, unitPrice, isFurnishedDecoration, policy } = input;
  const pendingCollectionFields: PendingPricingField[] = [];
  if (policy.publicUnitPrice === null) pendingCollectionFields.push('publicUnitPrice');
  if (policy.assessedRent === null) pendingCollectionFields.push('assessedRent');

  const violations: PricingViolation[] = [];
  const areaValid = DECIMAL_2_RE.test(areaSqm.trim()) && compareMoney(areaSqm, '0.00') > 0;
  const priceValid = DECIMAL_2_RE.test(unitPrice.trim()) && compareMoney(unitPrice, '0.00') > 0;
  if (!areaValid) violations.push({ code: 'PRICING_AREA_REQUIRED', message: '单间面积缺失或非正数', actual: areaSqm, limit: '> 0.00' });
  if (!priceValid) violations.push({ code: 'PRICING_UNIT_PRICE_INVALID', message: '单价须为正且最多 2 位小数', actual: unitPrice, limit: '> 0.00' });
  if (compareMoney(policy.unitPriceMin, policy.unitPriceMax) > 0) {
    violations.push({ code: 'PRICING_RULE_RANGE_INVALID', message: '定价区间下限大于上限', actual: policy.unitPriceMin, limit: policy.unitPriceMax });
  }

  const monthlyRent = areaValid && priceValid ? calculateMonthlyRent(areaSqm, unitPrice) : '0.00';
  const maxAllowedRent = isFurnishedDecoration && policy.assessedRent !== null ? mulRate(policy.assessedRent, policy.refinedRentCapRatio) : null;

  if (priceValid) {
    if (compareMoney(unitPrice, policy.unitPriceMin) < 0 || compareMoney(unitPrice, policy.unitPriceMax) > 0) {
      violations.push({ code: 'PRICING_UNIT_PRICE_OUT_OF_RANGE', message: `单价须在 ${policy.unitPriceMin} ~ ${policy.unitPriceMax} 元/㎡/月`, actual: toMoneyStr(unitPrice), limit: `${policy.unitPriceMin}~${policy.unitPriceMax}` });
    }
    if (policy.publicUnitPrice !== null && compareMoney(unitPrice, policy.publicUnitPrice) > 0) {
      violations.push({ code: 'PRICING_EXCEEDS_PUBLIC_UNIT_PRICE', message: `单价高于公示单价上限 ${policy.publicUnitPrice}`, actual: toMoneyStr(unitPrice), limit: policy.publicUnitPrice });
    }
    if (maxAllowedRent !== null && areaValid && compareMoney(monthlyRent, maxAllowedRent) > 0) {
      violations.push({ code: 'PRICING_EXCEEDS_REFINED_CAP', message: `精装月租高于市场评估租金 80% 上限 ${maxAllowedRent}`, actual: monthlyRent, limit: maxAllowedRent });
    }
  }
  return { monthlyRent, maxAllowedRent, passed: violations.length === 0, violations, pendingCollectionFields };
}

export async function fetchProjectHandoverLedger(projectId: string) {
  return (await apiRequest<HandoverLedgerResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/handover-batches`)).data;
}

export async function createHandoverBatch(projectId: string, input: CreateHandoverBatchInput) {
  return (await apiRequest<HandoverLedgerResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/handover-batches`, { method: 'POST', body: input, withIdempotency: true })).data;
}

export async function fetchRoomPricing(roomId: string) {
  return (await apiRequest<RoomPricingDetail>(`/api/v1/rooms/${encodeURIComponent(roomId)}/pricing`)).data;
}

export async function submitRoomPricing(roomId: string, input: { unitPrice: string; expectedVersion: number | null; reason: string }) {
  return (await apiRequest<RoomPricingDetail>(`/api/v1/rooms/${encodeURIComponent(roomId)}/pricing`, { method: 'PUT', body: input, withIdempotency: true })).data;
}
