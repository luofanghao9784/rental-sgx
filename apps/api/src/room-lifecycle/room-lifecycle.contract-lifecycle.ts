import type { Prisma } from '@prisma/client';
import { maskName } from '@sgx/domain-rules/masking';
import { compareMoney, toMoneyStr } from '@sgx/domain-rules/money';
import { transitionRoomStatus, type RoomStatus } from '@sgx/domain-rules/room-lifecycle';
import type { InternalActorContext } from '../auth/auth.constants';
import { FAIL_CLOSED_MULTI_ROLE_STRATEGY } from '../auth/permission-matrix';
import { DomainHttpException } from '../common/http-envelope';
import { throwRoomLifecycleException } from './room-lifecycle.errors';
import { evaluateTbdRoomLifecyclePermission, type RoomLifecycleOperationCode } from './room-lifecycle.permissions';

/**
 * RQ-006 §5.1 Contract 主表读取列：RQ-004 §6.1 的续租/换房/提前退租只消费合同快照，
 * 不新增合同写入口（合同主数据写入由 #67 负责；续租仅按 RQ-006 §4 生成新合同并关联 parentContractId）。
 */
export const CONTRACT_LIFECYCLE_SELECT = {
  id: true,
  contractNo: true,
  projectId: true,
  roomId: true,
  tenantRefId: true,
  entrustPartyId: true,
  leaseMode: true,
  enterpriseName: true,
  lessorNameSnapshot: true,
  signDate: true,
  startDate: true,
  endDate: true,
  monthlyRent: true,
  unitPrice: true,
  leaseTermMonths: true,
  paymentMethod: true,
  payAheadDays: true,
  depositAmount: true,
  overdueDailyRate: true,
  terminationOverdueDays: true,
  depositRefundDays: true,
  roundPartialMonthUp: true,
  parameterConfigVersion: true,
  status: true,
  version: true,
  housingFilingStatus: true,
  policeFilingStatus: true,
} as const satisfies Prisma.ContractSelect;

export type ContractSnapshot = Prisma.ContractGetPayload<{ select: typeof CONTRACT_LIFECYCLE_SELECT }>;

/** RQ-004 §6.2：未认证统一 401；跨项目与不存在统一 403（禁止用 404 暴露合同存在性）。 */
export function requireInternalActor(actor: InternalActorContext | undefined): InternalActorContext {
  if (!actor) throw new DomainHttpException(401, 'AUTH_UNAUTHORIZED', '未认证');
  return actor;
}

export function assertProjectVisible(actor: InternalActorContext, projectId: string): void {
  if (actor.projectScope.mode === 'ALL_PROJECTS' || actor.projectScope.projectIds.includes(projectId)) return;
  throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '无权访问该项目合同');
}

/** TBD-AUTH-01 扩展层判定：未知操作码、空角色与 PENDING 一律 fail-closed 403。 */
export function assertOperationAllowed(operationCode: RoomLifecycleOperationCode, actor: InternalActorContext): void {
  if (evaluateTbdRoomLifecyclePermission(operationCode, actor.roles, FAIL_CLOSED_MULTI_ROLE_STRATEGY) !== 'ALLOW') {
    throw new DomainHttpException(403, 'AUTH_FORBIDDEN', '当前角色无权执行该房态操作');
  }
}

/** P-03 审计操作人快照：姓名走统一脱敏工具，不落明文。 */
export function auditActorFields(actor: InternalActorContext) {
  return { actorType: 'INTERNAL_STAFF' as const, actorId: actor.staffId, actorName: maskName(actor.staffId), actorRoles: actor.roles };
}

/**
 * RQ-006 §4 只规定续租「生成新合同并关联 renewedFromContractId」，未定义合同编号生成规则（#67 合同主数据负责）。
 * 在 #67 落地前使用可确定、同血缘唯一的派生编号；待正式编号服务就绪后替换本函数。
 */
export function nextRenewalContractNo(parentContractNo: string, existingChildCount: number): string {
  if (existingChildCount < 0) throw new Error('existingChildCount 必须为非负整数');
  return `${parentContractNo}-R${existingChildCount + 1}`;
}

/** RQ-004 §4.2 LIFE-03：续租生成 1 年新租期（startDate = 原 endDate + 1，endDate = start + 12 个月 - 1 天）。 */
export const RENEWAL_TERM_MONTHS = 12;

export interface RenewedContractPayload {
  contractId: string;
  contractNo: string;
  startDate: string;
  endDate: string;
  monthlyRent: string;
  unitPrice: string | null;
  depositAmount: string;
  status: 'ACTIVE';
}

export interface ContractRenewalPayload {
  previousContract: { contractId: string; contractNo: string; status: 'RENEWED'; version: number };
  renewedContract: RenewedContractPayload;
  skipQualificationReview: boolean;
  transferredDepositAmount: string;
  newDepositCharge: string;
  renewReminderDate: string;
  roomStatus: RoomStatus;
  roomVersion: number;
}

export function toIsoDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export function toDbDate(isoDate: string): Date {
  return new Date(isoDate + 'T00:00:00.000Z');
}

/** RQ-004 §4.3-4：仅 ACTIVE 合同可续租；已转 RENEWED/TERMINATED/RESCINDED 一律 409。 */
export function assertContractRenewable(contract: ContractSnapshot): void {
  if (contract.status === 'ACTIVE') return;
  throw new DomainHttpException(409, 'CONTRACT_TERMINATED', '合同当前状态 ' + contract.status + ' 不允许发起续租');
}

/** RQ-003 TBD-PRICE-04：续租默认沿用原合同月租与单价，禁止改价（改价待确认）。 */
export function assertUnitPriceUnchanged(contract: ContractSnapshot, newUnitPrice: string | undefined): void {
  if (newUnitPrice === undefined) return;
  if (contract.unitPrice === null || compareMoney(newUnitPrice, toMoneyStr(contract.unitPrice)) !== 0) {
    throw new DomainHttpException(400, 'RENEWAL_RENT_CHANGE_NOT_ALLOWED', '续租默认沿用原合同单价，禁止改价');
  }
}

export function resolveRenewalRoomTransition(room: { status: string; readiness: boolean; roomPricing: { unitPrice: unknown } | null }) {
  try {
    return transitionRoomStatus({
      fromStatus: room.status as RoomStatus,
      event: 'RENEW',
      furnitureConfigured: room.readiness,
      priced: room.roomPricing?.unitPrice != null,
    });
  } catch (error) {
    return throwRoomLifecycleException(error);
  }
}

export interface RoomExchangeChainPayload {
  chainId: string;
  chainStatus: string;
  projectId: string;
  sourceContractId: string;
  sourceRoomId: string;
  targetRoomId: string;
  targetContractId: string | null;
  checkoutTriggerId: string | null;
  reasonCategory: string;
  houseIssueReason: string;
  evidenceFileId: string | null;
  serviceFee: string;
  version: number;
  createdAt: string;
}

export interface RoomExchangePayload {
  chain: RoomExchangeChainPayload;
  sourceRoomStatus: RoomStatus;
  sourceRoomVersion: number;
  targetRoomVersion: number;
}

export interface EarlyTerminationTriggerPayload {
  triggerRecordId: string;
  contractId: string;
  roomId: string;
  applyDate: string;
  expectedDate: string;
  noticeDays: number;
  earlyTermination: boolean;
  settlementBranch: string;
  houseIssueReason: string | null;
  amountPendingConfirm: boolean;
  pendingConfirmLabel: string | null;
  version: number;
  createdAt: string;
}
export interface EarlyTerminationPayload {
  trigger: EarlyTerminationTriggerPayload;
  warningMessage: string | null;
  roomStatus: RoomStatus;
  roomVersion: number;
}