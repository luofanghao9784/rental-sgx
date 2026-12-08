'use client';

import React, { useState } from 'react';
import { PendingBadge, SectionCard, StatCard } from '@/components/prototype/ui';
import { formatArea, formatRate } from '@/prototype/format';
import { createHandoverBatch, type HandoverLedgerResponse, type ProjectOccupancySummary } from '@/lib/property-pricing-client';

export function HandoverLedgerPanel({
  projectId,
  initialLedger,
  occupancy,
  prototypeMode,
}: {
  projectId: string;
  initialLedger: HandoverLedgerResponse;
  occupancy: ProjectOccupancySummary;
  prototypeMode: boolean;
}) {
  const [ledger, setLedger] = useState(initialLedger);
  const [batchNo, setBatchNo] = useState('测试-勿用·批次-02');
  const [handoverDate, setHandoverDate] = useState('2026-12-31');
  const [areaSqm, setAreaSqm] = useState('0.00');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSaving(true);
    try {
      setLedger(await createHandoverBatch(projectId, { batchNo, handoverDate, areaSqm, expectedVersion: ledger.version }));
    } catch (err) {
      setError(err instanceof Error ? err.message : '登记移交批次失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <SectionCard title="累计移交面积台账与双口径出租率" extra={occupancy.denominatorPending ? <PendingBadge label="分母口径待确认" /> : null} testId="handover-ledger-panel">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="累计移交建筑面积" value={formatArea(ledger.cumulativeHandoverAreaSqm)} hint="按批次累加，独立于委托协议面积" testId="cumulative-handover-area" />
        <StatCard label="口径 A：已配完出租率" value={occupancy.rateByReady !== null ? formatRate(occupancy.rateByReady) : '—'} hint={`${occupancy.occupiedRooms} / ${occupancy.readyRooms}`} testId="occupancy-rate-ready" />
        <StatCard label="口径 B：总房源出租率" value={occupancy.rateByTotal !== null ? formatRate(occupancy.rateByTotal) : '—'} hint={`${occupancy.occupiedRooms} / ${occupancy.totalRooms}`} testId="occupancy-rate-total" />
        <StatCard label="出租率目标" value={occupancy.occupancyTarget !== null ? formatRate(occupancy.occupancyTarget) : '待设定'} hint={occupancy.targetGapByReady !== null ? `口径 A 差值 ${formatRate(occupancy.targetGapByReady)}` : '未设定目标'} />
      </div>
      {!prototypeMode ? (
        <form onSubmit={handleSubmit} className="mt-4 flex flex-wrap items-end gap-2">
          <input value={batchNo} onChange={(e) => setBatchNo(e.target.value)} className="mw-input w-40" aria-label="批次号" />
          <input value={handoverDate} onChange={(e) => setHandoverDate(e.target.value)} className="mw-input w-36" aria-label="移交日期" />
          <input value={areaSqm} onChange={(e) => setAreaSqm(e.target.value)} className="mw-input w-32 tabular-nums" aria-label="移交面积" />
          <button type="submit" disabled={saving} data-testid="handover-submit" className="mw-btn mw-btn-primary">{saving ? '提交中...' : '登记移交批次'}</button>
          {error ? <span className="text-[12px] text-mw-dangerInk">{error}</span> : null}
        </form>
      ) : null}
    </SectionCard>
  );
}
