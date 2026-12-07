/**
 * 原型视图模型（纯函数）。
 *
 * 页面只读这里的结果，不自己拼金额。所有「今天」相关推导都从入参 `today` 来，
 * 因此基准今天被覆盖时，整条链路会一起重算。
 */
import { maskPerson } from '@sgx/domain-rules/masking';
import { addMoney, compareMoney, subMoney } from '@sgx/domain-rules/money';
import { diffDays, isOnOrBefore, type DateStr } from './date';
import {
  type BillState,
  type OccupancyStats,
  type Settlement,
  billDebt,
  billReceivable,
  billState,
  billWaived,
  canTerminate,
  lateFee,
  occupancyStats,
  overdueDays,
  renewReminderDate,
  roomBlockReason,
  settle,
  sumAmounts,
} from './rules';
import { allApproved, canActOnNode, currentNode, type RoleKey } from './role';
import type {
  ApprovalNode,
  Bill,
  BillItem,
  Checkout,
  Cohabitant,
  Contract,
  PrototypeDataset,
  Room,
  Tenant,
} from './types';

export interface MaskedContact {
  name: string;
  idCard: string;
  phone: string;
}

/** 姓名 / 证件号 / 手机号一律走统一脱敏工具，页面不自己拼星号。 */
export function maskedContact(person: {
  name?: string | null;
  idCard?: string | null;
  phone?: string | null;
}): MaskedContact {
  return maskPerson(person);
}

export function maskedTenant(tenant: Tenant): MaskedContact {
  return maskedContact(tenant);
}

export interface BillView {
  bill: Bill;
  items: BillItem[];
  lateFeeItem: BillItem | null;
  lateFeeAmount: string;
  overdueDays: number;
  receivable: string;
  received: string;
  waived: string;
  debt: string;
  state: BillState;
  terminable: boolean;
}

/** 账单视图：违约金以新增明细行的形式落在账单上，不改已有行金额。 */
export function billView(bill: Bill, today: DateStr): BillView {
  const baseDue = sumAmounts(bill.baseItems);
  const waived = billWaived(bill.waivers);
  // 房租已结清（实收 + 减免 ≥ 应收）就不再计逾期：逾期只针对未结清金额。
  const settled = compareMoney(addMoney(bill.received, waived), baseDue) >= 0;
  const days = settled ? 0 : overdueDays(bill.dueDate, today, bill.terminated, bill.terminatedAt);
  const fee = bill.terminated || settled ? '0.00' : lateFee(bill.monthlyRent, days);
  const lateFeeItem: BillItem | null =
    compareMoney(fee, '0.00') > 0
      ? {
          id: `${bill.id}-LATE`,
          kind: 'LATE_FEE',
          label: `逾期违约金（${days} 天 × 月租 ${bill.monthlyRent} × 2%）`,
          amount: fee,
        }
      : null;
  const items = lateFeeItem ? [...bill.baseItems, lateFeeItem] : [...bill.baseItems];
  const receivable = billReceivable(items);
  const debt = billDebt(receivable, bill.received, waived);
  return {
    bill,
    items,
    lateFeeItem,
    lateFeeAmount: fee,
    overdueDays: days,
    receivable,
    received: bill.received,
    waived,
    debt,
    state: billState({ receivable, received: bill.received, waived, overdueDays: days }),
    terminable: canTerminate(days),
  };
}

export function billViews(bills: Bill[], today: DateStr): BillView[] {
  return bills.map((bill) => billView(bill, today));
}

export function billsOfContract(dataset: PrototypeDataset, contractId: string): Bill[] {
  return dataset.bills.filter((bill) => bill.contractId === contractId);
}

export interface RoomView {
  room: Room;
  missingFurnishing: number;
  blockReason: string | null;
  canList: boolean;
  electricityLow: boolean;
  powerCut: boolean;
}

export function roomView(room: Room): RoomView {
  const missingFurnishing = room.furnishing.filter((item) => !item.configured).length;
  const blockReason = roomBlockReason(room);
  const lowBalance = compareMoney(room.electricityBalance, '20.00') < 0;
  // 电费提醒与断电只针对在租房间：未配完 / 可租的房间没有用电主体，不该弹提醒。
  const inLease = room.status === 'OCCUPIED';
  return {
    room,
    missingFurnishing,
    blockReason,
    canList: blockReason === null,
    electricityLow: inLease && lowBalance,
    powerCut: inLease && compareMoney(room.electricityBalance, '0.00') === 0,
  };
}

export function occupancy(dataset: PrototypeDataset): OccupancyStats {
  return occupancyStats(dataset.rooms);
}

export interface ContractView {
  contract: Contract;
  bills: BillView[];
  totalReceivable: string;
  totalReceived: string;
  totalDebt: string;
  overdueDays: number;
  renewReminderDate: DateStr;
  daysToEnd: number;
}

export function contractView(
  dataset: PrototypeDataset,
  contract: Contract,
  today: DateStr,
): ContractView {
  const bills = billViews(billsOfContract(dataset, contract.id), today);
  const totalReceivable = sumAmounts(bills.map((view) => ({ amount: view.receivable })));
  const totalReceived = sumAmounts(bills.map((view) => ({ amount: view.received })));
  const totalDebt = sumAmounts(bills.map((view) => ({ amount: view.debt })));
  const overdueDaysValue = bills.reduce((max, view) => Math.max(max, view.overdueDays), 0);
  return {
    contract,
    bills,
    totalReceivable,
    totalReceived,
    totalDebt,
    overdueDays: overdueDaysValue,
    renewReminderDate: renewReminderDate(contract.endDate),
    daysToEnd: diffDays(today, contract.endDate),
  };
}

export interface CheckoutView {
  checkout: Checkout;
  contract: Contract | null;
  room: Room | null;
  deposit: string;
  arrears: string;
  lateFee: string;
  damage: string;
  cleaning: string;
  electricityBalance: string;
  settlement: Settlement | null;
  approvals: ApprovalNode[];
  currentNode: ApprovalNode | null;
  approved: boolean;
  canRefund: boolean;
  refundBlockedReason: string | null;
  canAct: boolean;
}

/** 退租结算视图：审批未完成一律不可退款，并给出可读原因。 */
export function checkoutView(
  dataset: PrototypeDataset,
  checkout: Checkout,
  today: DateStr,
  role: RoleKey,
): CheckoutView {
  const contract = dataset.contracts.find((item) => item.id === checkout.contractId) ?? null;
  const room = dataset.rooms.find((item) => item.id === checkout.roomId) ?? null;
  const inspection = checkout.inspection;
  const deposit = contract?.deposit ?? '0.00';

  let arrears = '0.00';
  let lateFeeTotal = '0.00';
  if (contract) {
    for (const bill of billsOfContract(dataset, contract.id)) {
      // 退租结算只算已到交费日的欠费：还没到交费日的后续账期不构成欠费，
      // 否则换房 / 提前退租时会把未来账期错当成欠费。
      if (!isOnOrBefore(bill.dueDate, today)) continue;
      const view = billView(bill, today);
      if (compareMoney(view.debt, '0.00') <= 0) continue;
      const rentDue = sumAmounts(bill.baseItems);
      const rentDebt = subMoney(subMoney(rentDue, bill.received), billWaived(bill.waivers));
      const clampedRentDebt = compareMoney(rentDebt, '0.00') < 0 ? '0.00' : rentDebt;
      arrears = addMoney(arrears, clampedRentDebt);
      lateFeeTotal = addMoney(lateFeeTotal, subMoney(view.debt, clampedRentDebt));
    }
  }

  const damage = inspection
    ? sumAmounts(inspection.items.map((item) => ({ amount: item.damageAmount })))
    : '0.00';
  const cleaning = inspection ? inspection.cleaningFee : '0.00';
  const electricityBalance = inspection ? inspection.electricityBalance : '0.00';

  const settlement = inspection
    ? settle(
        { deposit, arrears, lateFee: lateFeeTotal, damage, cleaning, electricityBalance },
        inspection.at,
        today,
      )
    : null;

  const approved = allApproved(checkout.approvals);
  const node = currentNode(checkout.approvals);
  let refundBlockedReason: string | null = null;
  if (checkout.status === 'REFUNDED') refundBlockedReason = '已退款，无需重复操作';
  else if (!inspection) refundBlockedReason = '尚未验房，不可退款';
  else if (!approved) {
    refundBlockedReason = `审批未完成（当前卡在：${node ? node.name : '未知节点'}），不可退款`;
  }

  return {
    checkout,
    contract,
    room,
    deposit,
    arrears,
    lateFee: lateFeeTotal,
    damage,
    cleaning,
    electricityBalance,
    settlement,
    approvals: checkout.approvals,
    currentNode: node,
    approved,
    canRefund: refundBlockedReason === null,
    refundBlockedReason,
    canAct: canActOnNode(checkout.approvals, role),
  };
}

/** 一家庭一间：同一户口本户主页下仍在租的房间。 */
export interface HouseholdLease {
  contractId: string;
  roomId: string;
  tenantId: string;
  tenantLabel: string;
  startDate: string;
  endDate: string;
}

export function householdLeases(
  dataset: PrototypeDataset,
  householdId: string,
): HouseholdLease[] {
  const tenantIds = new Set(
    dataset.tenants.filter((tenant) => tenant.householdId === householdId).map((tenant) => tenant.id),
  );
  return dataset.contracts
    .filter((contract) => tenantIds.has(contract.tenantId) && contract.status !== 'TERMINATED')
    .map((contract) => {
      const tenant = dataset.tenants.find((item) => item.id === contract.tenantId);
      return {
        contractId: contract.id,
        roomId: contract.roomId,
        tenantId: contract.tenantId,
        tenantLabel: tenant ? tenant.label : contract.tenantId,
        startDate: contract.startDate,
        endDate: contract.endDate,
      };
    });
}

/** 证件号是否已被占用（承租人或同住人）。返回占用方描述，null 表示未占用。 */
export function idCardHolder(
  dataset: PrototypeDataset,
  idCard: string,
): { kind: 'tenant' | 'cohabitant'; label: string } | null {
  const tenant = dataset.tenants.find((item) => item.idCard === idCard);
  if (tenant) return { kind: 'tenant', label: tenant.label };
  const cohabitant = dataset.cohabitants.find((item) => item.idCard === idCard);
  if (cohabitant) return { kind: 'cohabitant', label: `同住人（${cohabitant.relation}）` };
  return null;
}

/** 某租客的同住人列表。 */
export function cohabitantsOf(dataset: PrototypeDataset, tenantId: string): Cohabitant[] {
  return dataset.cohabitants.filter((item) => item.tenantId === tenantId);
}
