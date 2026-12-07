'use client';

import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import {
  PageHeader,
  PendingBadge,
  SectionCard,
  StatCard,
  StatusPill,
} from '@/components/prototype/ui';
import { formatArea, formatCount, formatMoney, formatOccupancy, formatUnitPrice } from '@/prototype/format';
import { roleName } from '@/prototype/role';
import { sumAmounts } from '@/prototype/rules';
import { billViews, occupancy } from '@/prototype/selectors';
import { usePrototypeState } from '@/prototype/store';

interface FlowCard {
  key: string;
  title: string;
  steps: string[];
  entry: string;
  entryLabel: string;
}

const FLOWS: FlowCard[] = [
  {
    key: 'A',
    title: 'A 房源整备 → 可租',
    steps: ['房间详情逐项配家具家电', '未配完时招租按钮置灰并给出原因', '配完后房态转「可租」'],
    entry: '/rooms/15-01-04',
    entryLabel: '打开整备演示房间',
  },
  {
    key: 'B',
    title: 'B 登记 → 现场初审 → 住建终审',
    steps: ['登记租客与同住人', '现场初审通过后进终审', '同住人身份证去重、一家庭一间拦截'],
    entry: '/tenants/new',
    entryLabel: '去登记租客',
  },
  {
    key: 'C',
    title: 'C 签约 → 账期预览 → 收款',
    steps: ['选可租房间生成合同', '预览 4 期账期与到期交费日', '签约当天收款并把备案置为「待录入」'],
    entry: '/contracts/new',
    entryLabel: '去新签合同',
  },
  {
    key: 'D',
    title: 'D 逾期 → 违约金 → 减免留痕',
    steps: ['逾期账单自动计违约金', '减免必须填原因并记录操作人', '减免记录在账单详情可查'],
    entry: '/finance/arrears',
    entryLabel: '打开逾期催收',
  },
  {
    key: 'E',
    title: 'E 退租 → 验房 → 结算 → 四级审批 → 退款',
    steps: ['租赁负责人验房并生成扣款', '四级审批逐节点签批', '审批未完成不可退款'],
    entry: '/checkouts/new',
    entryLabel: '去发起退租',
  },
];

const GREYED = [
  '租客手机端',
  '委托方只读账号',
  '业绩核算',
  '纸质件领用',
  '报修',
  '智能电表管理',
];

export default function DashboardPage() {
  const { role, today, dataset } = usePrototypeState();
  const stats = occupancy(dataset);
  const overdueViews = billViews(dataset.bills, today).filter((view) => view.state === 'OVERDUE');
  const overdueFee = sumAmounts(overdueViews.map((view) => ({ amount: view.lateFeeAmount })));
  const pendingCheckouts = dataset.checkouts.filter((item) => item.status !== 'REFUNDED');

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="工作台"
        subtitle={
          <>
            当前角色 <span className="font-medium text-[#191b2e]">{roleName(role)}</span>，基准今天{' '}
            <span className="tabular-nums font-medium text-[#191b2e]">{today}</span>
            。全部数据为「测试-勿用」假数据。
          </>
        }
        badges={<StatusPill tone="info">原型演示</StatusPill>}
      />

      <SectionCard
        title="房源与出租率"
        extra={<PendingBadge label="出租率口径待确认" />}
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <StatCard label="房间总数" value={formatCount(stats.total)} hint="2 栋 × 28 层 × 8 间" testId="stat-total" />
          <StatCard label="已配完" value={formatCount(stats.cleared)} hint="可租 + 在租" testId="stat-cleared" />
          <StatCard label="在租" value={formatCount(stats.occupied)} testId="stat-occupied" />
          <StatCard label="空置（可租）" value={formatCount(stats.available)} testId="stat-available" />
          <StatCard label="未配完" value={formatCount(stats.uncleared)} testId="stat-uncleared" />
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <StatCard
            label="出租率口径 A（在租 / 已配完）"
            value={formatOccupancy(stats.occupied, stats.cleared)}
            hint={`${stats.occupied} / ${stats.cleared}`}
            pending
            testId="stat-rate-a"
          />
          <StatCard
            label="出租率口径 B（在租 / 房间总数）"
            value={formatOccupancy(stats.occupied, stats.total)}
            hint={`${stats.occupied} / ${stats.total}`}
            pending
            testId="stat-rate-b"
          />
        </div>
      </SectionCard>

      <SectionCard title="项目口径">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard label="项目" value={dataset.project.name} hint={dataset.project.city} />
          <StatCard
            label="委托协议建筑面积"
            value={formatArea(dataset.project.contractedArea)}
            hint="独立字段，不等于房间面积之和"
          />
          <StatCard
            label="首批单价区间"
            value={`${formatUnitPrice(dataset.project.firstBatchPriceLow)} ~ ${formatUnitPrice(
              dataset.project.firstBatchPriceHigh,
            )}`}
          />
          <StatCard
            label="供电局电价"
            value="—"
            hint="拍板项 P-4 未给"
            pending
          />
        </div>
      </SectionCard>

      <SectionCard title="今日待办">
        <div className="grid gap-3 sm:grid-cols-3">
          <StatCard
            label="逾期账单"
            value={formatCount(overdueViews.length)}
            hint={`违约金合计 ¥${formatMoney(overdueFee)}`}
            testId="stat-overdue"
          />
          <StatCard
            label="未完结退租单"
            value={formatCount(pendingCheckouts.length)}
            hint="含换房单"
            testId="stat-checkouts"
          />
          <StatCard
            label="备案待录入"
            value={formatCount(
              dataset.contracts.filter((contract) => contract.filingStatus === '待录入').length,
            )}
            hint="新签合同签约后进入待录入"
          />
        </div>
      </SectionCard>

      <SectionCard title="五条关键流程" extra={<span className="text-[11.5px] text-[#8b8fa3]">点卡片进入对应模块</span>}>
        <div className="grid gap-3 lg:grid-cols-2">
          {FLOWS.map((flow) => (
            <div key={flow.key} className="mw-well flex flex-col gap-2 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[13.5px] font-semibold text-[#191b2e]">{flow.title}</h3>
                <StatusPill tone="neutral">{flow.key}</StatusPill>
              </div>
              <ol className="flex list-decimal flex-col gap-1 pl-4 text-[12px] text-[#4f5368]">
                {flow.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              <Link
                href={flow.entry}
                className="mt-1 inline-flex w-fit items-center gap-1 text-[12px] font-medium text-[#245ce5] hover:text-[#1949c7]"
              >
                {flow.entryLabel}
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          ))}
        </div>
      </SectionCard>

      <SectionCard title="本轮灰置入口">
        <p className="mb-2 text-[12.5px] text-[#4f5368]">
          以下入口在左侧导航里已置灰，本轮不做内容，M1 交付阶段补齐。
        </p>
        <div className="flex flex-wrap gap-2">
          {GREYED.map((item) => (
            <StatusPill key={item} tone="neutral">
              {item}
            </StatusPill>
          ))}
        </div>
      </SectionCard>
    </div>
  );
}
