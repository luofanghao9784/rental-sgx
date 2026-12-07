/**
 * 流程 E：退租 → 验房 → 结算 → 四级审批 → 退款（应退 510.50）。
 * 流程 E2：换房，服务费恒为 0.00，余额转用与实际收款分两块。
 *
 * 锁的是业务口径，不是页面渲染：
 * - 验房只允许租赁负责人；退款只允许财务
 * - 四级审批没走完一律不可退款，并指出卡在哪个节点
 * - 结算 = 押金 − 欠费 − 逾期违约金 − 损坏赔付 − 清洁费 + 电费余额
 * - 退款截止日 = 验房日 + 7 天
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  approveCheckout,
  confirmRefund,
  createCheckout,
  noticeWarning,
  submitInspection,
  type CheckoutDraft,
  type InspectionDraft,
} from '@/prototype/checkout-actions';
import { sumAmounts } from '@/prototype/rules';
import { checkoutView } from '@/prototype/selectors';
import { DEFAULT_TODAY, prototypeStore, resetDemo, setRole } from '@/prototype/store';
import type { Checkout, CheckoutReason, PrototypeDataset } from '@/prototype/types';

/** 需求基线 §3.5 算例：15-01-03，2025-12-10 签约，2026-12-09 到期，四期全部已收。 */
const EXAMPLE_CONTRACT_ID = 'C-C';
const EXAMPLE_INSPECTION_DATE = '2026-12-09';

function checkoutDraft(overrides: Partial<CheckoutDraft> = {}): CheckoutDraft {
  return {
    contractId: EXAMPLE_CONTRACT_ID,
    reason: '合同到期',
    expectedDate: '2026-12-09',
    refundAccount: '测试-勿用·退款账户-庚',
    houseIssueReason: '',
    ...overrides,
  };
}

function inspectionDraft(
  checkoutId: string,
  overrides: Partial<InspectionDraft> = {},
): InspectionDraft {
  return {
    checkoutId,
    inspectionDate: EXAMPLE_INSPECTION_DATE,
    damagedItem: '餐桌',
    damageAmount: '200.00',
    notClean: true,
    electricityBalance: '85.50',
    conclusion: '测试-勿用·验房：餐桌损坏，退房不干净',
    ...overrides,
  };
}

function dataset(): PrototypeDataset {
  return prototypeStore.getState().dataset;
}

function checkout(checkoutId: string): Checkout {
  const found = dataset().checkouts.find((item) => item.id === checkoutId);
  if (!found) throw new Error(`测试数据缺少退租单 ${checkoutId}`);
  return found;
}

function view(checkoutId: string) {
  const { role } = prototypeStore.getState();
  return checkoutView(dataset(), checkout(checkoutId), DEFAULT_TODAY, role);
}

/** 发起算例退租单并完成验房，返回退租单号。 */
function inspectedCheckout(): string {
  const created = createCheckout(checkoutDraft());
  if (!created.ok || !created.id) throw new Error(`退租单应创建成功：${created.message}`);
  const inspected = submitInspection(inspectionDraft(created.id));
  if (!inspected.ok) throw new Error(`验房应提交成功：${inspected.message}`);
  return created.id;
}

/** 依次切四个角色走完四级审批。 */
function approveAll(checkoutId: string): void {
  for (const role of ['LEASING', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER', 'FINANCE'] as const) {
    setRole(role);
    const result = approveCheckout(checkoutId, `测试-勿用·${role} 同意`);
    if (!result.ok) throw new Error(`节点应通过：${result.message}`);
  }
}

describe('流程 E：退租 → 验房 → 结算 → 四级审批 → 退款', () => {
  beforeEach(() => {
    resetDemo();
  });

  it('发起退租生成「待验房」退租单，审批链四节点全部待签', () => {
    const created = createCheckout(checkoutDraft());
    expect(created.ok).toBe(true);
    const item = checkout(created.id ?? '');
    expect(item.status).toBe('PENDING_INSPECTION');
    expect(item.reason).toBe('合同到期');
    expect(item.inspection).toBe(null);
    expect(item.approvals.map((node) => node.status)).toEqual([
      'PENDING',
      'PENDING',
      'PENDING',
      'PENDING',
    ]);
    expect(item.approvals.map((node) => node.name)).toEqual([
      '租赁负责人验房',
      '业务经理',
      '分管 / 区域经理',
      '财务核对退款',
    ]);
  });

  it('同一合同不可重复发起退租', () => {
    const first = createCheckout(checkoutDraft());
    expect(first.ok).toBe(true);
    const second = createCheckout(checkoutDraft());
    expect(second.ok).toBe(false);
    expect(second.message).toMatch(/已有退租单/);
  });

  it('合同不存在时拒绝发起退租', () => {
    const result = createCheckout(checkoutDraft({ contractId: 'C-不存在' }));
    expect(result.ok).toBe(false);
    expect(result.message).toBe('合同不存在：C-不存在');
  });

  it('退款账户为空时拒绝发起退租', () => {
    const result = createCheckout(checkoutDraft({ refundAccount: '  ' }));
    expect(result.ok).toBe(false);
    expect(result.message).toBe('退款账户不能为空');
  });

  it('验房只允许租赁负责人执行', () => {
    const created = createCheckout(checkoutDraft());
    const id = created.id ?? '';
    setRole('FINANCE');
    const result = submitInspection(inspectionDraft(id));
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/验房由租赁负责人执行/);
    expect(checkout(id).status).toBe('PENDING_INSPECTION');
  });

  it('验房逐项过清单，损坏项带赔付金额，清洁费 375.00', () => {
    const id = inspectedCheckout();
    const item = checkout(id);
    expect(item.status).toBe('PENDING_APPROVAL');
    expect(item.inspection?.at).toBe(EXAMPLE_INSPECTION_DATE);
    expect(item.inspection?.inspector).toBe('测试-勿用·租赁负责人');
    expect(item.inspection?.items).toHaveLength(15);
    const damaged = item.inspection?.items.filter((entry) => entry.status === '损坏') ?? [];
    expect(damaged).toHaveLength(1);
    expect(damaged[0].name).toBe('餐桌');
    expect(damaged[0].damageAmount).toBe('200.00');
    expect(item.inspection?.cleaningFee).toBe('375.00');
    expect(item.inspection?.electricityBalance).toBe('85.50');
  });

  it('损坏项必须在家具家电清单里', () => {
    const created = createCheckout(checkoutDraft());
    const result = submitInspection(
      inspectionDraft(created.id ?? '', { damagedItem: '不存在的东西' }),
    );
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/家具家电清单里没有/);
  });

  it('结算：1000 − 200 − 375 + 85.50 = 应退 510.50，退款截止 2026-12-16', () => {
    const id = inspectedCheckout();
    const result = view(id);
    expect(result.deposit).toBe('1000.00');
    expect(result.arrears).toBe('0.00');
    expect(result.lateFee).toBe('0.00');
    expect(result.damage).toBe('200.00');
    expect(result.cleaning).toBe('375.00');
    expect(result.electricityBalance).toBe('85.50');
    expect(result.settlement?.deductionTotal).toBe('575.00');
    expect(result.settlement?.refundable).toBe('510.50');
    expect(result.settlement?.topUp).toBe('0.00');
    expect(result.settlement?.refundDeadline).toBe('2026-12-16');
    expect(result.settlement?.lines.map((line) => line.kind)).toEqual(['损坏赔付', '清洁费']);
  });

  it('扣款超过押金时转成应补，并给出 5 日补足截止', () => {
    const created = createCheckout(checkoutDraft());
    const id = created.id ?? '';
    submitInspection(inspectionDraft(id, { damageAmount: '900.00' }));
    const result = view(id);
    // 1000.00 − (900.00 + 375.00) + 85.50 = −189.50 → 应补 189.50
    expect(result.settlement?.refundable).toBe('0.00');
    expect(result.settlement?.topUp).toBe('189.50');
    expect(result.settlement?.topUpDeadline).toBe('2026-12-13');
  });

  it('尚未验房不可退款', () => {
    const created = createCheckout(checkoutDraft());
    const id = created.id ?? '';
    setRole('FINANCE');
    const result = confirmRefund(id);
    expect(result.ok).toBe(false);
    expect(result.message).toBe('尚未验房，不可退款');
  });

  it('审批未完成不可退款，并指出卡在哪个节点', () => {
    const id = inspectedCheckout();
    setRole('FINANCE');
    const result = confirmRefund(id);
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/审批未完成（当前卡在：租赁负责人验房）/);
    expect(checkout(id).refund).toBe(null);
  });

  it('只有当前节点的角色能签', () => {
    const id = inspectedCheckout();
    setRole('FINANCE');
    const wrong = approveCheckout(id, '测试-勿用·越权');
    expect(wrong.ok).toBe(false);
    expect(wrong.message).toMatch(/当前节点「租赁负责人验房」由租赁负责人执行/);

    setRole('LEASING');
    const right = approveCheckout(id, '测试-勿用·同意');
    expect(right.ok).toBe(true);
    expect(checkout(id).approvals[0].actor).toBe('测试-勿用·租赁负责人');
    expect(checkout(id).approvals[0].status).toBe('APPROVED');
    expect(checkout(id).status).toBe('PENDING_APPROVAL');
  });

  it('四级审批全部通过后状态转「待退款」，退款闸门打开', () => {
    const id = inspectedCheckout();
    approveAll(id);
    const item = checkout(id);
    expect(item.status).toBe('PENDING_REFUND');
    expect(item.approvals.every((node) => node.status === 'APPROVED')).toBe(true);
    expect(item.approvals[3].actor).toBe('测试-勿用·财务');
    expect(item.approvals[3].at).toBe(DEFAULT_TODAY);
    const result = view(id);
    expect(result.approved).toBe(true);
    expect(result.canRefund).toBe(true);
    expect(result.refundBlockedReason).toBe(null);
  });

  it('审批已完成但没有待签节点时重复审批被拦截', () => {
    const id = inspectedCheckout();
    approveAll(id);
    setRole('FINANCE');
    const result = approveCheckout(id, '测试-勿用·重复');
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/当前状态是「待退款」，不可审批/);
  });

  it('退款只允许财务执行', () => {
    const id = inspectedCheckout();
    approveAll(id);
    setRole('LEASING');
    const result = confirmRefund(id);
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/退款由财务执行/);
    expect(checkout(id).status).toBe('PENDING_REFUND');
  });

  it('退款成功后合同终止、房间回到可租、记录退款 510.50', () => {
    const id = inspectedCheckout();
    approveAll(id);
    setRole('FINANCE');
    const result = confirmRefund(id);
    expect(result.ok).toBe(true);

    const item = checkout(id);
    expect(item.status).toBe('REFUNDED');
    expect(item.refund?.amount).toBe('510.50');
    expect(item.refund?.at).toBe(DEFAULT_TODAY);
    expect(item.refund?.operator).toBe('测试-勿用·财务');
    expect(item.refund?.account).toBe('测试-勿用·退款账户-庚');

    const contract = dataset().contracts.find((entry) => entry.id === EXAMPLE_CONTRACT_ID);
    expect(contract?.status).toBe('TERMINATED');
    const room = dataset().rooms.find((entry) => entry.id === '15-01-03');
    expect(room?.status).toBe('AVAILABLE');
    expect(room?.contractId).toBe(null);
  });

  it('重复退款被拦截', () => {
    const id = inspectedCheckout();
    approveAll(id);
    setRole('FINANCE');
    expect(confirmRefund(id).ok).toBe(true);
    const again = confirmRefund(id);
    expect(again.ok).toBe(false);
    expect(again.message).toBe('已退款，无需重复操作');
  });

  it('提前 30 天申请只提示不阻断', () => {
    expect(noticeWarning(1)).toMatch(/不足提前 30 天申请的要求/);
    expect(noticeWarning(30)).toBe(null);
    const created = createCheckout(checkoutDraft());
    expect(created.ok).toBe(true);
  });
});

describe('流程 E2：换房，服务费恒为 0.00', () => {
  const EXCHANGE_ID = '测试-勿用·退租单-02';

  beforeEach(() => {
    resetDemo();
  });

  it('换房服务费恒为 0.00', () => {
    const item = checkout(EXCHANGE_ID);
    expect(item.reason).toBe('换房');
    expect(item.exchange?.serviceFee).toBe('0.00');
    expect(item.exchange?.targetRoomId).toBe('15-01-05');
  });

  it('余额转用与实际收款分两块记账', () => {
    const item = checkout(EXCHANGE_ID);
    expect(item.exchange?.carryOver).toHaveLength(3);
    expect(sumAmounts(item.exchange?.carryOver ?? [])).toBe('4600.00');
    expect(sumAmounts(item.exchange?.actualReceipts ?? [])).toBe('0.00');
  });

  it('换房单不做退款', () => {
    setRole('FINANCE');
    const result = confirmRefund(EXCHANGE_ID);
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/换房单走余额转用，不做退款/);
    expect(checkout(EXCHANGE_ID).refund).toBe(null);
  });

  it('换房结算只算已到交费日的欠费，未来账期不计入', () => {
    // C-D 第 1、2 期已收；第 3 期交费日 2027-02-22、第 4 期 2027-05-25，都还没到。
    const result = view(EXCHANGE_ID);
    expect(result.arrears).toBe('0.00');
    expect(result.lateFee).toBe('0.00');
    expect(result.settlement?.refundable).toBe('1000.00');
    expect(result.settlement?.topUp).toBe('0.00');
  });

  it('换房必须填写房屋问题原因', () => {
    const result = createCheckout(
      checkoutDraft({ contractId: 'C-A', reason: '换房', houseIssueReason: '  ' }),
    );
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/必须填写房屋问题原因/);
  });

  it('换房单审批链照常推进', () => {
    setRole('LEASING');
    const result = approveCheckout(EXCHANGE_ID, '测试-勿用·同意');
    expect(result.ok).toBe(true);
    expect(checkout(EXCHANGE_ID).approvals[0].status).toBe('APPROVED');
  });
});

describe('房屋问题导致的提前退租：金额待确认（Q-08）', () => {
  const REASON: CheckoutReason = '房屋问题';

  beforeEach(() => {
    resetDemo();
  });

  it('发起时标记金额待确认，审批走完后仍不可退款', () => {
    const created = createCheckout(
      checkoutDraft({
        contractId: 'C-A',
        reason: REASON,
        expectedDate: '2026-12-08',
        houseIssueReason: '测试-勿用·房屋问题：卫生间地面渗水',
      }),
    );
    const id = created.id ?? '';
    expect(created.ok).toBe(true);
    expect(checkout(id).amountPendingConfirm).toBe(true);

    const inspected = submitInspection(
      inspectionDraft(id, { damagedItem: '', damageAmount: '0.00', notClean: false }),
    );
    expect(inspected.ok).toBe(true);
    approveAll(id);
    expect(checkout(id).status).toBe('PENDING_REFUND');

    setRole('FINANCE');
    const result = confirmRefund(id);
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/金额待确认（Q-08）/);
    expect(checkout(id).refund).toBe(null);
  });
});
