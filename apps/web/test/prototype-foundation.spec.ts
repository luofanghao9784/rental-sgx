import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  diffDays,
  isBefore,
  isDateStr,
  isOnOrBefore,
  maxDate,
  minDate,
} from '../src/prototype/date';
import {
  formatArea,
  formatCount,
  formatMoney,
  formatOccupancy,
  formatRate,
  formatUnitPrice,
  formatYuan,
} from '../src/prototype/format';
import {
  APPROVAL_CHAIN,
  ROLES,
  allApproved,
  buildApprovalChain,
  canActOnNode,
  currentNode,
  roleName,
} from '../src/prototype/role';
import { createStore } from '../src/prototype/store-core';
import { DEFAULT_TODAY, prototypeStore, resetDemo, setRole, setToday } from '../src/prototype/store';

describe('日期工具（纯 UTC，无时区漂移）', () => {
  it('加天数跨月跨季', () => {
    expect(addDays('2026-03-10', 91)).toBe('2026-06-09');
    expect(addDays('2026-12-09', 7)).toBe('2026-12-16');
    expect(addDays('2026-05-26', -15)).toBe('2026-05-11');
  });

  it('加月份', () => {
    expect(addMonths('2026-03-10', 3)).toBe('2026-06-10');
    expect(addMonths('2026-12-10', 3)).toBe('2027-03-10');
    expect(addMonths('2026-09-18', 3)).toBe('2026-12-18');
  });

  it('加月份落在不存在的日期时收敛到当月最后一天', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
  });

  it('天数差', () => {
    expect(diffDays('2026-12-03', '2026-12-08')).toBe(5);
    expect(diffDays('2026-11-25', '2026-12-08')).toBe(13);
    expect(diffDays('2026-12-08', '2026-12-03')).toBe(-5);
    expect(diffDays('2026-12-08', '2026-12-08')).toBe(0);
  });

  it('比较与极值', () => {
    expect(isBefore('2026-12-03', '2026-12-08')).toBe(true);
    expect(isBefore('2026-12-08', '2026-12-08')).toBe(false);
    expect(isOnOrBefore('2026-12-08', '2026-12-08')).toBe(true);
    expect(maxDate('2026-12-03', '2026-12-08')).toBe('2026-12-08');
    expect(minDate('2026-12-03', '2026-12-08')).toBe('2026-12-03');
  });

  it('日期串校验', () => {
    expect(isDateStr('2026-12-08')).toBe(true);
    expect(isDateStr('2026-13-08')).toBe(true);
    expect(isDateStr('2026/12/08')).toBe(false);
    expect(isDateStr('')).toBe(false);
  });
});

describe('展示格式化（金额全程 Decimal 字符串）', () => {
  it('金额加千分位并固定两位小数', () => {
    expect(formatMoney('1200')).toBe('1,200.00');
    expect(formatMoney('4100')).toBe('4,100.00');
    expect(formatMoney('510.5')).toBe('510.50');
    expect(formatMoney('0')).toBe('0.00');
    expect(formatMoney('1234567.891')).toBe('1,234,567.89');
  });

  it('负金额保留符号', () => {
    expect(formatMoney('-500')).toBe('-500.00');
    expect(formatYuan('-500')).toBe('-¥500.00');
  });

  it('带符号金额', () => {
    expect(formatYuan('4100')).toBe('¥4,100.00');
    expect(formatYuan('0')).toBe('¥0.00');
  });

  it('比率转百分比', () => {
    expect(formatRate('0.0200')).toBe('2.00%');
    expect(formatRate('0.0110')).toBe('1.10%');
  });

  it('面积与单价', () => {
    expect(formatArea('75')).toBe('75.00 ㎡');
    expect(formatArea('32015.2')).toBe('32015.20 ㎡');
    expect(formatUnitPrice('16')).toBe('16.00 元/㎡/月');
  });

  it('出租率两种口径', () => {
    expect(formatOccupancy(96, 120)).toBe('80.00%');
    expect(formatOccupancy(96, 448)).toBe('21.43%');
    expect(formatOccupancy(0, 0)).toBe('0.00%');
  });

  it('计数加千分位', () => {
    expect(formatCount(448)).toBe('448');
    expect(formatCount(32015)).toBe('32,015');
  });
});

describe('角色与审批链', () => {
  it('五个角色，其中委托方只读灰置', () => {
    expect(ROLES).toHaveLength(5);
    expect(roleName('LEASING')).toBe('租赁负责人');
    expect(roleName('FINANCE')).toBe('财务');
    expect(roleName('BUSINESS_MANAGER')).toBe('业务经理');
    expect(roleName('REGIONAL_MANAGER')).toBe('分管 / 区域经理');
    const readonly = ROLES.find((item) => item.key === 'CLIENT_READONLY');
    expect(readonly?.enabled).toBe(false);
  });

  it('审批链是四级，顺序固定', () => {
    expect(APPROVAL_CHAIN).toHaveLength(4);
    expect(APPROVAL_CHAIN.map((item) => item.role)).toEqual([
      'LEASING',
      'BUSINESS_MANAGER',
      'REGIONAL_MANAGER',
      'FINANCE',
    ]);
    expect(buildApprovalChain().map((node) => node.status)).toEqual([
      'PENDING',
      'PENDING',
      'PENDING',
      'PENDING',
    ]);
  });

  it('节点级权限：只有当前节点的角色能签', () => {
    const nodes = buildApprovalChain();
    expect(currentNode(nodes)?.node).toBe(1);
    expect(canActOnNode(nodes, 'LEASING')).toBe(true);
    expect(canActOnNode(nodes, 'FINANCE')).toBe(false);
    expect(canActOnNode(nodes, 'BUSINESS_MANAGER')).toBe(false);
  });

  it('签完一个节点后权限跟着往后走', () => {
    const nodes = buildApprovalChain();
    nodes[0].status = 'APPROVED';
    expect(currentNode(nodes)?.node).toBe(2);
    expect(canActOnNode(nodes, 'LEASING')).toBe(false);
    expect(canActOnNode(nodes, 'BUSINESS_MANAGER')).toBe(true);
    expect(allApproved(nodes)).toBe(false);
  });

  it('四级全签完才算审批完成，签完后没人能再签', () => {
    const nodes = buildApprovalChain();
    for (const node of nodes) node.status = 'APPROVED';
    expect(allApproved(nodes)).toBe(true);
    expect(currentNode(nodes)).toBe(null);
    expect(canActOnNode(nodes, 'FINANCE')).toBe(false);
  });

  it('空审批链不算审批完成', () => {
    expect(allApproved([])).toBe(false);
  });
});

describe('外部状态容器', () => {
  it('setState 触发订阅，退订后不再触发', () => {
    const store = createStore({ count: 0 });
    let calls = 0;
    const unsubscribe = store.subscribe(() => {
      calls += 1;
    });
    store.setState((previous) => ({ count: previous.count + 1 }));
    expect(store.getState()).toEqual({ count: 1 });
    expect(calls).toBe(1);
    unsubscribe();
    store.setState({ count: 2 });
    expect(store.getState()).toEqual({ count: 2 });
    expect(calls).toBe(1);
  });

  it('相同引用不触发订阅', () => {
    const store = createStore({ count: 0 });
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    store.setState((previous) => previous);
    expect(calls).toBe(0);
  });
});

describe('原型全局状态', () => {
  it('基准今天默认是 2026-12-08', () => {
    expect(DEFAULT_TODAY).toBe('2026-12-08');
    expect(prototypeStore.getState().today).toBe('2026-12-08');
  });

  it('可以覆盖基准今天与角色', () => {
    setToday('2026-12-20');
    expect(prototypeStore.getState().today).toBe('2026-12-20');
    setRole('FINANCE');
    expect(prototypeStore.getState().role).toBe('FINANCE');
  });

  it('重置演示回到初始状态', () => {
    resetDemo();
    expect(prototypeStore.getState().today).toBe('2026-12-08');
    expect(prototypeStore.getState().role).toBe('LEASING');
    expect(prototypeStore.getState().notice?.tone).toBe('info');
  });
});
