/**
 * 流程 C：签约 → 账期预览 → 收款 4100 → 备案「待录入」。
 * 流程 D：逾期 → 违约金 120 → 减免留痕。
 *
 * 锁的是业务口径，不是页面渲染：
 * - 签约只生成合同与四期未收账单，签约当天收款是独立一步，实收 4100
 * - 收款与减免只允许财务执行；收款必须带 ≥16 位幂等键，重复提交一律拦截
 * - 减免必须写原因，并留下「谁减的、什么角色、什么时候」
 * - 违约金只作为新增明细行出现，不改已有明细行金额
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  collectBill,
  collectSigning,
  createContract,
  previewContract,
  registerFiling,
  waiveBill,
  type ContractDraft,
} from '@/prototype/contract-actions';
import { billView, contractView } from '@/prototype/selectors';
import { prototypeStore, resetDemo, setRole } from '@/prototype/store';
import type { Bill, Contract, Room } from '@/prototype/types';

function draft(overrides: Partial<ContractDraft> = {}): ContractDraft {
  return {
    roomId: '15-01-05',
    tenantId: 'T-壬',
    signDate: '2026-03-10',
    earnestApplied: 'RENT',
    ...overrides,
  };
}

function contract(contractId: string): Contract {
  const found = prototypeStore.getState().dataset.contracts.find((item) => item.id === contractId);
  if (!found) throw new Error(`测试数据缺少合同 ${contractId}`);
  return found;
}

function bill(billId: string): Bill {
  const found = prototypeStore.getState().dataset.bills.find((item) => item.id === billId);
  if (!found) throw new Error(`测试数据缺少账单 ${billId}`);
  return found;
}

function room(roomId: string): Room {
  const found = prototypeStore.getState().dataset.rooms.find((item) => item.id === roomId);
  if (!found) throw new Error(`测试数据缺少房间 ${roomId}`);
  return found;
}

describe('流程 C：签约 → 账期预览 → 收款 4100 → 备案待录入', () => {
  beforeEach(() => {
    resetDemo();
  });

  it('账期预览复现 3/10 签约、月租 1200 的四期账期', () => {
    const preview = previewContract(draft());
    if (!preview) throw new Error('算例房间应可签约');
    expect(preview.monthlyRent).toBe('1200.00');
    expect(preview.deposit).toBe('1000.00');
    expect(preview.earnestMoney).toBe('500.00');
    expect(preview.endDate).toBe('2027-03-09');
    expect(preview.periods.map((period) => period.dueDate)).toEqual([
      '2026-03-10',
      '2026-05-26',
      '2026-08-26',
      '2026-11-25',
    ]);
    expect(preview.periods[1].start).toBe('2026-06-10');
    expect(preview.periods[1].end).toBe('2026-09-09');
    expect(preview.periods.map((period) => period.amount)).toEqual([
      '3600.00',
      '3600.00',
      '3600.00',
      '3600.00',
    ]);
  });

  it('签约当天收款预览：第一期 3600 + 押金 1000 − 定金 500 = 4100', () => {
    const preview = previewContract(draft());
    if (!preview) throw new Error('算例房间应可签约');
    expect(preview.signingLines).toEqual([
      { label: '第一期房租', amount: '3600.00' },
      { label: '押金（履约保证金）', amount: '1000.00' },
      { label: '定金抵扣（抵房租）', amount: '-500.00' },
    ]);
    expect(preview.cashAmount).toBe('4100.00');
  });

  it('定金切「抵押金」时实收不变，只是科目不同', () => {
    const preview = previewContract(draft({ earnestApplied: 'DEPOSIT' }));
    if (!preview) throw new Error('算例房间应可签约');
    expect(preview.signingLines[2].label).toBe('定金抵扣（抵押金）');
    expect(preview.cashAmount).toBe('4100.00');
  });

  it('未定价房间与非法签约日不给预览', () => {
    expect(previewContract(draft({ roomId: '15-01-04' }))).toBeNull();
    expect(previewContract(draft({ roomId: '不存在的房间' }))).toBeNull();
    expect(previewContract(draft({ signDate: '2026-3-10' }))).toBeNull();
  });

  it('签约生成合同与四期未收账单，房间转在租，备案待录入', () => {
    const result = createContract(draft());
    expect(result.ok).toBe(true);
    expect(result.id).toBe('C-N1');

    const created = contract('C-N1');
    expect(created.filingStatus).toBe('待录入');
    expect(created.filingNo).toBeNull();
    expect(created.status).toBe('ACTIVE');
    expect(created.deposit).toBe('1000.00');
    expect(created.depositPaid).toBe('0.00');
    expect(created.earnestMoney).toBe('500.00');
    expect(created.payAheadDays).toBe(15);
    expect(created.overdueDailyRate).toBe('0.0200');
    expect(created.createdAt).toBe('2026-12-08');
    expect(created.handover).toBeNull();

    const bills = prototypeStore
      .getState()
      .dataset.bills.filter((item) => item.contractId === 'C-N1');
    expect(bills.map((item) => item.id)).toEqual(['C-N1-P1', 'C-N1-P2', 'C-N1-P3', 'C-N1-P4']);
    expect(bills.every((item) => item.received === '0.00')).toBe(true);
    expect(bills.every((item) => item.waivers.length === 0)).toBe(true);

    const signed = room('15-01-05');
    expect(signed.status).toBe('OCCUPIED');
    expect(signed.contractId).toBe('C-N1');
    expect(signed.tenantId).toBe('T-壬');
  });

  it('签约本身不落收款', () => {
    const before = prototypeStore.getState().dataset.collections.length;
    createContract(draft());
    const state = prototypeStore.getState();
    expect(state.dataset.collections.length).toBe(before);
    expect(bill('C-N1-P1').received).toBe('0.00');
  });

  it('签约前置条件不满足时拒绝并说明原因', () => {
    expect(createContract(draft({ roomId: '不存在的房间' })).message).toBe('房间不存在：不存在的房间');
    expect(createContract(draft({ tenantId: 'T-不存在' })).message).toBe('租客不存在：T-不存在');
    expect(createContract(draft({ signDate: '2026/03/10' })).message).toBe('签约日格式必须是 YYYY-MM-DD');
    expect(createContract(draft({ roomId: '15-01-04' })).message).toBe(
      '房间不可签约：家具家电未配完（还差 3 项），不可招租',
    );
    expect(createContract(draft({ roomId: '15-01-01' })).message).toBe(
      '房间不可签约：房间已在租，不可重复招租',
    );
    expect(createContract(draft({ tenantId: 'T-乙' })).message).toBe(
      '租客「测试-勿用·租客乙」尚未通过住建终审，不可签约',
    );
    expect(prototypeStore.getState().dataset.contracts.some((item) => item.id === 'C-N1')).toBe(false);
  });

  it('签约收款实收 4100，结清第 1 期并收齐押金', () => {
    createContract(draft());
    setRole('FINANCE');
    const result = collectSigning('C-N1');
    expect(result.ok).toBe(true);

    const collection = prototypeStore
      .getState()
      .dataset.collections.find((item) => item.id === 'C-N1-COL-SIGN');
    expect(collection?.amount).toBe('4100.00');
    expect(collection?.idempotencyKey).toBe('idem-sign-C-N1-2026-03-10');
    expect(collection?.operator).toBe('测试-勿用·财务');
    expect(collection?.billId).toBe('C-N1-P1');

    expect(bill('C-N1-P1').received).toBe('3600.00');
    expect(bill('C-N1-P1').invoiceIssued).toBe(true);
    expect(contract('C-N1').depositPaid).toBe('1000.00');
    expect(billView(bill('C-N1-P1'), '2026-12-08').state).toBe('PAID');
  });

  it('签约收款只允许财务执行', () => {
    createContract(draft());
    const result = collectSigning('C-N1');
    expect(result.ok).toBe(false);
    expect(result.message).toBe('收款与减免由财务执行，当前角色是「租赁负责人」');
    expect(bill('C-N1-P1').received).toBe('0.00');
    expect(contract('C-N1').depositPaid).toBe('0.00');
  });

  it('签约收款重复提交按幂等键拦截', () => {
    createContract(draft());
    setRole('FINANCE');
    expect(collectSigning('C-N1').ok).toBe(true);
    const again = collectSigning('C-N1');
    expect(again.ok).toBe(false);
    expect(again.message).toBe('重复收款请求（幂等键已存在）：idem-sign-C-N1-2026-03-10');
    expect(
      prototypeStore.getState().dataset.collections.filter((item) => item.contractId === 'C-N1').length,
    ).toBe(1);
  });

  it('第 1 期已通过其他收款结清时，签约收款被拦截', () => {
    createContract(draft());
    setRole('FINANCE');
    expect(
      collectBill({
        billId: 'C-N1-P1',
        amount: '3600',
        method: '银行转账',
        idempotencyKey: 'idem-collect-C-N1-P1-1',
      }).ok,
    ).toBe(true);

    const result = collectSigning('C-N1');
    expect(result.ok).toBe(false);
    expect(result.message).toBe('合同 C-N1 的第 1 期已收款，无需重复操作');
    expect(contract('C-N1').depositPaid).toBe('0.00');
  });

  it('备案录入推进到已录入，空备案号与重复录入被拦截', () => {
    createContract(draft());
    expect(registerFiling('C-N1', '   ').message).toBe('备案号不能为空');
    expect(contract('C-N1').filingStatus).toBe('待录入');

    const result = registerFiling('C-N1', '测试-勿用·备案号-N1');
    expect(result.ok).toBe(true);
    expect(contract('C-N1').filingStatus).toBe('已录入');
    expect(contract('C-N1').filingNo).toBe('测试-勿用·备案号-N1');

    expect(registerFiling('C-N1', '测试-勿用·备案号-N1').message).toBe(
      '合同 C-N1 备案已录入，无需重复操作',
    );
  });

  it('全链路：签约 → 账期 → 收款 4100 → 备案待录入 → 备案已录入', () => {
    createContract(draft());
    setRole('FINANCE');
    collectSigning('C-N1');

    const view = contractView(prototypeStore.getState().dataset, contract('C-N1'), '2026-12-08');
    expect(view.bills.map((item) => item.state)).toEqual(['PAID', 'OVERDUE', 'OVERDUE', 'OVERDUE']);
    expect(view.totalReceived).toBe('3600.00');
    expect(contract('C-N1').filingStatus).toBe('待录入');

    registerFiling('C-N1', '测试-勿用·备案号-N1');
    expect(contract('C-N1').filingStatus).toBe('已录入');
  });
});

describe('流程 D：逾期 → 违约金 120 → 减免留痕', () => {
  beforeEach(() => {
    resetDemo();
    setRole('FINANCE');
  });

  it('算例 B：晚交 5 天，违约金 = 1200 × 2% × 5 = 120', () => {
    const view = billView(bill('C-B-P2'), '2026-12-08');
    expect(view.overdueDays).toBe(5);
    expect(view.lateFeeAmount).toBe('120.00');
    expect(view.receivable).toBe('3720.00');
    expect(view.debt).toBe('3720.00');
    expect(view.state).toBe('OVERDUE');
    expect(view.terminable).toBe(false);
  });

  it('违约金只作为新增明细行出现，不改已有明细行金额', () => {
    const view = billView(bill('C-B-P2'), '2026-12-08');
    expect(view.items).toHaveLength(2);
    expect(view.lateFeeItem?.kind).toBe('LATE_FEE');
    expect(view.lateFeeItem?.amount).toBe('120.00');
    expect(bill('C-B-P2').baseItems[0].amount).toBe('3600.00');
  });

  it('减免 120 留下「谁减的、什么角色、什么时候、为什么」', () => {
    const result = waiveBill({ billId: 'C-B-P2', amount: '120', reason: '测试-勿用·首次逾期，减免违约金' });
    expect(result.ok).toBe(true);

    const waived = bill('C-B-P2');
    expect(waived.waivers).toHaveLength(1);
    expect(waived.waivers[0].amount).toBe('120.00');
    expect(waived.waivers[0].reason).toBe('测试-勿用·首次逾期，减免违约金');
    expect(waived.waivers[0].operator).toBe('测试-勿用·财务');
    expect(waived.waivers[0].operatorRole).toBe('FINANCE');
    expect(waived.waivers[0].at).toBe('2026-12-08');

    const view = billView(waived, '2026-12-08');
    expect(view.waived).toBe('120.00');
    expect(view.debt).toBe('3600.00');
    // 减免的是违约金，房租没结清，逾期天数与违约金行照旧。
    expect(view.overdueDays).toBe(5);
    expect(view.lateFeeAmount).toBe('120.00');
  });

  it('减免校验：原因必填、金额非法、不超过欠款、不重复减免', () => {
    expect(waiveBill({ billId: 'C-B-P2', amount: '120', reason: '  ' }).message).toBe('减免原因不能为空');
    expect(waiveBill({ billId: 'C-B-P2', amount: 'abc', reason: '测试-勿用·原因' }).message).toBe(
      '减免金额格式非法（只接受非负两位小数）',
    );
    expect(waiveBill({ billId: 'C-B-P2', amount: '0', reason: '测试-勿用·原因' }).message).toBe(
      '减免金额必须大于 0',
    );
    expect(waiveBill({ billId: 'C-B-P2', amount: '4000', reason: '测试-勿用·原因' }).message).toBe(
      '减免金额 4000.00 超过当前欠款 3720.00',
    );
    expect(waiveBill({ billId: 'C-A-P3', amount: '10', reason: '测试-勿用·原因' }).message).toBe(
      '账单 C-A-P3 已结清，无需减免',
    );
    expect(bill('C-B-P2').waivers).toHaveLength(0);
  });

  it('减免只允许财务执行', () => {
    setRole('LEASING');
    const result = waiveBill({ billId: 'C-B-P2', amount: '120', reason: '测试-勿用·原因' });
    expect(result.ok).toBe(false);
    expect(result.message).toBe('收款与减免由财务执行，当前角色是「租赁负责人」');
    expect(bill('C-B-P2').waivers).toHaveLength(0);
  });

  it('收款校验：幂等键、金额格式、金额上限、已结清', () => {
    expect(
      collectBill({ billId: 'C-B-P2', amount: '120', method: '银行转账', idempotencyKey: 'short' }).message,
    ).toBe('幂等键长度必须不少于 16 位');
    expect(
      collectBill({
        billId: 'C-B-P2',
        amount: '12.345',
        method: '银行转账',
        idempotencyKey: 'idem-collect-C-B-P2-1',
      }).message,
    ).toBe('收款金额格式非法（只接受非负两位小数）');
    expect(
      collectBill({
        billId: 'C-B-P2',
        amount: '0',
        method: '银行转账',
        idempotencyKey: 'idem-collect-C-B-P2-1',
      }).message,
    ).toBe('收款金额必须大于 0');
    expect(
      collectBill({
        billId: 'C-B-P2',
        amount: '4000',
        method: '银行转账',
        idempotencyKey: 'idem-collect-C-B-P2-1',
      }).message,
    ).toBe('收款金额 4000.00 超过当前欠款 3720.00');
    expect(
      collectBill({
        billId: 'C-A-P3',
        amount: '10',
        method: '银行转账',
        idempotencyKey: 'idem-collect-C-A-P3-1',
      }).message,
    ).toBe('账单 C-A-P3 已结清，无需收款');
    expect(bill('C-B-P2').received).toBe('0.00');
  });

  it('收款结清账单后转已结清并开具发票', () => {
    const result = collectBill({
      billId: 'C-B-P2',
      amount: '3720',
      method: '微信',
      idempotencyKey: 'idem-collect-C-B-P2-1',
    });
    expect(result.ok).toBe(true);

    const settled = bill('C-B-P2');
    expect(settled.received).toBe('3720.00');
    expect(settled.invoiceIssued).toBe(true);

    const view = billView(settled, '2026-12-08');
    expect(view.debt).toBe('0.00');
    expect(view.state).toBe('PAID');
    // 房租结清后不再计逾期，也不留违约金行。
    expect(view.overdueDays).toBe(0);
    expect(view.lateFeeItem).toBeNull();

    const collection = prototypeStore
      .getState()
      .dataset.collections.find((item) => item.idempotencyKey === 'idem-collect-C-B-P2-1');
    expect(collection?.amount).toBe('3720.00');
    expect(collection?.method).toBe('微信');
    expect(collection?.operator).toBe('测试-勿用·财务');
  });

  it('同一幂等键重复收款被拦截', () => {
    const first = collectBill({
      billId: 'C-B-P2',
      amount: '100',
      method: '银行转账',
      idempotencyKey: 'idem-collect-C-B-P2-1',
    });
    expect(first.ok).toBe(true);

    const again = collectBill({
      billId: 'C-B-P2',
      amount: '100',
      method: '银行转账',
      idempotencyKey: 'idem-collect-C-B-P2-1',
    });
    expect(again.ok).toBe(false);
    expect(again.message).toBe('重复收款请求（幂等键已存在）：idem-collect-C-B-P2-1');
    expect(bill('C-B-P2').received).toBe('100.00');
  });
});
