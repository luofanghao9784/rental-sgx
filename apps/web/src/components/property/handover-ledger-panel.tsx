'use client';

import React, { useState } from 'react';
import { toMoneyStr } from '@sgx/domain-rules/money';
import { PendingBadge, SectionCard, StatCard } from '@/components/prototype/ui';
import { formatArea, formatRate } from '@/prototype/format';
import { accumulateHandoverArea, createHandoverBatch, type HandoverLedgerResponse, type ProjectOccupancySummary } from '@/lib/property-pricing-client';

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
  const [handoverDate, setHandoverDate] = useState('2027-01-15');
  const [areaSqm, setAreaSqm] = useState('0.00');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (prototypeMode) {
      const nextBatchNo = batchNo.trim();
      const nextDate = handoverDate.trim();
      const nextArea = areaSqm.trim();
      if (!nextBatchNo) { setError('请输入移交批次号'); return; }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) { setError('移交日期须为 YYYY-MM-DD'); return; }
      if (ledger.batches.some((b) => b.handoverDate === nextDate)) { setError('同项目同移交日期不可重复登记批次'); return; }
      if (!/^-?\d+(\.\d{1,2})?$/.test(nextArea)) { setError('移交面积须为最多两位小数的数字'); return; }
      try {
        const nextCumulative = accumulateHandoverArea(ledger.cumulativeHandoverAreaSqm, nextArea);
        setLedger((prev) => ({
          ...prev,
          cumulativeHandoverAreaSqm: nextCumulative,
          version: prev.version + 1,
          batches: [...prev.batches, { id: `batch-${prev.batches.length + 1}`, batchNo: nextBatchNo, handoverDate: nextDate, areaSqm: toMoneyStr(nextArea), cumulativeAreaSqm: nextCumulative }],
        }));
      } catch (err) {
        setError(err instanceof Error && err.message === 'HANDOVER_AREA_NEGATIVE' ? '移交面积不能为负数' : '登记移交批次失败');
      }
      return;
    }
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
      <form onSubmit={handleSubmit} className="mt-4 flex flex-wrap items-end gap-2">
        <input value={batchNo} onChange={(e) => setBatchNo(e.target.value)} className="mw-input w-40" aria-label="批次号" />
        <input value={handoverDate} onChange={(e) => setHandoverDate(e.target.value)} className="mw-input w-36" aria-label="移交日期" />
        <input value={areaSqm} onChange={(e) => setAreaSqm(e.target.value)} className="mw-input w-32 tabular-nums" aria-label="移交面积" />
        <button type="submit" disabled={saving} data-testid="handover-submit" className="mw-btn mw-btn-primary">{saving ? '提交中...' : '登记移交批次'}</button>
        {error ? <span role="alert" data-testid="handover-error" className="text-[12.5px] text-mw-dangerInk">{error}</span> : null}
      </form>
      <div className="mt-4 overflow-x-auto">
        <table className="mw-table" data-testid="handover-batch-table">
          <thead>
            <tr><th>批次号</th><th>移交日期</th><th>本次移交面积</th><th>累计移交面积</th></tr>
          </thead>
          <tbody>
            {ledger.batches.map((b) => (
              <tr key={b.id} data-testid={`handover-batch-row-${b.id}`}>
                <td className="text-mw-ink">{b.batchNo}</td>
                <td className="tabular-nums text-mw-ink2">{b.handoverDate}</td>
                <td className="tabular-nums text-mw-ink">{formatArea(b.areaSqm)}</td>
                <td className="tabular-nums text-mw-ink">{formatArea(b.cumulativeAreaSqm)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </SectionCard>
  );
}
