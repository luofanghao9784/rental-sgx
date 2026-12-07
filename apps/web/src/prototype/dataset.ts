/**
 * 原型 mock 数据集与算例口径。
 *
 * 全部来自 `/Users/luofanghao/Documents/rental-sgx-docs/需求基线.md` §3。
 * 硬约束：
 * - 448 间 = 2 栋 × 28 层 × 8 间，每层 6 两室一厅 + 2 三室一厅
 * - 已配完 120（可租 24 + 在租 96）、未配完 328
 * - 假数据统一带「测试-勿用」前缀；金额一律 Decimal 字符串
 * - 数据完全确定性，刷新页面结果不变
 */
import { addDays } from './date';
import {
  DEPOSIT_AMOUNT,
  EARNEST_MONEY,
  buildPeriods,
  contractEndDate,
  rentForArea,
  signingCashAmount,
  signingLines,
} from './rules';
import { buildApprovalChain } from './role';
import type {
  Bill,
  Building,
  Checkout,
  Cohabitant,
  Collection,
  Contract,
  EarnestApplied,
  FurnitureItem,
  Handover,
  LayoutType,
  Project,
  PrototypeDataset,
  Room,
  RoomStatus,
  Tenant,
  TenantStage,
} from './types';

/** 家具家电清单只有样稿，页面必须显式标「样稿」。 */
export const FURNISHING_LIST_NAME = '测试-勿用·家具家电清单-样稿';

const TWO_BEDROOM_AREA = '65.00';
const THREE_BEDROOM_AREA = '90.00';
/** 算例房间面积占位：75.00 ㎡（拍板项 P-2，待采集）。 */
export const EXAMPLE_AREA = '75.00';
/** 算例单价：16.00 元/㎡/月（拍板项 P-5，待确认）。 */
export const EXAMPLE_UNIT_PRICE = '16.00';
/** 算例月租：75.00 × 16.00 = 1200.00。 */
export const EXAMPLE_MONTHLY_RENT = rentForArea(EXAMPLE_AREA, EXAMPLE_UNIT_PRICE);

const FILLER_UNIT_PRICE = '16.00';

const FURNITURE_BASE: Array<{ name: string; category: '家具' | '家电'; quantity: number }> = [
  { name: '餐桌', category: '家具', quantity: 1 },
  { name: '餐椅', category: '家具', quantity: 4 },
  { name: '沙发', category: '家具', quantity: 1 },
  { name: '茶几', category: '家具', quantity: 1 },
  { name: '床（主卧）', category: '家具', quantity: 1 },
  { name: '床垫（主卧）', category: '家具', quantity: 1 },
  { name: '床（次卧）', category: '家具', quantity: 1 },
  { name: '床垫（次卧）', category: '家具', quantity: 1 },
  { name: '衣柜', category: '家具', quantity: 2 },
  { name: '空调', category: '家电', quantity: 2 },
  { name: '冰箱', category: '家电', quantity: 1 },
  { name: '洗衣机', category: '家电', quantity: 1 },
  { name: '热水器', category: '家电', quantity: 1 },
  { name: '燃气灶', category: '家电', quantity: 1 },
  { name: '油烟机', category: '家电', quantity: 1 },
];

const FURNITURE_THREE_BEDROOM_EXTRA: Array<{
  name: string;
  category: '家具' | '家电';
  quantity: number;
}> = [
  { name: '床（第三卧）', category: '家具', quantity: 1 },
  { name: '床垫（第三卧）', category: '家具', quantity: 1 },
  { name: '空调（三卧）', category: '家电', quantity: 1 },
];

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** Lehmer 伪随机，状态乘数不超过 2^53，保证跨机器结果一致。 */
function seededShuffle<T>(items: T[], seed: number): T[] {
  const list = [...items];
  let state = seed;
  for (let index = list.length - 1; index > 0; index -= 1) {
    state = (state * 48271) % 2147483647;
    const target = state % (index + 1);
    const temp = list[index];
    list[index] = list[target];
    list[target] = temp;
  }
  return list;
}

function furnishingFor(layout: LayoutType, roomId: string, missingCount: number): FurnitureItem[] {
  const template =
    layout === '三室一厅' ? [...FURNITURE_BASE, ...FURNITURE_THREE_BEDROOM_EXTRA] : FURNITURE_BASE;
  return template.map((item, index) => {
    const configured = index < template.length - missingCount;
    return {
      id: `${roomId}-F${pad2(index + 1)}`,
      name: item.name,
      category: item.category,
      quantity: item.quantity,
      brandModel: null,
      configured,
      note: null,
    };
  });
}

interface SpecialRoom {
  status: RoomStatus;
  area: string;
  monthlyRent: string | null;
  exampleUnitPrice: string | null;
  electricityBalance: string;
  missingFurnishing: number;
}

/** 15 栋 1 层的 6 个演示房间。 */
const SPECIAL_ROOMS: Record<string, SpecialRoom> = {
  '15-01-01': {
    status: 'OCCUPIED',
    area: EXAMPLE_AREA,
    monthlyRent: EXAMPLE_MONTHLY_RENT,
    exampleUnitPrice: EXAMPLE_UNIT_PRICE,
    electricityBalance: '12.00',
    missingFurnishing: 0,
  },
  '15-01-02': {
    status: 'OCCUPIED',
    area: EXAMPLE_AREA,
    monthlyRent: EXAMPLE_MONTHLY_RENT,
    exampleUnitPrice: EXAMPLE_UNIT_PRICE,
    electricityBalance: '36.00',
    missingFurnishing: 0,
  },
  '15-01-03': {
    status: 'OCCUPIED',
    area: EXAMPLE_AREA,
    monthlyRent: EXAMPLE_MONTHLY_RENT,
    exampleUnitPrice: EXAMPLE_UNIT_PRICE,
    electricityBalance: '85.50',
    missingFurnishing: 0,
  },
  '15-01-04': {
    status: 'UNCLEARED',
    area: EXAMPLE_AREA,
    monthlyRent: null,
    exampleUnitPrice: null,
    electricityBalance: '0.00',
    missingFurnishing: 3,
  },
  '15-01-05': {
    status: 'AVAILABLE',
    area: EXAMPLE_AREA,
    monthlyRent: EXAMPLE_MONTHLY_RENT,
    exampleUnitPrice: EXAMPLE_UNIT_PRICE,
    electricityBalance: '0.00',
    missingFurnishing: 0,
  },
  '15-01-06': {
    status: 'OCCUPIED',
    area: EXAMPLE_AREA,
    monthlyRent: EXAMPLE_MONTHLY_RENT,
    exampleUnitPrice: EXAMPLE_UNIT_PRICE,
    electricityBalance: '0.00',
    missingFurnishing: 0,
  },
};

function buildBuildings(): Building[] {
  return [
    { id: '测试-勿用·15 栋', name: '测试-勿用·15 栋', floors: 28, roomsPerFloor: 8, archived: false },
    { id: '测试-勿用·16 栋', name: '测试-勿用·16 栋', floors: 28, roomsPerFloor: 8, archived: false },
    {
      id: '测试-勿用·E2 栋',
      name: '测试-勿用·E2 栋（240 套，本轮不建档）',
      floors: 0,
      roomsPerFloor: 0,
      archived: true,
    },
  ];
}

function buildProject(): Project {
  return {
    id: '测试-勿用·项目-001',
    name: '测试-勿用·时光序',
    city: '测试-勿用·贵阳市',
    buildingCount: 2,
    floorsPerBuilding: 28,
    roomsPerFloor: 8,
    contractedArea: '32015.20',
    firstBatchPriceLow: '16.00',
    firstBatchPriceHigh: '18.00',
    handoverDate: '2026-12-31',
    electricityPrice: null,
  };
}

function layoutForUnit(unit: number): LayoutType {
  return unit <= 6 ? '两室一厅' : '三室一厅';
}

function buildRooms(): Room[] {
  const rooms: Room[] = [];
  const buildingNos = ['15', '16'];
  for (const buildingNo of buildingNos) {
    const buildingId = `测试-勿用·${buildingNo} 栋`;
    for (let floor = 1; floor <= 28; floor += 1) {
      for (let unit = 1; unit <= 8; unit += 1) {
        const id = `${buildingNo}-${pad2(floor)}-${pad2(unit)}`;
        const layout = layoutForUnit(unit);
        const special = SPECIAL_ROOMS[id];
        rooms.push({
          id,
          buildingId,
          buildingName: buildingId,
          floor,
          unit: pad2(unit),
          layout,
          area: special ? special.area : layout === '两室一厅' ? TWO_BEDROOM_AREA : THREE_BEDROOM_AREA,
          areaPending: true,
          listedUnitPrice: null,
          assessedRent: null,
          exampleUnitPrice: special ? special.exampleUnitPrice : null,
          monthlyRent: special ? special.monthlyRent : null,
          electricityBalance: special ? special.electricityBalance : '0.00',
          status: special ? special.status : 'UNCLEARED',
          furnishing: furnishingFor(layout, id, special ? special.missingFurnishing : 0),
          furnishingCompleted: special ? special.missingFurnishing === 0 : false,
          broadband: { registered: false, account: null, registeredAt: null },
          doorLock: { enabled: false, password: null, issuedAt: null },
          contractId: null,
          tenantId: null,
        });
      }
    }
  }
  return rooms;
}

/** 把 442 个非演示房间按 §3.6 的口径分配房态：92 在租 / 23 可租 / 327 未配完。 */
function assignFillerStatuses(rooms: Room[]): void {
  const pool: RoomStatus[] = [];
  for (let index = 0; index < 92; index += 1) pool.push('OCCUPIED');
  for (let index = 0; index < 23; index += 1) pool.push('AVAILABLE');
  for (let index = 0; index < 327; index += 1) pool.push('UNCLEARED');
  const shuffled = seededShuffle(pool, 20261208);
  let cursor = 0;
  for (const room of rooms) {
    if (SPECIAL_ROOMS[room.id]) continue;
    const status = shuffled[cursor];
    cursor += 1;
    room.status = status;
    if (status === 'UNCLEARED') {
      room.furnishing = furnishingFor(room.layout, room.id, 2 + (cursor % 5));
      room.furnishingCompleted = false;
      room.monthlyRent = null;
      continue;
    }
    room.furnishing = furnishingFor(room.layout, room.id, 0);
    room.furnishingCompleted = true;
    room.monthlyRent = rentForArea(room.area, FILLER_UNIT_PRICE);
    room.broadband = {
      registered: true,
      account: `测试-勿用·宽带-${room.id}`,
      registeredAt: '2026-01-05',
    };
    room.doorLock = {
      enabled: true,
      password: `测试-勿用·门锁-${room.id}`,
      issuedAt: '2026-01-05',
    };
  }
}

function fakeIdCard(index: number, birthYear: number): string {
  return `520102${birthYear}0512${String(1000 + index).slice(-4)}`;
}

function fakePhone(index: number): string {
  return `138${String(10000000 + index).slice(-8)}`;
}

interface TenantSeed {
  id: string;
  label: string;
  name: string;
  gender: '男' | '女';
  age: number;
  stage: TenantStage;
  householdId: string;
  createdAt: string;
}

const NAMED_TENANTS: TenantSeed[] = [
  {
    id: 'T-甲',
    label: '测试-勿用·租客甲',
    name: '测试-勿用·甲',
    gender: '男',
    age: 35,
    stage: 'APPROVED',
    householdId: '测试-勿用·户口本-甲',
    createdAt: '2026-03-01',
  },
  {
    id: 'T-乙',
    label: '测试-勿用·租客乙',
    name: '测试-勿用·乙',
    gender: '女',
    age: 29,
    stage: 'PENDING_INITIAL',
    householdId: '测试-勿用·户口本-乙',
    createdAt: '2026-12-01',
  },
  {
    id: 'T-丙',
    label: '测试-勿用·租客丙',
    name: '测试-勿用·丙',
    gender: '男',
    age: 41,
    stage: 'PENDING_FINAL',
    householdId: '测试-勿用·户口本-丙',
    createdAt: '2026-12-02',
  },
  {
    id: 'T-丁',
    label: '测试-勿用·租客丁',
    name: '测试-勿用·丁',
    gender: '女',
    age: 52,
    stage: 'PENDING_INITIAL',
    householdId: '测试-勿用·户口本-丁',
    createdAt: '2026-12-03',
  },
  {
    id: 'T-戊',
    label: '测试-勿用·租客戊（与甲同家庭）',
    name: '测试-勿用·戊',
    gender: '男',
    age: 33,
    stage: 'PENDING_INITIAL',
    householdId: '测试-勿用·户口本-甲',
    createdAt: '2026-12-04',
  },
  {
    id: 'T-己',
    label: '测试-勿用·租客己（算例 B）',
    name: '测试-勿用·己',
    gender: '女',
    age: 31,
    stage: 'APPROVED',
    householdId: '测试-勿用·户口本-己',
    createdAt: '2026-09-10',
  },
  {
    id: 'T-庚',
    label: '测试-勿用·租客庚（算例 C）',
    name: '测试-勿用·庚',
    gender: '男',
    age: 38,
    stage: 'APPROVED',
    householdId: '测试-勿用·户口本-庚',
    createdAt: '2025-12-01',
  },
  {
    id: 'T-辛',
    label: '测试-勿用·租客辛（换房演示）',
    name: '测试-勿用·辛',
    gender: '女',
    age: 27,
    stage: 'APPROVED',
    householdId: '测试-勿用·户口本-辛',
    createdAt: '2026-09-01',
  },
  {
    id: 'T-壬',
    label: '测试-勿用·租客壬（签约演示）',
    name: '测试-勿用·壬',
    gender: '女',
    age: 30,
    stage: 'APPROVED',
    householdId: '测试-勿用·户口本-壬',
    createdAt: '2026-03-01',
  },
];

function tenantFromSeed(seed: TenantSeed, index: number): Tenant {
  const birthYear = 2026 - seed.age;
  const approved = seed.stage === 'APPROVED';
  return {
    id: seed.id,
    label: seed.label,
    name: seed.name,
    idCard: fakeIdCard(index + 1, birthYear),
    phone: fakePhone(index + 1),
    gender: seed.gender,
    age: seed.age,
    education: index % 2 === 0 ? '本科' : '大专',
    householdAddress: `测试-勿用·户籍地-${pad2(index + 1)}`,
    employer: `测试-勿用·单位-${pad2(index + 1)}`,
    contactAddress: `测试-勿用·联系地址-${pad2(index + 1)}`,
    emergencyContact: {
      name: `测试-勿用·紧急联系人-${pad2(index + 1)}`,
      phone: fakePhone(index + 501),
      relation: '直系亲属',
    },
    householdId: seed.householdId,
    stage: seed.stage,
    initialReview: approved
      ? {
          reviewer: '测试-勿用·租赁负责人',
          reviewerRole: 'LEASING',
          at: seed.createdAt,
          conclusion: '通过',
          opinion: '测试-勿用·材料齐全，现场初审通过',
        }
      : seed.stage === 'PENDING_FINAL'
        ? {
            reviewer: '测试-勿用·租赁负责人',
            reviewerRole: 'LEASING',
            at: seed.createdAt,
            conclusion: '通过',
            opinion: '测试-勿用·材料齐全，现场初审通过',
          }
        : null,
    finalReview: approved
      ? {
          reviewer: '测试-勿用·业务经理',
          reviewerRole: 'BUSINESS_MANAGER',
          at: seed.createdAt,
          conclusion: '通过',
          opinion: '测试-勿用·住建终审通过',
        }
      : null,
    createdAt: seed.createdAt,
  };
}

function buildCohabitants(): Cohabitant[] {
  return [
    {
      id: 'CO-甲-1',
      tenantId: 'T-甲',
      name: '测试-勿用·甲同住人1',
      idCard: fakeIdCard(901, 1993),
      phone: fakePhone(901),
      relation: '配偶',
    },
    {
      id: 'CO-甲-2',
      tenantId: 'T-甲',
      name: '测试-勿用·甲同住人2',
      idCard: fakeIdCard(902, 2016),
      phone: fakePhone(902),
      relation: '子女',
    },
  ];
}

interface ContractSeed {
  id: string;
  roomId: string;
  tenantId: string;
  signDate: string;
  monthlyRent: string;
  paidPeriods: number[];
  earnestApplied: EarnestApplied;
  filingStatus: '待录入' | '已录入';
  filingNo: string | null;
}

interface ContractBundle {
  contract: Contract;
  bills: Bill[];
  collections: Collection[];
}

function buildContractBundle(seed: ContractSeed, room: Room): ContractBundle {
  const periods = buildPeriods(seed.signDate, seed.monthlyRent);
  const endDate = contractEndDate(seed.signDate);
  const bills: Bill[] = periods.map((period) => ({
    id: `${seed.id}-P${period.periodNo}`,
    contractId: seed.id,
    roomId: seed.roomId,
    tenantId: seed.tenantId,
    periodNo: period.periodNo,
    periodStart: period.start,
    periodEnd: period.end,
    dueDate: period.dueDate,
    monthlyRent: seed.monthlyRent,
    baseItems: [
      {
        id: `${seed.id}-P${period.periodNo}-RENT`,
        kind: 'RENT',
        label: `第 ${period.periodNo} 期房租（${period.start} 至 ${period.end}）`,
        amount: period.amount,
      },
    ],
    received: seed.paidPeriods.includes(period.periodNo) ? period.amount : '0.00',
    waivers: [],
    needInvoice: true,
    invoiceIssued: seed.paidPeriods.includes(period.periodNo),
    terminated: false,
    terminatedAt: null,
  }));

  const collections: Collection[] = [
    {
      id: `${seed.id}-COL-SIGN`,
      contractId: seed.id,
      billId: bills[0].id,
      amount: signingCashAmount(seed.monthlyRent),
      method: '银行转账',
      at: seed.signDate,
      operator: '测试-勿用·财务',
      idempotencyKey: `idem-sign-${seed.id}-${seed.signDate}`,
      lines: signingLines(seed.monthlyRent, seed.earnestApplied),
    },
  ];
  for (const periodNo of seed.paidPeriods) {
    if (periodNo === 1) continue;
    const bill = bills[periodNo - 1];
    collections.push({
      id: `${seed.id}-COL-P${periodNo}`,
      contractId: seed.id,
      billId: bill.id,
      amount: bill.baseItems[0].amount,
      method: '银行转账',
      at: bill.dueDate,
      operator: '测试-勿用·财务',
      idempotencyKey: `idem-collect-${bill.id}`,
      lines: [{ label: `第 ${periodNo} 期房租`, amount: bill.baseItems[0].amount }],
    });
  }

  const handover: Handover = {
    id: `${seed.id}-HANDOVER`,
    signedAt: seed.signDate,
    signer: '测试-勿用·租赁负责人',
    items: room.furnishing.map((item) => ({
      name: item.name,
      category: item.category,
      quantity: item.quantity,
      brandModel: item.brandModel,
      status: '完好',
      note: null,
    })),
    meterReading: '0.00',
    doorLockPassword: room.doorLock.password ?? `测试-勿用·门锁-${room.id}`,
  };

  const contract: Contract = {
    id: seed.id,
    roomId: seed.roomId,
    tenantId: seed.tenantId,
    signDate: seed.signDate,
    startDate: periods[0].start,
    endDate,
    monthlyRent: seed.monthlyRent,
    deposit: DEPOSIT_AMOUNT,
    depositPaid: DEPOSIT_AMOUNT,
    earnestMoney: EARNEST_MONEY,
    earnestApplied: seed.earnestApplied,
    paymentCycle: '季付',
    payAheadDays: 15,
    overdueDailyRate: '0.0200',
    filingStatus: seed.filingStatus,
    filingNo: seed.filingNo,
    status: 'ACTIVE',
    periods: periods.map((period) => ({
      periodNo: period.periodNo,
      start: period.start,
      end: period.end,
      dueDate: period.dueDate,
      amount: period.amount,
    })),
    handover,
    createdAt: seed.signDate,
  };

  return { contract, bills, collections };
}

function buildExchangeCheckout(): Checkout {
  return {
    id: '测试-勿用·退租单-02',
    contractId: 'C-D',
    roomId: '15-01-06',
    tenantId: 'T-辛',
    reason: '换房',
    houseIssueReason: '测试-勿用·房屋问题：卫生间地面渗水',
    applyDate: '2026-12-08',
    expectedDate: '2026-12-08',
    refundAccount: '测试-勿用·退款账户-辛',
    status: 'PENDING_APPROVAL',
    inspection: {
      inspector: '测试-勿用·租赁负责人',
      at: '2026-12-08',
      items: [
        { name: '餐桌', category: '家具', quantity: 1, status: '完好', damageAmount: '0.00', note: null },
        { name: '沙发', category: '家具', quantity: 1, status: '完好', damageAmount: '0.00', note: null },
        { name: '空调', category: '家电', quantity: 2, status: '完好', damageAmount: '0.00', note: null },
      ],
      notClean: false,
      cleaningFee: '0.00',
      electricityBalance: '0.00',
      conclusion: '测试-勿用·换房验房：家具家电完好，无扣款',
    },
    deductions: [],
    approvals: buildApprovalChain(),
    refund: null,
    exchange: {
      targetRoomId: '15-01-05',
      serviceFee: '0.00',
      carryOver: [
        { label: '押金（履约保证金）', amount: '1000.00' },
        { label: '未住房租（第 1 期剩余）', amount: '3600.00' },
        { label: '电费余额', amount: '0.00' },
      ],
      actualReceipts: [],
    },
    amountPendingConfirm: false,
    createdAt: '2026-12-08',
  };
}

export function createPrototypeDataset(): PrototypeDataset {
  const rooms = buildRooms();
  assignFillerStatuses(rooms);
  const roomById = new Map(rooms.map((room) => [room.id, room]));

  // 演示房间补齐宽带与门锁。
  for (const [id, special] of Object.entries(SPECIAL_ROOMS)) {
    const room = roomById.get(id);
    if (!room || special.status === 'UNCLEARED') continue;
    room.broadband = {
      registered: true,
      account: `测试-勿用·宽带-${id}`,
      registeredAt: '2026-01-05',
    };
    room.doorLock = {
      enabled: true,
      password: `测试-勿用·门锁-${id}`,
      issuedAt: '2026-01-05',
    };
  }

  const tenants: Tenant[] = NAMED_TENANTS.map((seed, index) => tenantFromSeed(seed, index));

  const seeds: ContractSeed[] = [
    {
      id: 'C-A',
      roomId: '15-01-01',
      tenantId: 'T-甲',
      signDate: '2026-03-10',
      monthlyRent: EXAMPLE_MONTHLY_RENT,
      paidPeriods: [1, 2, 3],
      earnestApplied: 'RENT',
      filingStatus: '已录入',
      filingNo: '测试-勿用·备案号-A',
    },
    {
      id: 'C-B',
      roomId: '15-01-02',
      tenantId: 'T-己',
      signDate: '2026-09-18',
      monthlyRent: EXAMPLE_MONTHLY_RENT,
      paidPeriods: [1],
      earnestApplied: 'RENT',
      filingStatus: '已录入',
      filingNo: '测试-勿用·备案号-B',
    },
    {
      id: 'C-C',
      roomId: '15-01-03',
      tenantId: 'T-庚',
      signDate: '2025-12-10',
      monthlyRent: EXAMPLE_MONTHLY_RENT,
      paidPeriods: [1, 2, 3, 4],
      earnestApplied: 'RENT',
      filingStatus: '已录入',
      filingNo: '测试-勿用·备案号-C',
    },
    {
      id: 'C-D',
      roomId: '15-01-06',
      tenantId: 'T-辛',
      signDate: '2026-09-09',
      monthlyRent: EXAMPLE_MONTHLY_RENT,
      paidPeriods: [1, 2],
      earnestApplied: 'RENT',
      filingStatus: '已录入',
      filingNo: '测试-勿用·备案号-D',
    },
  ];

  // 92 个填充合同：签约日 2026-01-10 起按序错开，四期全部已收，不产生逾期噪声。
  const fillerRooms = rooms.filter((room) => room.status === 'OCCUPIED' && !SPECIAL_ROOMS[room.id]);
  fillerRooms.forEach((room, index) => {
    const tenantId = `T-F${pad2(index + 1)}`;
    tenants.push(
      tenantFromSeed(
        {
          id: tenantId,
          label: `测试-勿用·租客F${pad2(index + 1)}`,
          name: `测试-勿用·F${pad2(index + 1)}`,
          gender: index % 2 === 0 ? '男' : '女',
          age: 25 + (index % 20),
          stage: 'APPROVED',
          householdId: `测试-勿用·户口本-F${pad2(index + 1)}`,
          createdAt: '2026-01-05',
        },
        100 + index,
      ),
    );
    seeds.push({
      id: `C-F${pad2(index + 1)}`,
      roomId: room.id,
      tenantId,
      signDate: addDays('2026-01-10', index % 15),
      monthlyRent: room.monthlyRent ?? EXAMPLE_MONTHLY_RENT,
      paidPeriods: [1, 2, 3, 4],
      earnestApplied: 'RENT',
      filingStatus: '已录入',
      filingNo: `测试-勿用·备案号-F${pad2(index + 1)}`,
    });
  });

  const contracts: Contract[] = [];
  const bills: Bill[] = [];
  const collections: Collection[] = [];
  for (const seed of seeds) {
    const room = roomById.get(seed.roomId);
    if (!room) throw new Error(`算例数据引用了不存在的房间：${seed.roomId}`);
    const bundle = buildContractBundle(seed, room);
    contracts.push(bundle.contract);
    bills.push(...bundle.bills);
    collections.push(...bundle.collections);
    room.contractId = bundle.contract.id;
    room.tenantId = seed.tenantId;
  }

  return {
    project: buildProject(),
    buildings: buildBuildings(),
    rooms,
    tenants,
    cohabitants: buildCohabitants(),
    contracts,
    bills,
    collections,
    checkouts: [buildExchangeCheckout()],
  };
}
