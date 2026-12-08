'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Field, Money, PendingBadge, SectionCard } from '@/components/prototype/ui';
import { formatArea, formatUnitPrice } from '@/prototype/format';
import { formatPendingFieldLabel, submitRoomPricing, validateRoomPricing, type RoomPricingDetail } from '@/lib/property-pricing-client';

export function RoomPricingPanel({
  initialDetail,
  prototypeMode = false,
  onPrototypeSubmit,
}: {
  initialDetail: RoomPricingDetail;
  prototypeMode?: boolean;
  onPrototypeSubmit?: (monthlyRent: string, unitPrice: string, reason: string) => void;
}) {
  const [detail, setDetail] = useState(initialDetail);
  const [unitPrice, setUnitPrice] = useState(initialDetail.unitPrice ?? initialDetail.effectivePolicy.unitPriceMin);
  const [reason, setReason] = useState('测试-勿用·人工定价');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDetail(initialDetail);
  }, [initialDetail]);

  const validation = useMemo(
    () => validateRoomPricing({ areaSqm: detail.areaSqm, unitPrice, isFurnishedDecoration: detail.isFurnishedDecoration, policy: detail.effectivePolicy }),
    [detail.areaSqm, detail.isFurnishedDecoration, detail.effectivePolicy, unitPrice],
  );
  const locked = detail.pricingStatus === 'LOCKED_BY_CONTRACT';

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!validation.passed || !detail.readiness || locked) return;
    setError(null);
    if (prototypeMode) {
      onPrototypeSubmit?.(validation.monthlyRent, unitPrice, reason);
      setDetail((prev) => ({
        ...prev,
        unitPrice,
        monthlyRent: validation.monthlyRent,
        pricingStatus: 'PRICED',
        version: (prev.version ?? 0) + 1,
      }));
      return;
    }
    setSaving(true);
    try {
      setDetail(await submitRoomPricing(detail.roomId, { unitPrice, expectedVersion: detail.version, reason }));
    } catch (err) {
      setError(err instanceof Error ? err.message : '定价提交失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <SectionCard title="租金定价试算（RQ-003）" testId="room-pricing-panel">
      <div className="mb-3 grid gap-3 sm:grid-cols-3">
        <Field label="计价面积" pending={detail.areaPending}>{formatArea(detail.areaSqm)}</Field>
        <Field label="公示单价" pending={validation.pendingCollectionFields.includes('publicUnitPrice')} pendingLabel={formatPendingFieldLabel('publicUnitPrice', validation.pendingCollectionFields)}>
          {detail.effectivePolicy.publicUnitPrice ? formatUnitPrice(detail.effectivePolicy.publicUnitPrice) : '—'}
        </Field>
        <Field label="市场评估租金" pending={validation.pendingCollectionFields.includes('assessedRent')} pendingLabel={formatPendingFieldLabel('assessedRent', validation.pendingCollectionFields)}>
          {detail.effectivePolicy.assessedRent ? <Money value={detail.effectivePolicy.assessedRent} /> : '—'}
        </Field>
      </div>
      {detail.pendingCollectionFields.length > 0 ? <PendingBadge label="存在待采集定价基准字段" /> : null}
      <form onSubmit={handleSubmit} className="mt-3 flex flex-wrap items-end gap-2">
        <input value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} disabled={locked} data-testid="room-unit-price-input" aria-label="单价（元/㎡/月）" className="mw-input w-36 tabular-nums" />
        <input value={reason} onChange={(e) => setReason(e.target.value)} disabled={locked} aria-label="定价说明" className="mw-input w-48" />
        <span className="text-[13px] text-mw-ink2" data-testid="room-pricing-preview-rent">试算月租：<Money value={validation.monthlyRent} /></span>
        <button type="submit" disabled={locked || !detail.readiness || !validation.passed || saving} data-testid="room-pricing-submit" className="mw-btn mw-btn-primary">
          {saving ? '提交中...' : '确认定价'}
        </button>
      </form>
      {!detail.readiness ? <p className="mt-2 text-[12.5px] text-mw-dangerInk">家具家电未配完，不可定价</p> : null}
      {validation.violations.map((v) => <p key={v.code} className="mt-1 text-[12.5px] text-mw-dangerInk" data-testid={`pricing-violation-${v.code}`}>{v.message}</p>)}
      {error ? <p className="mt-1 text-[12.5px] text-mw-dangerInk">{error}</p> : null}
    </SectionCard>
  );
}
