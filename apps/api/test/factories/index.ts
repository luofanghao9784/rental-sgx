import { createHash } from 'node:crypto';
import type { DataScopeMode, InternalRoleCode, StaffAccountStatus } from '@prisma/client';
import {
  DEFAULT_ADVANCE_DAYS, DEFAULT_CYCLE_MONTHS, DEFAULT_DEPOSIT_AMOUNT, DEFAULT_EARNEST_AMOUNT, DEFAULT_OVERDUE_DAILY_RATE,
  addDaysIso, addMonthsClampedUtc, createFixedClock, formatUtcDate, mulMoney, parseIsoDateStrict, toMoneyStr, toRateStr,
  type ClockPort, type DecimalInput,
} from '../../../../packages/domain-rules/src';
import type { PrismaService } from '../../src/common/prisma.service';

export const TEST_DATA_PREFIX = '测试-勿用·';
export interface FactoryContext { prisma: PrismaService; clock: ClockPort; nextSeq(scope: string): number; }

export function createFactoryContext(prisma: PrismaService, clock: ClockPort = createFixedClock()): FactoryContext {
  const counters = new Map<string, number>();
  return { prisma, clock, nextSeq: (scope) => { const n = (counters.get(scope) ?? 0) + 1; counters.set(scope, n); return n; } };
}

const detUuid = (typeCode: number, seq: number) => `00000000-${String(typeCode).padStart(4, '0')}-4000-8000-${String(seq).padStart(12, '0')}`;
const detDigest = (label: string) => createHash('sha256').update(label).digest('hex');
const syntheticPhone = (seq: number) => `138${String(seq).padStart(8, '0')}`;
const syntheticIdCard = (seq: number) => `11010119900101${String(seq).padStart(4, '0')}`;
const addMonthsMinusOneDayIso = (startIso: string, months: number) => {
  const parsed = parseIsoDateStrict(startIso);
  if (!parsed) throw new Error(`Invalid ISO date: ${startIso}`);
  return addDaysIso(formatUtcDate(addMonthsClampedUtc(parsed.date, months)), -1);
};

export interface ProjectRecord { id: string; name: string; address: string; }
export interface BuildingRecord { id: string; projectId: string; name: string; }
export interface RoomRecord { id: string; projectId: string; buildingId: string; code: string; area: string; monthlyRent: string; }
export interface StaffRecord { id: string; username: string; name: string; phone: string; status: StaffAccountStatus; dataScopeMode: DataScopeMode; roles: InternalRoleCode[]; projectIds: string[]; }
export interface TenantRecord { id: string; projectId: string; name: string; phone: string; idCard: string; }
export interface CohabitantRecord { id: string; tenantId: string; name: string; phone: string; idCard: string; }
export interface ContractRecord { id: string; roomId: string; tenantId: string; startDate: string; endDate: string; cycleMonths: number; advanceDays: number; monthlyRent: string; depositAmount: string; earnestAmount: string; earnestTarget: 'RENT' | 'DEPOSIT'; overdueDailyRate: string; }
export interface BillRecord { id: string; contractId: string; periodNo: number; startDate: string; endDate: string; dueDate: string; amount: string; version: number; }
export interface CollectionRecord { id: string; billId: string; contractId: string; amount: string; idempotencyKey: string; collectedDate: string; }
export interface ApprovalNodeRecord { step: number; roleCode: InternalRoleCode; status: 'PENDING' | 'APPROVED'; }
export interface CheckoutRecord { id: string; contractId: string; inspectDate: string; refundDeadline: string; cleaningFee: string; approvalNodes: ApprovalNodeRecord[]; }
export interface FileAssetRecord { id: string; projectId: string; roomId: string | null; fileName: string; bizType: string; scanStatus: 'CLEAN' | 'PENDING'; }
export interface AuditLogRecord { id: string; projectId: string; actorType: 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT' | 'SYSTEM'; actorId: string; resourceId: string; summary: string; deltaAmount: string; }

export async function createProject(ctx: FactoryContext, overrides: Partial<ProjectRecord> = {}): Promise<ProjectRecord> {
  const seq = ctx.nextSeq('project');
  return { id: overrides.id ?? detUuid(1, seq), name: overrides.name ?? `${TEST_DATA_PREFIX}项目${seq}`, address: overrides.address ?? `${TEST_DATA_PREFIX}示例地址${seq}号` };
}

export async function createBuilding(ctx: FactoryContext, overrides: Partial<BuildingRecord> = {}): Promise<BuildingRecord> {
  const seq = ctx.nextSeq('building');
  const projectId = overrides.projectId ?? (await createProject(ctx)).id;
  return { id: overrides.id ?? detUuid(2, seq), projectId, name: overrides.name ?? `${TEST_DATA_PREFIX}${seq}号楼` };
}

export async function createRoom(
  ctx: FactoryContext,
  overrides: Partial<Omit<RoomRecord, 'area' | 'monthlyRent'>> & { area?: DecimalInput; monthlyRent?: DecimalInput } = {},
): Promise<RoomRecord> {
  const seq = ctx.nextSeq('room');
  const building = overrides.buildingId ? { id: overrides.buildingId, projectId: overrides.projectId ?? (await createProject(ctx)).id } : await createBuilding(ctx, { projectId: overrides.projectId });
  return {
    id: overrides.id ?? detUuid(3, seq), projectId: building.projectId, buildingId: building.id,
    code: overrides.code ?? `${TEST_DATA_PREFIX}10${seq}室`, area: toMoneyStr(overrides.area ?? '25.00'), monthlyRent: toMoneyStr(overrides.monthlyRent ?? '1200.00'),
  };
}

export async function createStaffUser(ctx: FactoryContext, overrides: Partial<StaffRecord> = {}): Promise<StaffRecord> {
  const seq = ctx.nextSeq('staff');
  const username = overrides.username ?? `test_staff_${seq}`;
  const name = overrides.name ?? `${TEST_DATA_PREFIX}员工${seq}`;
  const phone = overrides.phone ?? syntheticPhone(seq);
  const status: StaffAccountStatus = overrides.status ?? 'ACTIVE';
  const roles: InternalRoleCode[] = overrides.roles ?? ['LEASING'];
  const projectIds = overrides.projectIds ?? [];
  const dataScopeMode: DataScopeMode = overrides.dataScopeMode ?? (projectIds.length > 0 ? 'ASSIGNED_PROJECTS' : 'ALL_PROJECTS');
  const account = await ctx.prisma.staffAccount.create({
    data: {
      id: overrides.id ?? detUuid(4, seq), username, passwordHash: detDigest(`pw:${username}`),
      nameCipher: detDigest(`enc:name:${name}`), nameBlindIndex: detDigest(`idx:name:${name}`),
      phoneCipher: detDigest(`enc:phone:${phone}`), phoneBlindIndex: detDigest(`idx:phone:${phone}`),
      status, dataScopeMode,
      roleBindings: { create: roles.map((roleCode) => ({ roleCode, createdBy: 'test-factory' })) },
      projectScopes: { create: projectIds.map((projectId) => ({ projectId, createdBy: 'test-factory' })) },
    },
  });
  return { id: account.id, username, name, phone, status, dataScopeMode, roles, projectIds };
}

export async function createTenant(ctx: FactoryContext, overrides: Partial<TenantRecord> = {}): Promise<TenantRecord> {
  const seq = ctx.nextSeq('tenant');
  const projectId = overrides.projectId ?? (await createProject(ctx)).id;
  return { id: overrides.id ?? detUuid(5, seq), projectId, name: overrides.name ?? `${TEST_DATA_PREFIX}租客${seq}`, phone: overrides.phone ?? syntheticPhone(1000 + seq), idCard: overrides.idCard ?? syntheticIdCard(seq) };
}

export async function createCohabitant(ctx: FactoryContext, overrides: Partial<CohabitantRecord> = {}): Promise<CohabitantRecord> {
  const seq = ctx.nextSeq('cohabitant');
  const tenantId = overrides.tenantId ?? (await createTenant(ctx)).id;
  return { id: overrides.id ?? detUuid(6, seq), tenantId, name: overrides.name ?? `${TEST_DATA_PREFIX}同住人${seq}`, phone: overrides.phone ?? syntheticPhone(2000 + seq), idCard: overrides.idCard ?? syntheticIdCard(2000 + seq) };
}

export async function createContract(
  ctx: FactoryContext,
  overrides: Partial<Omit<ContractRecord, 'monthlyRent' | 'depositAmount' | 'earnestAmount' | 'overdueDailyRate'>> & {
    monthlyRent?: DecimalInput; depositAmount?: DecimalInput; earnestAmount?: DecimalInput; overdueDailyRate?: DecimalInput;
  } = {},
): Promise<ContractRecord> {
  const seq = ctx.nextSeq('contract');
  const room = overrides.roomId ? null : await createRoom(ctx);
  const roomId = overrides.roomId ?? room!.id;
  const tenantId = overrides.tenantId ?? (await createTenant(ctx, { projectId: room?.projectId })).id;
  const startDate = overrides.startDate ?? ctx.clock.todayIso();
  return {
    id: overrides.id ?? detUuid(7, seq), roomId, tenantId, startDate, endDate: overrides.endDate ?? addMonthsMinusOneDayIso(startDate, 12),
    cycleMonths: overrides.cycleMonths ?? DEFAULT_CYCLE_MONTHS, advanceDays: overrides.advanceDays ?? DEFAULT_ADVANCE_DAYS,
    monthlyRent: toMoneyStr(overrides.monthlyRent ?? room?.monthlyRent ?? '1200.00'), depositAmount: toMoneyStr(overrides.depositAmount ?? DEFAULT_DEPOSIT_AMOUNT),
    earnestAmount: toMoneyStr(overrides.earnestAmount ?? DEFAULT_EARNEST_AMOUNT), earnestTarget: overrides.earnestTarget ?? 'RENT',
    overdueDailyRate: toRateStr(overrides.overdueDailyRate ?? DEFAULT_OVERDUE_DAILY_RATE),
  };
}

export async function createBill(ctx: FactoryContext, overrides: Partial<Omit<BillRecord, 'amount'>> & { amount?: DecimalInput } = {}): Promise<BillRecord> {
  const seq = ctx.nextSeq('bill');
  const contractId = overrides.contractId ?? (await createContract(ctx)).id;
  const startDate = overrides.startDate ?? ctx.clock.todayIso();
  return {
    id: overrides.id ?? detUuid(8, seq), contractId, periodNo: overrides.periodNo ?? 1, startDate,
    endDate: overrides.endDate ?? addMonthsMinusOneDayIso(startDate, DEFAULT_CYCLE_MONTHS), dueDate: overrides.dueDate ?? startDate,
    amount: toMoneyStr(overrides.amount ?? '3600.00'), version: overrides.version ?? 0,
  };
}

export async function createCollection(ctx: FactoryContext, overrides: Partial<Omit<CollectionRecord, 'amount'>> & { amount?: DecimalInput } = {}): Promise<CollectionRecord> {
  const seq = ctx.nextSeq('collection');
  const bill = overrides.billId ? null : await createBill(ctx, { contractId: overrides.contractId });
  return {
    id: overrides.id ?? detUuid(9, seq), billId: overrides.billId ?? bill!.id, contractId: overrides.contractId ?? bill!.contractId,
    amount: toMoneyStr(overrides.amount ?? bill?.amount ?? '3600.00'), idempotencyKey: overrides.idempotencyKey ?? `test-idem-${String(seq).padStart(12, '0')}`,
    collectedDate: overrides.collectedDate ?? ctx.clock.todayIso(),
  };
}

export async function createCheckoutWithApprovals(
  ctx: FactoryContext,
  overrides: Partial<Omit<CheckoutRecord, 'cleaningFee'>> & { cleaningFee?: DecimalInput; area?: DecimalInput } = {},
): Promise<CheckoutRecord> {
  const seq = ctx.nextSeq('checkout');
  const contractId = overrides.contractId ?? (await createContract(ctx)).id;
  const roles: InternalRoleCode[] = ['LEASING', 'BUSINESS_MANAGER', 'REGIONAL_MANAGER', 'FINANCE'];
  return {
    id: overrides.id ?? detUuid(10, seq), contractId, inspectDate: overrides.inspectDate ?? ctx.clock.todayIso(),
    refundDeadline: overrides.refundDeadline ?? '2026-12-15', cleaningFee: toMoneyStr(overrides.cleaningFee ?? mulMoney(overrides.area ?? '25.00', '5.00')),
    approvalNodes: overrides.approvalNodes ?? roles.map((roleCode, idx) => ({ step: idx + 1, roleCode, status: 'PENDING' })),
  };
}

export async function createFileAsset(ctx: FactoryContext, overrides: Partial<FileAssetRecord> = {}): Promise<FileAssetRecord> {
  const seq = ctx.nextSeq('fileAsset');
  const projectId = overrides.projectId ?? (await createProject(ctx)).id;
  return { id: overrides.id ?? detUuid(11, seq), projectId, roomId: overrides.roomId ?? null, fileName: overrides.fileName ?? `${TEST_DATA_PREFIX}附件${seq}.pdf`, bizType: overrides.bizType ?? 'CONTRACT_ATTACHMENT', scanStatus: overrides.scanStatus ?? 'CLEAN' };
}

export async function createAuditLog(ctx: FactoryContext, overrides: Partial<Omit<AuditLogRecord, 'deltaAmount'>> & { deltaAmount?: DecimalInput } = {}): Promise<AuditLogRecord> {
  const seq = ctx.nextSeq('auditLog');
  const projectId = overrides.projectId ?? (await createProject(ctx)).id;
  return {
    id: overrides.id ?? detUuid(12, seq), projectId, actorType: overrides.actorType ?? 'INTERNAL_STAFF',
    actorId: overrides.actorId ?? detUuid(4, seq), resourceId: overrides.resourceId ?? projectId,
    summary: overrides.summary ?? `${TEST_DATA_PREFIX}审计记录${seq}`, deltaAmount: toMoneyStr(overrides.deltaAmount ?? '0.00'),
  };
}
