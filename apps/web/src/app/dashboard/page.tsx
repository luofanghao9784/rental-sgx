'use client';

import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { PageHeader, SectionCard, StatusPill } from '@/components/prototype/ui';
import { roleName } from '@/prototype/role';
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
  const { role, today } = usePrototypeState();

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
