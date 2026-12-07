'use client';

import React, { useState } from 'react';
import { QftPagination } from '@/components/qft-pagination';
import { ProjectSwitcher, type ProjectOption } from '@/components/project-switcher';

const PROTOTYPE_PROJECTS: ProjectOption[] = [
  { id: '测试-勿用-项目-001', name: '测试-勿用-时光序项目' },
  { id: '测试-勿用-项目-002', name: '测试-勿用-样板项目' },
];

const PROTOTYPE_ROOMS = [
  { id: 'R-001', building: '1 栋', room: '101', area: '38.50', monthlyRent: '1200.00', state: '在租' },
  { id: 'R-002', building: '1 栋', room: '102', area: '42.00', monthlyRent: '1350.00', state: '空置' },
  { id: 'R-003', building: '2 栋', room: '201', area: '51.20', monthlyRent: '1600.00', state: '在租' },
];

export default function DashboardPage() {
  const [projectId, setProjectId] = useState<string>(PROTOTYPE_PROJECTS[0].id);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  return (
    <div className="space-y-4">
      <div className="mw-page-header">
        <div>
          <h1 className="text-[18px] font-semibold text-[#191b2e]">工作台</h1>
          <p className="text-[12px] text-[#8b8fa3]">
            骨架占位页：下面是「测试-勿用」假数据，用来确认外壳、令牌与通用组件可用。
          </p>
        </div>
        <ProjectSwitcher options={PROTOTYPE_PROJECTS} value={projectId} onChange={setProjectId} />
      </div>

      <div className="mw-stagger grid gap-3 sm:grid-cols-3">
        <div className="mw-card p-4">
          <p className="text-[12px] text-[#8b8fa3]">房间总数</p>
          <p className="mt-1 text-[20px] font-semibold tabular-nums text-[#191b2e]">3</p>
        </div>
        <div className="mw-card p-4">
          <p className="text-[12px] text-[#8b8fa3]">在租</p>
          <p className="mt-1 text-[20px] font-semibold tabular-nums text-[#191b2e]">2</p>
        </div>
        <div className="mw-card p-4">
          <p className="text-[12px] text-[#8b8fa3]">本月应收</p>
          <p className="mt-1 text-[20px] font-semibold tabular-nums text-[#191b2e]">4150.00</p>
        </div>
      </div>

      <div className="mw-card overflow-hidden">
        <table className="mw-table">
          <thead>
            <tr>
              <th>楼栋</th>
              <th>房间</th>
              <th>建筑面积（㎡）</th>
              <th>月租（元）</th>
              <th>房态</th>
            </tr>
          </thead>
          <tbody>
            {PROTOTYPE_ROOMS.map((room) => (
              <tr key={room.id}>
                <td>{room.building}</td>
                <td>{room.room}</td>
                <td className="tabular-nums">{room.area}</td>
                <td className="tabular-nums">{room.monthlyRent}</td>
                <td>{room.state}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <QftPagination
        page={page}
        pageSize={pageSize}
        total={PROTOTYPE_ROOMS.length}
        onPageChange={setPage}
        onPageSizeChange={(next) => {
          setPageSize(next);
          setPage(1);
        }}
      />
    </div>
  );
}
