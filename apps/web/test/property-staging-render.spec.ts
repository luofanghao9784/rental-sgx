import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ProjectsPage from '@/app/projects/page';
import RoomDetailPage from '@/app/rooms/[roomId]/page';
import { HandoverLedgerPanel } from '@/components/property/handover-ledger-panel';
import { RoomPricingPanel } from '@/components/property/room-pricing-panel';

let mockedRoomId = '15-01-04';

vi.mock('next/navigation', () => ({
  useParams: () => ({ roomId: mockedRoomId }),
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) =>
    React.createElement('a', { href, ...rest }, children),
}));

const originalMode = process.env.NEXT_PUBLIC_PROTOTYPE_MODE;

describe('线 A / 线 D 原型模式可交互页面与渲染契约', () => {
  afterEach(() => {
    mockedRoomId = '15-01-04';
    if (originalMode === undefined) delete process.env.NEXT_PUBLIC_PROTOTYPE_MODE;
    else process.env.NEXT_PUBLIC_PROTOTYPE_MODE = originalMode;
  });

  it('HandoverLedgerPanel 在原型模式下展示移交批次表单与批次台账表', () => {
    const html = renderToStaticMarkup(
      React.createElement(HandoverLedgerPanel, {
        projectId: 'proj-1',
        prototypeMode: true,
        initialLedger: {
          projectId: 'proj-1',
          contractedAreaSqm: '32015.20',
          cumulativeHandoverAreaSqm: '32015.20',
          version: 1,
          batches: [
            {
              id: 'batch-01',
              batchNo: '测试-勿用·批次-01',
              handoverDate: '2026-12-31',
              areaSqm: '32015.20',
              cumulativeAreaSqm: '32015.20',
            },
          ],
        },
        occupancy: {
          totalRooms: 448,
          readyRooms: 120,
          occupiedRooms: 96,
          availableRooms: 24,
          unclearedRooms: 328,
          rateByReady: '0.8000',
          rateByTotal: '0.2143',
          denominatorPending: true,
          occupancyTarget: null,
          targetGapByReady: null,
          targetGapByTotal: null,
        },
      }),
    );

    expect(html.includes('data-testid="handover-submit"')).toBe(true);
    expect(html.includes('data-testid="handover-batch-table"')).toBe(true);
    expect(html.includes('测试-勿用·批次-01')).toBe(true);
    expect(html.includes('80.00%')).toBe(true);
  });

  it('ProjectsPage 默认在原型模式下渲染移交批次录入与基线台账', () => {
    delete process.env.NEXT_PUBLIC_PROTOTYPE_MODE;
    const html = renderToStaticMarkup(React.createElement(ProjectsPage));

    expect(html.includes('data-testid="handover-ledger-panel"')).toBe(true);
    expect(html.includes('data-testid="handover-submit"')).toBe(true);
    expect(html.includes('data-testid="handover-batch-table"')).toBe(true);
    expect(html.includes('测试-勿用·批次-01')).toBe(true);
  });

  it('RoomPricingPanel 渲染面积 × 单价 Decimal 试算与待采集徽标', () => {
    const html = renderToStaticMarkup(
      React.createElement(RoomPricingPanel, {
        prototypeMode: true,
        initialDetail: {
          roomId: '15-01-04',
          areaSqm: '75.00',
          areaPending: true,
          isFurnishedDecoration: true,
          readiness: false,
          unitPrice: '16.00',
          monthlyRent: null,
          pricingStatus: 'UNPRICED',
          effectivePolicy: {
            unitPriceMin: '16.00',
            unitPriceMax: '18.00',
            publicUnitPrice: null,
            assessedRent: null,
            refinedRentCapRatio: '0.8000',
            sourceScope: 'PROJECT',
            keySources: { unitPriceMin: 'PROJECT', unitPriceMax: 'PROJECT', refinedRentCapRatio: 'PROJECT' },
          },
          pendingCollectionFields: ['publicUnitPrice', 'assessedRent'],
          version: null,
        },
      }),
    );

    expect(html.includes('data-testid="room-unit-price-input"')).toBe(true);
    expect(html.includes('data-testid="room-pricing-preview-rent"')).toBe(true);
    expect(html.includes('data-testid="room-pricing-submit"')).toBe(true);
    expect(html.includes('1,200.00')).toBe(true);
    expect(html.includes('待采集')).toBe(true);
  });

  it('RoomDetailPage 在原型模式下同时挂载 RQ-003 试算面板、既有原型选择器与审计时间轴', () => {
    delete process.env.NEXT_PUBLIC_PROTOTYPE_MODE;
    mockedRoomId = '15-01-04';
    const html = renderToStaticMarkup(React.createElement(RoomDetailPage));

    expect(html.includes('data-testid="room-pricing-panel"')).toBe(true);
    expect(html.includes('data-testid="room-unit-price-input"')).toBe(true);
    expect(html.includes('data-testid="room-rent-input"')).toBe(true);
    expect(html.includes('data-testid="room-price-submit"')).toBe(true);
    expect(html.includes('data-testid="furnishing-complete-all"')).toBe(true);
    expect(html.includes('data-testid="room-audit-section"')).toBe(true);
    expect(html.includes('data-testid="audit-timeline"')).toBe(true);
    expect(html.includes('+08:00')).toBe(true);
  });
});
