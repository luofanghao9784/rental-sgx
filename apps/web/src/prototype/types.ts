/**
 * 原型领域类型。
 *
 * 口径全部来自 `/Users/luofanghao/Documents/rental-sgx-docs/需求基线.md`。
 * 金额一律是 Decimal 收敛后的两位小数字符串，比率是四位小数字符串。
 */

export type RoomStatus = 'UNCLEARED' | 'AVAILABLE' | 'OCCUPIED';

export type LayoutType = '两室一厅' | '三室一厅';

export interface FurnitureItem {
  id: string;
  name: string;
  category: '家具' | '家电';
  quantity: number;
  /** 品牌型号：拍板项未给，页面必须显式标「待采集」。 */
  brandModel: string | null;
  configured: boolean;
  note: string | null;
}

export interface RoomBroadband {
  registered: boolean;
  account: string | null;
  registeredAt: string | null;
}

export interface RoomDoorLock {
  enabled: boolean;
  password: string | null;
  issuedAt: string | null;
}

export interface Room {
  id: string;
  buildingId: string;
  buildingName: string;
  floor: number;
  unit: string;
  layout: LayoutType;
  area: string;
  /** 单间面积是拍板项 P-2，页面要标「待采集」。 */
  areaPending: boolean;
  /** 公示单价：拍板项 P-3，留占位。 */
  listedUnitPrice: string | null;
  /** 评估租金：拍板项 P-3，留占位。 */
  assessedRent: string | null;
  /** 算例单价：只有算例房间有值，用于复现 75.00 ㎡ × 16.00 = 1200.00；页面必须标「待确认」。 */
  exampleUnitPrice: string | null;
  /** 月租：只有配完并定价后才有值。 */
  monthlyRent: string | null;
  /** 电费余额：低于 20 元提醒三次，用完断电。 */
  electricityBalance: string;
  status: RoomStatus;
  furnishing: FurnitureItem[];
  furnishingCompleted: boolean;
  broadband: RoomBroadband;
  doorLock: RoomDoorLock;
  contractId: string | null;
  tenantId: string | null;
}

export interface Building {
  id: string;
  name: string;
  floors: number;
  roomsPerFloor: number;
  /** E2 栋不建档，只在项目页提示。 */
  archived: boolean;
}

export interface Project {
  id: string;
  name: string;
  city: string;
  buildingCount: number;
  floorsPerBuilding: number;
  roomsPerFloor: number;
  /** 委托协议建筑面积，独立字段，不等于房间面积之和。 */
  contractedArea: string;
  firstBatchPriceLow: string;
  firstBatchPriceHigh: string;
  handoverDate: string;
  /** 供电局电价：拍板项 P-4，留占位。 */
  electricityPrice: string | null;
}

export type TenantStage = 'PENDING_INITIAL' | 'PENDING_FINAL' | 'APPROVED' | 'REJECTED';

export interface ReviewRecord {
  reviewer: string;
  reviewerRole: string;
  at: string;
  conclusion: '通过' | '不通过';
  opinion: string;
}

export interface EmergencyContact {
  name: string;
  phone: string;
  relation: string;
}

export interface Tenant {
  id: string;
  /** 档案标识，不是个人信息，列表主列用它。 */
  label: string;
  name: string;
  idCard: string;
  phone: string;
  gender: '男' | '女';
  age: number;
  education: string;
  householdAddress: string;
  employer: string;
  contactAddress: string;
  emergencyContact: EmergencyContact;
  /** 「家庭」占位为「同一户口本户主页」。 */
  householdId: string;
  stage: TenantStage;
  initialReview: ReviewRecord | null;
  finalReview: ReviewRecord | null;
  createdAt: string;
}

export interface Cohabitant {
  id: string;
  tenantId: string;
  name: string;
  idCard: string;
  phone: string;
  relation: string;
}

export type ContractStatus = 'PENDING_FILING' | 'ACTIVE' | 'EXCHANGING' | 'TERMINATED';

export type EarnestApplied = 'RENT' | 'DEPOSIT';

export interface BillPeriod {
  periodNo: number;
  start: string;
  end: string;
  dueDate: string;
  amount: string;
}

export interface HandoverItem {
  name: string;
  category: '家具' | '家电';
  quantity: number;
  brandModel: string | null;
  status: '完好' | '损坏';
  note: string | null;
}

export interface Handover {
  id: string;
  signedAt: string;
  signer: string;
  items: HandoverItem[];
  meterReading: string;
  doorLockPassword: string;
}

export interface Contract {
  id: string;
  roomId: string;
  tenantId: string;
  signDate: string;
  startDate: string;
  endDate: string;
  monthlyRent: string;
  deposit: string;
  depositPaid: string;
  earnestMoney: string;
  earnestApplied: EarnestApplied;
  paymentCycle: '季付';
  payAheadDays: number;
  overdueDailyRate: string;
  filingStatus: '待录入' | '已录入';
  filingNo: string | null;
  status: ContractStatus;
  periods: BillPeriod[];
  handover: Handover | null;
  createdAt: string;
}

export type BillItemKind = 'RENT' | 'DEPOSIT' | 'LATE_FEE' | 'OTHER';

export interface BillItem {
  id: string;
  kind: BillItemKind;
  label: string;
  amount: string;
}

export interface Waiver {
  id: string;
  amount: string;
  reason: string;
  operator: string;
  operatorRole: string;
  at: string;
}

export interface CollectionLine {
  label: string;
  amount: string;
}

export interface Collection {
  id: string;
  contractId: string;
  billId: string | null;
  amount: string;
  method: string;
  at: string;
  operator: string;
  idempotencyKey: string;
  lines: CollectionLine[];
}

export interface Bill {
  id: string;
  contractId: string;
  roomId: string;
  tenantId: string;
  periodNo: number;
  periodStart: string;
  periodEnd: string;
  dueDate: string;
  monthlyRent: string;
  baseItems: BillItem[];
  received: string;
  waivers: Waiver[];
  needInvoice: boolean;
  invoiceIssued: boolean;
  /** 已解约：解约后不再计违约金，欠款定格。 */
  terminated: boolean;
  terminatedAt: string | null;
}

export type CheckoutReason = '合同到期' | '换房' | '提前退租' | '房屋问题';

export type CheckoutStatus =
  | 'PENDING_INSPECTION'
  | 'PENDING_APPROVAL'
  | 'PENDING_REFUND'
  | 'REFUNDED'
  | 'CANCELLED';

export type ApprovalRole = 'LEASING' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER' | 'FINANCE';

export interface ApprovalNode {
  node: number;
  name: string;
  role: ApprovalRole;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  actor: string | null;
  at: string | null;
  opinion: string | null;
}

export type DeductionKind = '欠费' | '逾期违约金' | '损坏赔付' | '清洁费';

export interface CheckoutDeduction {
  id: string;
  kind: DeductionKind;
  label: string;
  amount: string;
}

export interface InspectionItem {
  name: string;
  category: '家具' | '家电';
  quantity: number;
  status: '完好' | '损坏';
  damageAmount: string;
  note: string | null;
}

export interface Inspection {
  inspector: string;
  at: string;
  items: InspectionItem[];
  notClean: boolean;
  cleaningFee: string;
  electricityBalance: string;
  conclusion: string;
}

export interface ExchangeInfo {
  targetRoomId: string;
  /** 换房服务费默认不收，恒为 `0.00`。 */
  serviceFee: string;
  carryOver: CollectionLine[];
  actualReceipts: CollectionLine[];
}

export interface RefundRecord {
  amount: string;
  at: string;
  account: string;
  operator: string;
}

export interface Checkout {
  id: string;
  contractId: string;
  roomId: string;
  tenantId: string;
  reason: CheckoutReason;
  /** 换房与房屋问题分支必须填。 */
  houseIssueReason: string | null;
  applyDate: string;
  expectedDate: string;
  refundAccount: string;
  status: CheckoutStatus;
  inspection: Inspection | null;
  deductions: CheckoutDeduction[];
  approvals: ApprovalNode[];
  refund: RefundRecord | null;
  exchange: ExchangeInfo | null;
  /** 房屋问题导致的提前退租，金额未定，页面标「金额待确认（Q-08）」。 */
  amountPendingConfirm: boolean;
  createdAt: string;
}

export interface PrototypeDataset {
  project: Project;
  buildings: Building[];
  rooms: Room[];
  tenants: Tenant[];
  cohabitants: Cohabitant[];
  contracts: Contract[];
  bills: Bill[];
  collections: Collection[];
  checkouts: Checkout[];
}
