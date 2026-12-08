'use client';

import Link from 'next/link';
import {
  AlarmClock,
  ArrowRight,
  Building2,
  CheckCircle2,
  DoorOpen,
  FileClock,
  FilePlus2,
  KeyRound,
  LayoutGrid,
  Wrench,
} from 'lucide-react';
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
    title: '房源整备 → 可租',
    steps: ['房间详情逐项配家具家电', '未配完时招租按钮置灰并给出原因', '配完后房态转「可租」'],
    entry: '/rooms/15-01-04',
    entryLabel: '打开整备演示房间',
  },
  {
    key: 'B',
    title: '登记 → 现场初审 → 住建终审',
    steps: ['登记租客与同住人', '现场初审通过后进终审', '同住人身份证去重、一家庭一间拦截'],
    entry: '/tenants/new',
    entryLabel: '去登记租客',
  },
  {
    key: 'C',
    title: '签约 → 账期预览 → 收款',
    steps: ['选可租房间生成合同', '预览 4 期账期与到期交费日', '签约当天收款并把备案置为「待录入」'],
    entry: '/contracts/new',
    entryLabel: '去新签合同',
  },
  {
    key: 'D',
    title: '逾期 → 违约金 → 减免留痕',
    steps: ['逾期账单自动计违约金', '减免必须填原因并记录操作人', '减免记录在账单详情可查'],
    entry: '/finance/arrears',
    entryLabel: '打开逾期催收',
  },
  {
    key: 'E',
    title: '退租 → 验房 → 结算 → 四级审批 → 退款',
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
  const pendingFilings = dataset.contracts.filter((contract) => contract.filingStatus === '待录入').length;

  const share = (count: number) => `${Math.round((count / Math.max(1, stats.total)) * 100)}%`;

  return (
    <div className="mw-stagger flex flex-col gap-4">
      <PageHeader
        title="工作台"
        subtitle={
          <>
            当前角色 <span className="font-medium text-mw-ink">{roleName(role)}</span>，基准今天{' '}
            <span className="tabular-nums font-medium text-mw-ink">{today}</span>
            。全部数据为「测试-勿用」假数据。
          </>
        }
        badges={<StatusPill tone="info">原型演示</StatusPill>}
        actions={
          <>
            <Link href="/rooms" className="mw-btn mw-btn-outline">
              <LayoutGrid className="h-3.5 w-3.5" />
              房态总览
            </Link>
            <Link href="/contracts/new" className="mw-btn mw-btn-primary">
              <FilePlus2 className="h-3.5 w-3.5" />
              新签合同
            </Link>
          </>
        }
      />

      <SectionCard
        title="房源与出租率"
        extra={<PendingBadge label="出租率口径待确认" />}
      >
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <StatCard
            label="房间总数"
            value={formatCount(stats.total)}
            hint="2 栋 × 28 层 × 8 间"
            testId="stat-total"
            icon={<Building2 className="h-4 w-4" />}
          />
          <StatCard
            label="已配完"
            value={formatCount(stats.cleared)}
            hint="可租 + 在租"
            testId="stat-cleared"
            icon={<CheckCircle2 className="h-4 w-4" />}
          />
          <StatCard
            label="在租"
            value={formatCount(stats.occupied)}
            testId="stat-occupied"
            icon={<KeyRound className="h-4 w-4" />}
          />
          <StatCard
            label="空置（可租）"
            value={formatCount(stats.available)}
            testId="stat-available"
            icon={<DoorOpen className="h-4 w-4" />}
          />
          <StatCard
            label="未配完"
            value={formatCount(stats.uncleared)}
            testId="stat-uncleared"
            icon={<Wrench className="h-4 w-4" />}
            className="col-span-2 lg:col-span-1"
          />
        </div>

        <div className="mt-4 rounded-mw-md border border-mw-line bg-mw-surfaceSubtle p-3.5">
          <div className="flex items-center justify-between text-[12px] text-mw-ink3">
            <span>房间结构</span>
            <span className="tabular-nums">共 {formatCount(stats.total)} 间</span>
          </div>
          <div
            className="mw-meter mt-2"
            role="img"
            aria-label={`在租 ${stats.occupied} 间，可租 ${stats.available} 间，未配完 ${stats.uncleared} 间`}
          >
            <div className="mw-meter-segment bg-mw-cobalt" style={{ width: share(stats.occupied) }} />
            <div className="mw-meter-segment bg-mw-success" style={{ width: share(stats.available) }} />
            <div className="mw-meter-segment bg-mw-ink4" style={{ width: share(stats.uncleared) }} />
          </div>
          <div className="mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[12px] text-mw-ink2">
            <span className="flex items-center gap-1.5">
              <span className="mw-legend-dot bg-mw-cobalt" />
              在租 <span className="tabular-nums">{stats.occupied}</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="mw-legend-dot bg-mw-success" />
              可租 <span className="tabular-nums">{stats.available}</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="mw-legend-dot bg-mw-ink4" />
              未配完 <span className="tabular-nums">{stats.uncleared}</span>
            </span>
          </div>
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
        <div className="grid gap-3 sm:grid-cols-2">
          <StatCard
            label="项目"
            value={dataset.project.name}
            hint={dataset.project.city}
            className="sm:col-span-1"
          />
          <StatCard
            label="委托协议建筑面积"
            value={formatArea(dataset.project.contractedArea)}
            hint="独立字段，不等于房间面积之和"
          />
          <StatCard
            label="首批单价区间"
            value={
              <span className="text-[19px] leading-[34px]">
                {formatUnitPrice(dataset.project.firstBatchPriceLow).replace(' 元/㎡/月', '')} ~{' '}
                {formatUnitPrice(dataset.project.firstBatchPriceHigh).replace(' 元/㎡/月', '')}
              </span>
            }
            hint="元/㎡/月 · 首批挂牌区间"
          />
          <StatCard label="供电局电价" value="—" hint="拍板项 P-4 未给" pending />
        </div>
      </SectionCard>

      <SectionCard title="今日待办">
        <div className="grid gap-3 sm:grid-cols-3">
          <StatCard
            label="逾期账单"
            value={formatCount(overdueViews.length)}
            hint={`违约金合计 ¥${formatMoney(overdueFee)}`}
            testId="stat-overdue"
            icon={<AlarmClock className="h-4 w-4" />}
          />
          <StatCard
            label="未完结退租单"
            value={formatCount(pendingCheckouts.length)}
            hint="含换房单"
            testId="stat-checkouts"
            icon={<DoorOpen className="h-4 w-4" />}
          />
          <StatCard
            label="备案待录入"
            value={formatCount(pendingFilings)}
            hint="新签合同签约后进入待录入"
            icon={<FileClock className="h-4 w-4" />}
          />
        </div>
      </SectionCard>

      <SectionCard
        title="五条关键流程"
        extra={<span className="text-[12px] text-mw-ink3">点卡片进入对应模块</span>}
      >
        <div className="grid gap-3 lg:grid-cols-2">
          {FLOWS.map((flow) => (
            <Link
              key={flow.key}
              href={flow.entry}
              className="mw-card mw-card-interactive group flex flex-col gap-3 p-4"
            >
              <div className="flex items-center gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-mw-md bg-mw-selectedBg text-[13.5px] font-semibold text-mw-selectedText">
                  {flow.key}
                </span>
                <h3 className="min-w-0 flex-1 text-[14px] font-semibold leading-5 text-mw-ink">
                  {flow.title}
                </h3>
                <ArrowRight className="h-4 w-4 shrink-0 text-mw-ink4 transition-colors group-hover:text-mw-cobalt" />
              </div>
              <ol className="flex list-decimal flex-col gap-1 pl-4 text-[12.5px] leading-5 text-mw-ink2">
                {flow.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              <span className="mt-auto pt-1 text-[12.5px] font-medium text-mw-cobalt">
                {flow.entryLabel}
              </span>
            </Link>
          ))}
        </div>
      </SectionCard>

      <SectionCard title="本轮灰置入口">
        <p className="mb-3 text-[13px] leading-5 text-mw-ink2">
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
