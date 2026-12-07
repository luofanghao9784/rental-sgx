/**
 * 退租模块的写操作（流程 E：退租 → 验房 → 结算 → 四级审批 → 退款；E2：换房）。
 *
 * 原型阶段没有后端，所有写操作都改内存 store。
 * 硬约束：
 * - 验房只允许租赁负责人执行；退款只允许财务执行
 * - 四级审批（租赁负责人验房 → 业务经理 → 分管 / 区域经理 → 财务核对退款）没走完，一律不可退款
 * - 换房单走余额转用、不做退款，服务费恒为 0.00
 * - 房屋问题导致的提前退租金额未定（Q-08），不可退款
 * - 金额一律走 Decimal 工具，不做浮点
 */
import { compareMoney } from '@sgx/domain-rules/money';
import { isDateStr } from './date';
import { allApproved, buildApprovalChain, currentNode, roleDefinition } from './role';
import { parseMoneyInput } from './room-actions';
import { CHECKOUT_NOTICE_DAYS, EXCHANGE_SERVICE_FEE, cleaningFee } from './rules';
import { checkoutView } from './selectors';
import { prototypeStore } from './store';
import type {
  Checkout,
  CheckoutReason,
  CheckoutStatus,
  Inspection,
  InspectionItem,
  PrototypeDataset,
  RefundRecord,
} from './types';

export interface ActionResult {
  ok: boolean;
  message: string;
  /** 创建成功时返回新对象 id。 */
  id?: string;
}

export const CHECKOUT_STATUS_LABEL: Record<CheckoutStatus, string> = {
  PENDING_INSPECTION: '待验房',
  PENDING_APPROVAL: '审批中',
  PENDING_REFUND: '待退款',
  REFUNDED: '已退款',
  CANCELLED: '已取消',
};

/** 换房与房屋问题分支必须填写房屋问题原因。 */
export const HOUSE_ISSUE_REASONS: CheckoutReason[] = ['换房', '房屋问题'];

export interface CheckoutDraft {
  contractId: string;
  reason: CheckoutReason;
  expectedDate: string;
  refundAccount: string;
  houseIssueReason: string;
}

export interface InspectionDraft {
  checkoutId: string;
  /** 验房日：默认取预计退租日，用来复现「验房 12-09 + 7 天 = 退款截止 12-16」。 */
  inspectionDate: string;
  /** 损坏项名称，空串表示全部完好。 */
  damagedItem: string;
  damageAmount: string;
  notClean: boolean;
  electricityBalance: string;
  conclusion: string;
}

function refuse(message: string): ActionResult {
  prototypeStore.setState((previous) => ({
    ...previous,
    notice: { tone: 'error', text: message },
  }));
  return { ok: false, message };
}

function commit(dataset: PrototypeDataset, message: string, id?: string): ActionResult {
  prototypeStore.setState((previous) => ({
    ...previous,
    dataset,
    notice: { tone: 'success', text: message },
  }));
  return { ok: true, message, id };
}

function nextCheckoutId(dataset: PrototypeDataset): string {
  let max = 0;
  for (const item of dataset.checkouts) {
    const matched = /(\d+)$/.exec(item.id);
    if (matched) max = Math.max(max, Number(matched[1]));
  }
  return `测试-勿用·退租单-${String(max + 1).padStart(2, '0')}`;
}

/**
 * 距合同到期的天数与「提前 30 天申请」提示。
 *
 * 需求基线要求退租提前 30 天申请；原型把这条做成警告而不是拦截，
 * 否则到期日临近的合同无法演示退租结算算例。
 */
export function noticeWarning(daysToEnd: number): string | null {
  if (daysToEnd >= CHECKOUT_NOTICE_DAYS) return null;
  return `距合同到期 ${daysToEnd} 天，不足提前 ${CHECKOUT_NOTICE_DAYS} 天申请的要求（原型只提示，不阻断）`;
}

/** 发起退租：生成退租单，状态「待验房」，审批链四节点全部待签。 */
export function createCheckout(draft: CheckoutDraft): ActionResult {
  const { dataset, today } = prototypeStore.getState();

  const contract = dataset.contracts.find((item) => item.id === draft.contractId);
  if (!contract) return refuse(`合同不存在：${draft.contractId}`);
  if (contract.status === 'TERMINATED') return refuse(`合同 ${contract.id} 已终止，不可重复退租`);
  if (dataset.checkouts.some((item) => item.contractId === contract.id)) {
    return refuse(`合同 ${contract.id} 已有退租单，不可重复发起`);
  }
  if (!isDateStr(draft.expectedDate)) return refuse('预计退租日格式必须是 YYYY-MM-DD');

  const account = draft.refundAccount.trim();
  if (!account) return refuse('退款账户不能为空');

  const houseIssue = draft.houseIssueReason.trim();
  if (HOUSE_ISSUE_REASONS.includes(draft.reason) && !houseIssue) {
    return refuse(`退租原因「${draft.reason}」必须填写房屋问题原因`);
  }

  const id = nextCheckoutId(dataset);
  const checkout: Checkout = {
    id,
    contractId: contract.id,
    roomId: contract.roomId,
    tenantId: contract.tenantId,
    reason: draft.reason,
    houseIssueReason: houseIssue || null,
    applyDate: today,
    expectedDate: draft.expectedDate,
    refundAccount: account,
    status: 'PENDING_INSPECTION',
    inspection: null,
    deductions: [],
    approvals: buildApprovalChain(),
    refund: null,
    exchange: null,
    // 房屋问题导致的提前退租金额未定，页面标「金额待确认（Q-08）」。
    amountPendingConfirm: draft.reason === '房屋问题',
    createdAt: today,
  };

  return commit(
    { ...dataset, checkouts: [...dataset.checkouts, checkout] },
    `退租单 ${id} 已发起，等待租赁负责人验房`,
    id,
  );
}

/**
 * 验房：逐项过家具家电清单，可标一件损坏并给赔付金额。
 *
 * 清洁费 = 面积 × 5 元/㎡（只在未保洁时收）。验房完成后状态转「审批中」。
 */
export function submitInspection(draft: InspectionDraft): ActionResult {
  const { dataset, role } = prototypeStore.getState();
  if (role !== 'LEASING') {
    return refuse(`验房由租赁负责人执行，当前角色是「${roleDefinition(role).name}」`);
  }

  const checkout = dataset.checkouts.find((item) => item.id === draft.checkoutId);
  if (!checkout) return refuse(`退租单不存在：${draft.checkoutId}`);
  if (checkout.status !== 'PENDING_INSPECTION') {
    return refuse(
      `退租单 ${checkout.id} 当前状态是「${CHECKOUT_STATUS_LABEL[checkout.status]}」，不可验房`,
    );
  }

  const room = dataset.rooms.find((item) => item.id === checkout.roomId);
  if (!room) return refuse(`房间不存在：${checkout.roomId}`);

  if (!isDateStr(draft.inspectionDate)) return refuse('验房日格式必须是 YYYY-MM-DD');

  const damaged = draft.damagedItem.trim();
  let damage = '0.00';
  if (damaged) {
    if (!room.furnishing.some((item) => item.name === damaged)) {
      return refuse(`家具家电清单里没有「${damaged}」`);
    }
    const parsed = parseMoneyInput(draft.damageAmount);
    if (parsed === null) return refuse('损坏赔付金额格式非法（只接受非负两位小数）');
    if (compareMoney(parsed, '0.00') <= 0) return refuse('损坏赔付金额必须大于 0');
    damage = parsed;
  }

  const balance = parseMoneyInput(draft.electricityBalance);
  if (balance === null) return refuse('电费余额格式非法（只接受非负两位小数）');

  const conclusion = draft.conclusion.trim() || '测试-勿用·验房完成';
  const items: InspectionItem[] = room.furnishing.map((item) =>
    item.name === damaged
      ? {
          name: item.name,
          category: item.category,
          quantity: item.quantity,
          status: '损坏' as const,
          damageAmount: damage,
          note: conclusion,
        }
      : {
          name: item.name,
          category: item.category,
          quantity: item.quantity,
          status: '完好' as const,
          damageAmount: '0.00',
          note: null,
        },
  );

  const inspection: Inspection = {
    inspector: roleDefinition('LEASING').person,
    at: draft.inspectionDate,
    items,
    notClean: draft.notClean,
    cleaningFee: cleaningFee(room.area, draft.notClean),
    electricityBalance: balance,
    conclusion,
  };

  const checkouts = dataset.checkouts.map((item) =>
    item.id === checkout.id
      ? { ...item, inspection, status: 'PENDING_APPROVAL' as const }
      : item,
  );

  return commit(
    { ...dataset, checkouts },
    `退租单 ${checkout.id} 已验房，进入四级审批`,
    checkout.id,
  );
}

/** 审批：只有当前节点对应的角色能签；四节点全通过后状态转「待退款」。 */
export function approveCheckout(checkoutId: string, opinion: string): ActionResult {
  const { dataset, today, role } = prototypeStore.getState();

  const checkout = dataset.checkouts.find((item) => item.id === checkoutId);
  if (!checkout) return refuse(`退租单不存在：${checkoutId}`);
  if (checkout.status !== 'PENDING_APPROVAL') {
    return refuse(
      `退租单 ${checkout.id} 当前状态是「${CHECKOUT_STATUS_LABEL[checkout.status]}」，不可审批`,
    );
  }

  const node = currentNode(checkout.approvals);
  if (!node) return refuse(`退租单 ${checkout.id} 审批已全部完成，无需重复操作`);
  if (node.role !== role) {
    return refuse(
      `当前节点「${node.name}」由${roleDefinition(node.role).name}执行，当前角色是「${roleDefinition(role).name}」`,
    );
  }

  const definition = roleDefinition(role);
  const approvals = checkout.approvals.map((item) =>
    item.node === node.node
      ? {
          ...item,
          status: 'APPROVED' as const,
          actor: definition.person,
          at: today,
          opinion: opinion.trim() || '测试-勿用·同意',
        }
      : item,
  );
  const done = allApproved(approvals);

  const checkouts = dataset.checkouts.map((item) =>
    item.id === checkout.id
      ? {
          ...item,
          approvals,
          status: done ? ('PENDING_REFUND' as const) : ('PENDING_APPROVAL' as const),
        }
      : item,
  );

  return commit(
    { ...dataset, checkouts },
    done
      ? `退租单 ${checkout.id} 四级审批已全部通过，可由财务核对退款`
      : `退租单 ${checkout.id} 已通过「${node.name}」，等待下一节点`,
    checkout.id,
  );
}

/**
 * 退款：仅财务执行，且审批必须已走完。
 *
 * 换房单走余额转用不做退款；房屋问题单金额待确认（Q-08）不做退款。
 * 成功后合同终止、房间回到可租。
 */
export function confirmRefund(checkoutId: string): ActionResult {
  const { dataset, today, role } = prototypeStore.getState();

  const checkout = dataset.checkouts.find((item) => item.id === checkoutId);
  if (!checkout) return refuse(`退租单不存在：${checkoutId}`);
  if (role !== 'FINANCE') {
    return refuse(`退款由财务执行，当前角色是「${roleDefinition(role).name}」`);
  }
  if (checkout.reason === '换房') {
    return refuse(`换房单走余额转用，不做退款；换房服务费恒为 ${EXCHANGE_SERVICE_FEE}`);
  }
  if (checkout.amountPendingConfirm) {
    return refuse('房屋问题导致的提前退租金额待确认（Q-08），暂不可退款');
  }

  const view = checkoutView(dataset, checkout, today, role);
  if (view.refundBlockedReason) return refuse(view.refundBlockedReason);
  const settlement = view.settlement;
  if (!settlement) return refuse('尚未验房，不可退款');

  const refund: RefundRecord = {
    amount: settlement.refundable,
    at: today,
    account: checkout.refundAccount,
    operator: roleDefinition('FINANCE').person,
  };

  const checkouts = dataset.checkouts.map((item) =>
    item.id === checkout.id ? { ...item, refund, status: 'REFUNDED' as const } : item,
  );
  const contracts = dataset.contracts.map((item) =>
    item.id === checkout.contractId ? { ...item, status: 'TERMINATED' as const } : item,
  );
  const rooms = dataset.rooms.map((item) =>
    item.id === checkout.roomId
      ? { ...item, status: 'AVAILABLE' as const, contractId: null, tenantId: null }
      : item,
  );

  return commit(
    { ...dataset, checkouts, contracts, rooms },
    `退租单 ${checkout.id} 已退款 ${settlement.refundable}，合同终止、房间回到可租`,
    checkout.id,
  );
}
