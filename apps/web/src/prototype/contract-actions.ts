/**
 * 签约与账单模块的写操作（流程 C：签约 → 账期预览 → 收款；流程 D：逾期 → 违约金 → 减免）。
 *
 * 原型阶段没有后端，所有写操作都改内存 store。
 * 硬约束：
 * - 房间必须已配完且已定价（可租）才能签约；租客必须已通过住建终审
 * - 签约只生成合同与四期账单，签约当天收款是独立一步，实收金额由「第一期房租 + 押金 − 定金」推出
 * - 收款必须带 ≥16 位幂等键，重复提交一律拦截
 * - 收款与减免只允许财务执行；减免必须留痕「谁减的、什么时候减的、为什么减」
 * - 金额一律走 Decimal 工具，不做浮点
 */
import { addMoney, compareMoney } from '@sgx/domain-rules/money';
import { isDateStr } from './date';
import { roleDefinition } from './role';
import { parseMoneyInput } from './room-actions';
import {
  DEPOSIT_AMOUNT,
  EARNEST_MONEY,
  OVERDUE_DAILY_RATE,
  PAY_AHEAD_DAYS,
  buildPeriods,
  contractEndDate,
  roomBlockReason,
  signingCashAmount,
  signingLines,
  type PeriodPlan,
} from './rules';
import { billView } from './selectors';
import { prototypeStore } from './store';
import type {
  Bill,
  Collection,
  CollectionLine,
  Contract,
  EarnestApplied,
  PrototypeDataset,
} from './types';

export interface ActionResult {
  ok: boolean;
  message: string;
  /** 创建成功时返回新对象 id。 */
  id?: string;
}

export interface ContractDraft {
  roomId: string;
  tenantId: string;
  signDate: string;
  earnestApplied: EarnestApplied;
}

export interface ContractPreview {
  monthlyRent: string;
  deposit: string;
  earnestMoney: string;
  endDate: string;
  periods: PeriodPlan[];
  signingLines: CollectionLine[];
  cashAmount: string;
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

function requireFinance(): string | null {
  const { role } = prototypeStore.getState();
  if (role !== 'FINANCE') {
    return `收款与减免由财务执行，当前角色是「${roleDefinition(role).name}」`;
  }
  return null;
}

function nextContractId(dataset: PrototypeDataset): string {
  let index = 1;
  while (dataset.contracts.some((contract) => contract.id === `C-N${index}`)) index += 1;
  return `C-N${index}`;
}

/** 幂等键：≥16 位，且在收款记录里唯一。 */
function requireIdempotencyKey(dataset: PrototypeDataset, key: string): string | null {
  const trimmed = key.trim();
  if (trimmed.length < 16) return '幂等键长度必须不少于 16 位';
  if (dataset.collections.some((item) => item.idempotencyKey === trimmed)) {
    return `重复收款请求（幂等键已存在）：${trimmed}`;
  }
  return null;
}

/** 签约前的只读预览：账期表 + 签约当天收款明细。不改数据集。 */
export function previewContract(draft: ContractDraft): ContractPreview | null {
  const { dataset } = prototypeStore.getState();
  const room = dataset.rooms.find((item) => item.id === draft.roomId);
  if (!room || !room.monthlyRent || !isDateStr(draft.signDate)) return null;
  const monthlyRent = room.monthlyRent;
  return {
    monthlyRent,
    deposit: DEPOSIT_AMOUNT,
    earnestMoney: EARNEST_MONEY,
    endDate: contractEndDate(draft.signDate),
    periods: buildPeriods(draft.signDate, monthlyRent),
    signingLines: signingLines(monthlyRent, draft.earnestApplied),
    cashAmount: signingCashAmount(monthlyRent),
  };
}

/**
 * 签约：生成合同与四期账单，房间转在租，备案状态为「待录入」。
 *
 * 签约当天收款不在这里落账，由 `collectSigning` 单独一步完成。
 */
export function createContract(draft: ContractDraft): ActionResult {
  const { dataset } = prototypeStore.getState();

  const room = dataset.rooms.find((item) => item.id === draft.roomId);
  if (!room) return refuse(`房间不存在：${draft.roomId}`);
  const tenant = dataset.tenants.find((item) => item.id === draft.tenantId);
  if (!tenant) return refuse(`租客不存在：${draft.tenantId}`);
  if (!isDateStr(draft.signDate)) return refuse('签约日格式必须是 YYYY-MM-DD');

  const blocked = roomBlockReason(room);
  if (blocked) return refuse(`房间不可签约：${blocked}`);
  if (!room.monthlyRent) return refuse('房间未定价，不可签约');
  if (tenant.stage !== 'APPROVED') {
    return refuse(`租客「${tenant.label}」尚未通过住建终审，不可签约`);
  }

  const monthlyRent = room.monthlyRent;
  const periods = buildPeriods(draft.signDate, monthlyRent);
  const id = nextContractId(dataset);

  const bills: Bill[] = periods.map((period) => ({
    id: `${id}-P${period.periodNo}`,
    contractId: id,
    roomId: room.id,
    tenantId: tenant.id,
    periodNo: period.periodNo,
    periodStart: period.start,
    periodEnd: period.end,
    dueDate: period.dueDate,
    monthlyRent,
    baseItems: [
      {
        id: `${id}-P${period.periodNo}-RENT`,
        kind: 'RENT',
        label: `第 ${period.periodNo} 期房租（${period.start} 至 ${period.end}）`,
        amount: period.amount,
      },
    ],
    received: '0.00',
    waivers: [],
    needInvoice: true,
    invoiceIssued: false,
    terminated: false,
    terminatedAt: null,
  }));

  const contract: Contract = {
    id,
    roomId: room.id,
    tenantId: tenant.id,
    signDate: draft.signDate,
    startDate: periods[0].start,
    endDate: contractEndDate(draft.signDate),
    monthlyRent,
    deposit: DEPOSIT_AMOUNT,
    depositPaid: '0.00',
    earnestMoney: EARNEST_MONEY,
    earnestApplied: draft.earnestApplied,
    paymentCycle: '季付',
    payAheadDays: PAY_AHEAD_DAYS,
    overdueDailyRate: OVERDUE_DAILY_RATE,
    filingStatus: '待录入',
    filingNo: null,
    status: 'ACTIVE',
    periods: periods.map((period) => ({
      periodNo: period.periodNo,
      start: period.start,
      end: period.end,
      dueDate: period.dueDate,
      amount: period.amount,
    })),
    handover: null,
    createdAt: prototypeStore.getState().today,
  };

  const rooms = dataset.rooms.map((item) =>
    item.id === room.id
      ? { ...item, status: 'OCCUPIED' as const, contractId: id, tenantId: tenant.id }
      : item,
  );

  return commit(
    { ...dataset, rooms, contracts: [...dataset.contracts, contract], bills: [...dataset.bills, ...bills] },
    `合同 ${id} 已签约，备案状态「待录入」，请完成签约当天收款`,
    id,
  );
}

/**
 * 签约当天收款：第一期房租 + 押金 − 定金。
 *
 * 算例：月租 1200 → 3600 + 1000 − 500 = 实收 4100。重复调用按幂等键拦截。
 */
export function collectSigning(contractId: string): ActionResult {
  const problem = requireFinance();
  if (problem) return refuse(problem);

  const { dataset, today } = prototypeStore.getState();
  const contract = dataset.contracts.find((item) => item.id === contractId);
  if (!contract) return refuse(`合同不存在：${contractId}`);

  const key = `idem-sign-${contract.id}-${contract.signDate}`;
  const duplicate = requireIdempotencyKey(dataset, key);
  if (duplicate) return refuse(duplicate);

  const firstBill = dataset.bills.find(
    (bill) => bill.contractId === contract.id && bill.periodNo === 1,
  );
  if (!firstBill) return refuse(`合同 ${contract.id} 缺少第 1 期账单`);
  if (compareMoney(firstBill.received, '0.00') > 0) {
    return refuse(`合同 ${contract.id} 的第 1 期已收款，无需重复操作`);
  }

  const amount = signingCashAmount(contract.monthlyRent);
  const collection: Collection = {
    id: `${contract.id}-COL-SIGN`,
    contractId: contract.id,
    billId: firstBill.id,
    amount,
    method: '银行转账',
    at: today,
    operator: roleDefinition('FINANCE').person,
    idempotencyKey: key,
    lines: signingLines(contract.monthlyRent, contract.earnestApplied),
  };

  const rentAmount = firstBill.baseItems[0].amount;
  const bills = dataset.bills.map((bill) =>
    bill.id === firstBill.id
      ? { ...bill, received: rentAmount, invoiceIssued: bill.needInvoice }
      : bill,
  );
  const contracts = dataset.contracts.map((item) =>
    item.id === contract.id ? { ...item, depositPaid: item.deposit } : item,
  );

  return commit(
    {
      ...dataset,
      bills,
      contracts,
      collections: [...dataset.collections, collection],
    },
    `合同 ${contract.id} 签约收款 ${amount} 已入账（第 1 期房租 ${rentAmount} + 押金 ${contract.deposit} − 定金 ${contract.earnestMoney}）`,
    collection.id,
  );
}

export interface CollectDraft {
  billId: string;
  amount: string;
  method: string;
  idempotencyKey: string;
}

/** 账单收款。金额不得超过当前欠款；幂等键重复一律拦截。 */
export function collectBill(draft: CollectDraft): ActionResult {
  const problem = requireFinance();
  if (problem) return refuse(problem);

  const { dataset, today } = prototypeStore.getState();
  const bill = dataset.bills.find((item) => item.id === draft.billId);
  if (!bill) return refuse(`账单不存在：${draft.billId}`);

  const keyProblem = requireIdempotencyKey(dataset, draft.idempotencyKey);
  if (keyProblem) return refuse(keyProblem);

  const amount = parseMoneyInput(draft.amount);
  if (amount === null) return refuse('收款金额格式非法（只接受非负两位小数）');
  if (compareMoney(amount, '0.00') <= 0) return refuse('收款金额必须大于 0');

  const view = billView(bill, today);
  if (compareMoney(view.debt, '0.00') <= 0) return refuse(`账单 ${bill.id} 已结清，无需收款`);
  if (compareMoney(amount, view.debt) > 0) {
    return refuse(`收款金额 ${amount} 超过当前欠款 ${view.debt}`);
  }

  const received = addMoney(bill.received, amount);
  const collection: Collection = {
    id: `${bill.id}-COL-${dataset.collections.length + 1}`,
    contractId: bill.contractId,
    billId: bill.id,
    amount,
    method: draft.method.trim() || '银行转账',
    at: today,
    operator: roleDefinition('FINANCE').person,
    idempotencyKey: draft.idempotencyKey.trim(),
    lines: [{ label: `第 ${bill.periodNo} 期收款`, amount }],
  };

  const nextView = billView({ ...bill, received }, today);
  const bills = dataset.bills.map((item) =>
    item.id === bill.id
      ? {
          ...item,
          received,
          invoiceIssued: item.needInvoice && compareMoney(nextView.debt, '0.00') === 0,
        }
      : item,
  );

  return commit(
    { ...dataset, bills, collections: [...dataset.collections, collection] },
    `账单 ${bill.id} 已收款 ${amount}，剩余欠款 ${nextView.debt}`,
    collection.id,
  );
}

export interface WaiveDraft {
  billId: string;
  amount: string;
  reason: string;
}

/** 账单减免。必须写原因，并留下「谁减的」。 */
export function waiveBill(draft: WaiveDraft): ActionResult {
  const problem = requireFinance();
  if (problem) return refuse(problem);

  const { dataset, today, role } = prototypeStore.getState();
  const bill = dataset.bills.find((item) => item.id === draft.billId);
  if (!bill) return refuse(`账单不存在：${draft.billId}`);

  const reason = draft.reason.trim();
  if (!reason) return refuse('减免原因不能为空');

  const amount = parseMoneyInput(draft.amount);
  if (amount === null) return refuse('减免金额格式非法（只接受非负两位小数）');
  if (compareMoney(amount, '0.00') <= 0) return refuse('减免金额必须大于 0');

  const view = billView(bill, today);
  if (compareMoney(view.debt, '0.00') <= 0) return refuse(`账单 ${bill.id} 已结清，无需减免`);
  if (compareMoney(amount, view.debt) > 0) {
    return refuse(`减免金额 ${amount} 超过当前欠款 ${view.debt}`);
  }

  const definition = roleDefinition(role);
  const waiver = {
    id: `${bill.id}-W${bill.waivers.length + 1}`,
    amount,
    reason,
    operator: definition.person,
    operatorRole: definition.key,
    at: today,
  };
  const bills = dataset.bills.map((item) =>
    item.id === bill.id ? { ...item, waivers: [...item.waivers, waiver] } : item,
  );
  const nextView = billView({ ...bill, waivers: [...bill.waivers, waiver] }, today);

  return commit(
    { ...dataset, bills },
    `账单 ${bill.id} 已减免 ${amount}（${definition.name} · ${today} · ${reason}），剩余欠款 ${nextView.debt}`,
    waiver.id,
  );
}

/** 备案录入：把「待录入」推进到「已录入」，需要一个备案号。 */
export function registerFiling(contractId: string, filingNo: string): ActionResult {
  const { dataset } = prototypeStore.getState();
  const contract = dataset.contracts.find((item) => item.id === contractId);
  if (!contract) return refuse(`合同不存在：${contractId}`);
  if (contract.filingStatus === '已录入') return refuse(`合同 ${contractId} 备案已录入，无需重复操作`);

  const trimmed = filingNo.trim();
  if (!trimmed) return refuse('备案号不能为空');

  const contracts = dataset.contracts.map((item) =>
    item.id === contractId ? { ...item, filingStatus: '已录入' as const, filingNo: trimmed } : item,
  );

  return commit({ ...dataset, contracts }, `合同 ${contractId} 备案已录入：${trimmed}`);
}
