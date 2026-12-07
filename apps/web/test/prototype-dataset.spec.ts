import { describe, expect, it } from 'vitest';
import {
  EXAMPLE_MONTHLY_RENT,
  FURNISHING_LIST_NAME,
  createPrototypeDataset,
} from '../src/prototype/dataset';
import {
  buildPeriods,
  cleaningFee,
  contractEndDate,
  exchangeServiceFee,
  lateFee,
  rentForArea,
  settle,
  signingCashAmount,
  signingLines,
  sumAmounts,
} from '../src/prototype/rules';
import {
  billView,
  checkoutView,
  maskedTenant,
  occupancy,
  roomView,
} from '../src/prototype/selectors';
import { DEFAULT_TODAY } from '../src/prototype/store';

const dataset = createPrototypeDataset();
const roomById = (id: string) => {
  const room = dataset.rooms.find((item) => item.id === id);
  if (!room) throw new Error(`缺少房间 ${id}`);
  return room;
};
const billById = (id: string) => {
  const bill = dataset.bills.find((item) => item.id === id);
  if (!bill) throw new Error(`缺少账单 ${id}`);
  return bill;
};

describe('首批房源口径（需求基线 §3.3）', () => {
  it('448 间 = 2 栋 × 28 层 × 8 间', () => {
    expect(dataset.rooms).toHaveLength(448);
    const active = dataset.buildings.filter((building) => !building.archived);
    expect(active).toHaveLength(2);
    expect(active.map((building) => building.floors)).toEqual([28, 28]);
    expect(active.map((building) => building.roomsPerFloor)).toEqual([8, 8]);
  });

  it('每层 6 两室一厅 + 2 三室一厅', () => {
    const two = dataset.rooms.filter((room) => room.layout === '两室一厅');
    const three = dataset.rooms.filter((room) => room.layout === '三室一厅');
    expect(two).toHaveLength(336);
    expect(three).toHaveLength(112);
  });

  it('E2 栋 240 套不建档', () => {
    const e2 = dataset.buildings.find((building) => building.archived);
    expect(e2?.id).toBe('测试-勿用·E2 栋');
    expect(dataset.rooms.filter((room) => room.buildingId === e2?.id)).toHaveLength(0);
  });

  it('委托协议建筑面积是独立字段', () => {
    expect(dataset.project.contractedArea).toBe('32015.20');
    expect(dataset.project.firstBatchPriceLow).toBe('16.00');
    expect(dataset.project.firstBatchPriceHigh).toBe('18.00');
    expect(dataset.project.handoverDate).toBe('2026-12-31');
    expect(dataset.project.electricityPrice).toBe(null);
  });
});

describe('房态与出租率口径（需求基线 §3.6）', () => {
  it('448 / 已配完 120 / 在租 96 / 空置 24 / 未配完 328', () => {
    const stats = occupancy(dataset);
    expect(stats.total).toBe(448);
    expect(stats.cleared).toBe(120);
    expect(stats.occupied).toBe(96);
    expect(stats.available).toBe(24);
    expect(stats.uncleared).toBe(328);
  });

  it('整备演示房间未配完且不可招租', () => {
    const view = roomView(roomById('15-01-04'));
    expect(view.room.status).toBe('UNCLEARED');
    expect(view.missingFurnishing).toBe(3);
    expect(view.canList).toBe(false);
    expect(view.blockReason).toMatch(/家具家电未配完/);
  });

  it('签约演示房间可租', () => {
    const view = roomView(roomById('15-01-05'));
    expect(view.room.status).toBe('AVAILABLE');
    expect(view.canList).toBe(true);
    expect(view.blockReason).toBe(null);
    expect(view.room.monthlyRent).toBe('1200.00');
  });

  it('在租房间不可重复招租', () => {
    const view = roomView(roomById('15-01-01'));
    expect(view.canList).toBe(false);
    expect(view.blockReason).toBe('房间已在租，不可重复招租');
  });
});

describe('账期算例（需求基线 §3.1）', () => {
  it('3/10 签约、月租 1200 的四期账期', () => {
    const periods = buildPeriods('2026-03-10', '1200.00');
    expect(periods).toHaveLength(4);
    expect(periods[0]).toEqual({
      periodNo: 1,
      start: '2026-03-10',
      end: '2026-06-09',
      dueDate: '2026-03-10',
      amount: '3600.00',
    });
    expect(periods[1]).toEqual({
      periodNo: 2,
      start: '2026-06-10',
      end: '2026-09-09',
      dueDate: '2026-05-26',
      amount: '3600.00',
    });
    expect(periods[2].dueDate).toBe('2026-08-26');
    expect(periods[3]).toEqual({
      periodNo: 4,
      start: '2026-12-10',
      end: '2027-03-09',
      dueDate: '2026-11-25',
      amount: '3600.00',
    });
  });

  it('合同到期日是最后一期结束日', () => {
    expect(contractEndDate('2026-03-10')).toBe('2027-03-09');
    expect(contractEndDate('2025-12-10')).toBe('2026-12-09');
  });

  it('算例房间 75.00 ㎡ × 16.00 元/㎡ = 月租 1200.00', () => {
    expect(rentForArea('75.00', '16.00')).toBe('1200.00');
    expect(EXAMPLE_MONTHLY_RENT).toBe('1200.00');
  });
});

describe('签约当天收款算例（需求基线 §3.1）', () => {
  it('第一期 3600 + 押金 1000 − 定金 500 = 实收 4100', () => {
    expect(signingCashAmount('1200.00')).toBe('4100.00');
    const lines = signingLines('1200.00', 'RENT');
    expect(lines).toEqual([
      { label: '第一期房租', amount: '3600.00' },
      { label: '押金（履约保证金）', amount: '1000.00' },
      { label: '定金抵扣（抵房租）', amount: '-500.00' },
    ]);
    expect(sumAmounts(lines)).toBe('4100.00');
  });

  it('定金切「抵押金」时实收金额不变，只是科目不同', () => {
    const lines = signingLines('1200.00', 'DEPOSIT');
    expect(lines[2].label).toBe('定金抵扣（抵押金）');
    expect(sumAmounts(lines)).toBe('4100.00');
  });

  it('数据集里的签约收款记录就是 4100', () => {
    const collection = dataset.collections.find((item) => item.id === 'C-A-COL-SIGN');
    expect(collection?.amount).toBe('4100.00');
    expect(collection?.idempotencyKey.length).toBeGreaterThan(15);
  });

  it('押金 1000、定金 500', () => {
    expect(dataset.contracts.every((contract) => contract.deposit === '1000.00')).toBe(true);
    expect(dataset.contracts.every((contract) => contract.earnestMoney === '500.00')).toBe(true);
  });
});

describe('违约金算例（需求基线 §3.1、§3.2）', () => {
  it('月租 1200 × 2% × 5 天 = 120', () => {
    expect(lateFee('1200.00', 5)).toBe('120.00');
    expect(lateFee('1200.00', 13)).toBe('312.00');
    expect(lateFee('1200.00', 0)).toBe('0.00');
  });

  it('算例 A：P4 到期 2026-11-25，今天逾期 13 天、违约金 312、可解约', () => {
    const view = billView(billById('C-A-P4'), DEFAULT_TODAY);
    expect(view.bill.dueDate).toBe('2026-11-25');
    expect(view.overdueDays).toBe(13);
    expect(view.lateFeeAmount).toBe('312.00');
    expect(view.receivable).toBe('3912.00');
    expect(view.debt).toBe('3912.00');
    expect(view.state).toBe('OVERDUE');
    expect(view.terminable).toBe(true);
  });

  it('算例 B：P2 到期 2026-12-03，今天逾期 5 天、违约金 120、不可解约', () => {
    const view = billView(billById('C-B-P2'), DEFAULT_TODAY);
    expect(view.bill.dueDate).toBe('2026-12-03');
    expect(view.overdueDays).toBe(5);
    expect(view.lateFeeAmount).toBe('120.00');
    expect(view.debt).toBe('3720.00');
    expect(view.state).toBe('OVERDUE');
    expect(view.terminable).toBe(false);
  });

  it('违约金以新增明细行的形式落在账单上', () => {
    const view = billView(billById('C-B-P2'), DEFAULT_TODAY);
    expect(view.items).toHaveLength(2);
    expect(view.lateFeeItem?.kind).toBe('LATE_FEE');
    expect(view.bill.baseItems[0].amount).toBe('3600.00');
  });

  it('已收账单不产生违约金', () => {
    const view = billView(billById('C-A-P3'), DEFAULT_TODAY);
    expect(view.overdueDays).toBe(0);
    expect(view.lateFeeAmount).toBe('0.00');
    expect(view.debt).toBe('0.00');
    expect(view.state).toBe('PAID');
  });
});

describe('退租结算算例（需求基线 §3.4、§3.5）', () => {
  it('清洁费 75.00 ㎡ × 5 元/㎡ = 375.00', () => {
    expect(cleaningFee('75.00', true)).toBe('375.00');
    expect(cleaningFee('75.00', false)).toBe('0.00');
  });

  it('1000 − 200 − 375 + 85.50 = 应退 510.50，退款截止 2026-12-16', () => {
    const settlement = settle(
      {
        deposit: '1000.00',
        arrears: '0.00',
        lateFee: '0.00',
        damage: '200.00',
        cleaning: '375.00',
        electricityBalance: '85.50',
      },
      '2026-12-09',
      '2026-12-08',
    );
    expect(settlement.deductionTotal).toBe('575.00');
    expect(settlement.refundable).toBe('510.50');
    expect(settlement.topUp).toBe('0.00');
    expect(settlement.refundDeadline).toBe('2026-12-16');
    expect(settlement.lines.map((line) => line.kind)).toEqual(['损坏赔付', '清洁费']);
  });

  it('扣款超过押金时转成应补，并给出 5 日补足截止', () => {
    const settlement = settle(
      {
        deposit: '1000.00',
        arrears: '0.00',
        lateFee: '0.00',
        damage: '900.00',
        cleaning: '375.00',
        electricityBalance: '0.00',
      },
      '2026-12-09',
      '2026-12-08',
    );
    expect(settlement.refundable).toBe('0.00');
    expect(settlement.topUp).toBe('275.00');
    expect(settlement.topUpDeadline).toBe('2026-12-13');
  });
});

describe('换房（需求基线 §4.1 B-C3）', () => {
  it('服务费恒为 0.00', () => {
    expect(exchangeServiceFee()).toBe('0.00');
    const checkout = dataset.checkouts.find((item) => item.id === '测试-勿用·退租单-02');
    expect(checkout?.exchange?.serviceFee).toBe('0.00');
  });

  it('余额转用与实际收款分两块', () => {
    const checkout = dataset.checkouts.find((item) => item.id === '测试-勿用·退租单-02');
    const exchange = checkout?.exchange;
    expect(exchange?.carryOver).toHaveLength(3);
    expect(sumAmounts(exchange?.carryOver ?? [])).toBe('4600.00');
    expect(sumAmounts(exchange?.actualReceipts ?? [])).toBe('0.00');
  });

  it('换房必须填房屋问题原因', () => {
    const checkout = dataset.checkouts.find((item) => item.id === '测试-勿用·退租单-02');
    expect(checkout?.reason).toBe('换房');
    expect(checkout?.houseIssueReason).toMatch(/房屋问题/);
  });
});

describe('审批与退款闸门', () => {
  it('审批未完成不可退款，并说明卡在哪个节点', () => {
    const checkout = dataset.checkouts[0];
    const view = checkoutView(dataset, checkout, DEFAULT_TODAY, 'LEASING');
    expect(view.approved).toBe(false);
    expect(view.canRefund).toBe(false);
    expect(view.refundBlockedReason).toMatch(/审批未完成/);
    expect(view.currentNode?.name).toBe('租赁负责人验房');
  });

  it('只有当前节点的角色能签', () => {
    const checkout = dataset.checkouts[0];
    expect(checkoutView(dataset, checkout, DEFAULT_TODAY, 'LEASING').canAct).toBe(true);
    expect(checkoutView(dataset, checkout, DEFAULT_TODAY, 'FINANCE').canAct).toBe(false);
  });
});

describe('脱敏与假数据红线', () => {
  it('姓名 / 证件号 / 手机号一律走统一脱敏工具', () => {
    const tenant = dataset.tenants[0];
    const masked = maskedTenant(tenant);
    expect(masked.name).toMatch(/^测\*+$/);
    expect(masked.idCard).toMatch(/^5201\*{4}\d{4}$/);
    expect(masked.phone).toMatch(/^138\*{4}\d{4}$/);
    expect(masked.name).not.toBe(tenant.name);
    expect(masked.idCard).not.toBe(tenant.idCard);
    expect(masked.phone).not.toBe(tenant.phone);
  });

  it('假数据统一带「测试-勿用」前缀', () => {
    expect(dataset.project.name.startsWith('测试-勿用')).toBe(true);
    expect(dataset.rooms.every((room) => room.buildingName.startsWith('测试-勿用'))).toBe(true);
    expect(dataset.tenants.every((tenant) => tenant.label.startsWith('测试-勿用'))).toBe(true);
    expect(dataset.buildings.every((building) => building.name.startsWith('测试-勿用'))).toBe(true);
  });

  it('家具家电清单是样稿', () => {
    expect(FURNISHING_LIST_NAME).toBe('测试-勿用·家具家电清单-样稿');
  });

  it('数据集完全确定性', () => {
    const again = createPrototypeDataset();
    expect(again.rooms.map((room) => `${room.id}:${room.status}`)).toEqual(
      dataset.rooms.map((room) => `${room.id}:${room.status}`),
    );
    expect(again.bills).toHaveLength(dataset.bills.length);
  });
});

describe('算例房间与备案', () => {
  it('四个算例房间都在 15 栋 1 层', () => {
    expect(roomById('15-01-01').status).toBe('OCCUPIED');
    expect(roomById('15-01-02').status).toBe('OCCUPIED');
    expect(roomById('15-01-03').status).toBe('OCCUPIED');
    expect(roomById('15-01-06').status).toBe('OCCUPIED');
  });

  it('算例 C 合同 2025-12-10 签约、2026-12-09 到期，四期全部已收', () => {
    const contract = dataset.contracts.find((item) => item.id === 'C-C');
    expect(contract?.signDate).toBe('2025-12-10');
    expect(contract?.endDate).toBe('2026-12-09');
    const views = dataset.bills
      .filter((bill) => bill.contractId === 'C-C')
      .map((bill) => billView(bill, DEFAULT_TODAY));
    expect(views.every((view) => view.state === 'PAID')).toBe(true);
  });

  it('存量合同备案已录入', () => {
    expect(dataset.contracts.every((contract) => contract.filingStatus === '已录入')).toBe(true);
  });
});
