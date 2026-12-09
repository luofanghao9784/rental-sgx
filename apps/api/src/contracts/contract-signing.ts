import type { ContractParameterSnapshot } from '@sgx/domain-rules/contract-rules';
import { addMonthsClampedUtc, formatUtcDate, parseIsoDateStrict } from '@sgx/domain-rules/leasing-rules';
import { maskPerson, type MaskedPerson } from '@sgx/domain-rules/masking';
import { toMoneyStr, toRateStr, type DecimalInput } from '@sgx/domain-rules/money';
import { DomainHttpException } from '../common/http-envelope';

/**
 * RQ-006 签约装配纯逻辑：合同编号、起止日、签约准入与参数快照/详情映射。
 * 编号与起止日规则 Spec 未定义，为 #197 实现约定（待 TBD-RQ006-xx 拍板），PR 风险注明。
 */
export const CONTRACT_NO_PREFIX = 'C';
export const MAX_CONTRACT_NO_SEQUENCE = 9999;

/** 合同编号：C-{project.code}-{signDate yyyyMMdd}-{4 位序号}；序号由项目级 advisory lock 串行分配。 */
export function formatContractNo(projectCode: string, signDateIso: string, sequence: number): string {
  const code = projectCode.trim();
  if (!code) throw new Error('projectCode 不能为空');
  if (!parseIsoDateStrict(signDateIso)) throw new Error(`signDate 不是合法日期: ${signDateIso}`);
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > MAX_CONTRACT_NO_SEQUENCE) {
    throw new Error(`合同编号序号必须为 1..${MAX_CONTRACT_NO_SEQUENCE} 的整数: ${sequence}`);
  }
  return `${CONTRACT_NO_PREFIX}-${code}-${signDateIso.replaceAll('-', '')}-${String(sequence).padStart(4, '0')}`;
}

export interface ContractPeriod { startDate: string; endDate: string; }

/** 起止日（实现约定）：startDate = signDate；endDate = signDate + leaseTermMonths 个月，不 -1 天。 */
export function computeContractPeriod(signDateIso: string, leaseTermMonths: number): ContractPeriod {
  const parsed = parseIsoDateStrict(signDateIso);
  if (!parsed) throw new Error(`signDate 不是合法日期: ${signDateIso}`);
  if (!Number.isInteger(leaseTermMonths) || leaseTermMonths < 1) {
    throw new Error(`leaseTermMonths 必须为 >= 1 的整数: ${leaseTermMonths}`);
  }
  return { startDate: signDateIso, endDate: formatUtcDate(addMonthsClampedUtc(parsed.date, leaseTermMonths)) };
}

/** RQ-006 §5.2：未配完 409 ROOM_NOT_READY；非 AVAILABLE 409 CONFLICT（错误码表无对应项，由 #197 约定）。 */
export function assertRoomSignable(room: { readiness: boolean; status: string }): void {
  if (!room.readiness) throw new DomainHttpException(409, 'ROOM_NOT_READY', '房间配置未完成，不可签约');
  if (room.status !== 'AVAILABLE') throw new DomainHttpException(409, 'CONFLICT', '房间当前状态不可签约');
}

/** RQ-006 §5.2：仅 APPROVED 租客可签约，其余 409 TENANT_NOT_APPROVED。 */
export function assertTenantApproved(stage: string): void {
  if (stage !== 'APPROVED') throw new DomainHttpException(409, 'TENANT_NOT_APPROVED', '租客资质尚未审核通过');
}

/** 合同上快照的签约条款：来自参数配置快照 + RQ-003 房间定价。 */
export interface SigningTerms {
  leaseTermMonths: number;
  paymentMethod: 'QUARTERLY';
  payAheadDays: number;
  depositAmount: string;
  overdueDailyRate: string;
  terminationOverdueDays: number;
  depositRefundDays: number;
  roundPartialMonthUp: boolean;
  parameterConfigVersion: number;
  monthlyRent: string;
  unitPrice: string | null;
}

export interface SigningTermsInput {
  snapshot: ContractParameterSnapshot;
  /** 合同快照的配置版本：取 1-based 版本流水号（= 配置 version + 1），与 Revision.version 对齐。 */
  parameterConfigVersion: number;
  monthlyRent: string | null;
  unitPrice: string | null;
}

export function toSigningTerms(input: SigningTermsInput): SigningTerms {
  if (!Number.isInteger(input.parameterConfigVersion) || input.parameterConfigVersion < 1) {
    throw new Error(`parameterConfigVersion 必须为 >= 1 的整数: ${input.parameterConfigVersion}`);
  }
  if (input.monthlyRent == null || !input.monthlyRent.trim()) {
    throw new DomainHttpException(409, 'ROOM_NOT_READY', '房间尚未定价，不可签约');
  }
  return {
    leaseTermMonths: input.snapshot.leaseTermMonths,
    paymentMethod: input.snapshot.paymentMethod,
    payAheadDays: input.snapshot.payAheadDays,
    depositAmount: input.snapshot.depositAmount,
    overdueDailyRate: input.snapshot.overdueDailyRate,
    terminationOverdueDays: input.snapshot.terminationOverdueDays,
    depositRefundDays: input.snapshot.depositRefundDays,
    roundPartialMonthUp: input.snapshot.roundPartialMonthUp,
    parameterConfigVersion: input.parameterConfigVersion,
    monthlyRent: input.monthlyRent,
    unitPrice: input.unitPrice,
  };
}

/** 合同详情读取列（GET /contracts/:contractId 用，含脱敏承租人）。 */
export interface ContractDetailRow {
  id: string; contractNo: string; projectId: string; roomId: string; tenantRefId: string; entrustPartyId: string;
  leaseMode: string; enterpriseName: string | null; lessorNameSnapshot: string;
  signDate: Date; startDate: Date; endDate: Date;
  monthlyRent: DecimalInput; unitPrice: DecimalInput | null;
  leaseTermMonths: number; paymentMethod: string; payAheadDays: number;
  depositAmount: DecimalInput; overdueDailyRate: DecimalInput;
  terminationOverdueDays: number; depositRefundDays: number; roundPartialMonthUp: boolean;
  parameterConfigVersion: number; status: string; housingFilingStatus: string; housingFilingNo: string | null;
  policeFilingStatus: string | null; scanFileId: string | null; version: number;
  createdAt: Date; updatedAt: Date;
}

export interface ContractDetailPayload {
  contractId: string; contractNo: string; projectId: string; roomId: string; tenantRefId: string; entrustPartyId: string;
  leaseMode: string; enterpriseName: string | null; lessorNameSnapshot: string;
  signDate: string; startDate: string; endDate: string;
  monthlyRent: string; unitPrice: string | null;
  leaseTermMonths: number; paymentMethod: string; payAheadDays: number;
  depositAmount: string; overdueDailyRate: string;
  terminationOverdueDays: number; depositRefundDays: number; roundPartialMonthUp: boolean;
  parameterConfigVersion: number; status: string; housingFilingStatus: string; housingFilingNo: string | null;
  policeFilingStatus: string | null; scanFileId: string | null; version: number;
  createdAt: string; updatedAt: string;
  tenant: { id: string } & MaskedPerson;
  room: { id: string; roomNumber: string };
  entrustParty: { id: string; oralName: string; agreementPartyName: string; verificationStatus: string } | null;
}

const toIsoDate = (value: Date): string => value.toISOString().slice(0, 10);

/** 合同详情映射：承租人姓名/证件号/手机号一律走统一脱敏工具，禁止返回明文。 */
export function toContractDetailPayload(
  row: ContractDetailRow,
  tenant: { id: string; name: string; idCard: string; phone: string },
  room: { id: string; roomNumber: string },
  entrustParty: ContractDetailPayload['entrustParty'],
): ContractDetailPayload {
  return {
    contractId: row.id, contractNo: row.contractNo, projectId: row.projectId, roomId: row.roomId,
    tenantRefId: row.tenantRefId, entrustPartyId: row.entrustPartyId,
    leaseMode: row.leaseMode, enterpriseName: row.enterpriseName, lessorNameSnapshot: row.lessorNameSnapshot,
    signDate: toIsoDate(row.signDate), startDate: toIsoDate(row.startDate), endDate: toIsoDate(row.endDate),
    monthlyRent: toMoneyStr(row.monthlyRent), unitPrice: row.unitPrice == null ? null : toMoneyStr(row.unitPrice),
    leaseTermMonths: row.leaseTermMonths, paymentMethod: row.paymentMethod, payAheadDays: row.payAheadDays,
    depositAmount: toMoneyStr(row.depositAmount), overdueDailyRate: toRateStr(row.overdueDailyRate),
    terminationOverdueDays: row.terminationOverdueDays, depositRefundDays: row.depositRefundDays,
    roundPartialMonthUp: row.roundPartialMonthUp, parameterConfigVersion: row.parameterConfigVersion,
    status: row.status, housingFilingStatus: row.housingFilingStatus, housingFilingNo: row.housingFilingNo,
    policeFilingStatus: row.policeFilingStatus, scanFileId: row.scanFileId, version: row.version,
    createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
    tenant: { id: tenant.id, ...maskPerson(tenant) }, room, entrustParty,
  };
}
