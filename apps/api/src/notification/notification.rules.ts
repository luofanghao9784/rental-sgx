import { createHash } from 'node:crypto';
import type { ActorType, NotificationChannel, NotificationType } from '@prisma/client';
import { diffDaysIso } from '@sgx/domain-rules/clock';
import { maskName } from '@sgx/domain-rules/masking';
import { compareMoney, toMoneyStr } from '@sgx/domain-rules/money';
import { DomainHttpException } from '../common/http-envelope';

export const NOTIFICATION_CHANNEL_PORT = Symbol('NOTIFICATION_CHANNEL_PORT');
export const SMART_METER_GATEWAY_PORT = Symbol('SMART_METER_GATEWAY_PORT');
export const NOTIFICATION_SCANNER_PORT = Symbol('NOTIFICATION_SCANNER_PORT');

export interface NotificationChannelPort {
  readonly channel: NotificationChannel;
  send(input: { dispatchId: string; recipientId: string; templateKey: string; summary: Record<string, string> }): Promise<{ accepted: boolean; providerMsgId?: string; errorCode?: string }>;
}

export type MeterGatewayReadingSource = 'GATEWAY_SYNC' | 'SIMULATED_STUB';
export type MeterGatewayPowerState = 'ON' | 'OFF';

/**
 * RQ-009 §6.1 电表网关端口：P-04 通知调度与智能电表服务共用。
 * - 模拟桩实现见 apps/api/src/smart-meter/simulated-smart-meter.gateway.ts；
 * - REAL_GATEWAY 适配器尚未上线，未实现时抛 501 METER_GATEWAY_NOT_IMPLEMENTED。
 */
export interface SmartMeterGatewayPort {
  readMeter(meterId: string): Promise<{
    meterId: string;
    readingKwh: string;
    balanceYuan: string;
    powerState: MeterGatewayPowerState;
    readAtUtc: string;
    source: MeterGatewayReadingSource;
  }>;
  cutOffPower(input: { meterId: string; reason: 'BALANCE_DEPLETED' | 'MANUAL'; idempotencyKey: string }): Promise<{ powerState: 'OFF' }>;
  restorePower(input: { meterId: string; reason: 'RECHARGED' | 'MANUAL'; idempotencyKey: string }): Promise<{ powerState: 'ON' }>;
}

export interface NotificationScanSnapshot {
  rentBills: Array<{ id: string; projectId: string; roomId: string; dueDate: string; unpaidAmount: string; status: 'UNPAID' | 'PAID' | 'WAIVED' | 'VOID'; contractTerminated: boolean; tenantId: string; tenantName: string; leasingStaffId: string; leasingStaffName: string }>;
  meters: Array<{ meterId: string; projectId: string; roomId: string; balanceYuan: string; tenantId: string; tenantName: string; checkoutClosed: boolean }>;
  contracts: Array<{ id: string; projectId: string; roomId: string; signedDate: string; endDate: string; status: 'ACTIVE' | 'TERMINATED' | 'RENEWED'; renewed: boolean; checkoutInitiated: boolean; filingStatus: 'PENDING' | 'REGISTERED'; leasingStaffId: string; leasingStaffName: string }>;
  checkouts: Array<{ id: string; projectId: string; roomId: string; contractEndDate: string; applyDate: string; inspectedDate?: string; isRoomSwap: boolean; refundStatus: 'PENDING' | 'REFUNDED' | 'TRANSFERRED'; status: 'OPEN' | 'COMPLETED' | 'WITHDRAWN'; leasingStaffId: string; leasingStaffName: string; financeStaffId: string; financeStaffName: string }>;
  deposits: Array<{ id: string; projectId: string; roomId: string; deductedDate: string; currentAmount: string; agreedAmount: string; contractTerminated: boolean; tenantId: string; tenantName: string }>;
}

export interface NotificationScannerPort {
  loadSnapshot(projectId: string, todayIso: string): Promise<NotificationScanSnapshot>;
}

export interface NotificationCandidate {
  projectId: string;
  roomId: string;
  type: NotificationType;
  targetType: string;
  targetId: string;
  recipientActorType: ActorType;
  recipientId: string;
  recipientNameMasked: string;
  summary: Record<string, string>;
}

const PII_PATTERN = /(?:\b1[3-9]\d{9}\b|\b\d{17}[\dXx]\b|Bearer\s+\S+|sk_[a-zA-Z0-9]{10,})/i;

export function assertNoSensitivePayload(summary: Record<string, string>): void {
  for (const val of Object.values(summary)) {
    if (PII_PATTERN.test(val)) {
      throw new DomainHttpException(400, 'NOTIFICATION_SENSITIVE_PAYLOAD_REJECTED', '通知摘要禁止包含明文手机号、证件号或密钥');
    }
  }
}

export function computeDedupKey(type: NotificationType, targetType: string, targetId: string, windowKey: string, channel: NotificationChannel): string {
  const hash = createHash('sha256');
  return hash['update'](`${type}|${targetType}|${targetId}|${windowKey}|${channel}`).digest('hex');
}

export function evaluateSnapshot(snapshot: NotificationScanSnapshot, todayIso: string, filingGraceDays = 1) {
  const candidates: NotificationCandidate[] = [];
  const activeTargetKeys = new Set<string>();
  const add = (c: NotificationCandidate) => {
    assertNoSensitivePayload(c.summary);
    candidates.push(c);
    activeTargetKeys.add(`${c.type}|${c.targetType}|${c.targetId}`);
  };

  for (const b of snapshot.rentBills) {
    if (b.contractTerminated || b.status !== 'UNPAID' || compareMoney(b.unpaidAmount, '0.00') <= 0) continue;
    const daysToDue = diffDaysIso(todayIso, b.dueDate);
    if (daysToDue === 3) {
      add({ projectId: b.projectId, roomId: b.roomId, type: 'RENT_PRE_DUE', targetType: 'RENT_BILL', targetId: b.id, recipientActorType: 'EXTERNAL_SUBJECT', recipientId: b.tenantId, recipientNameMasked: maskName(b.tenantName), summary: { dueDate: b.dueDate, unpaidAmount: toMoneyStr(b.unpaidAmount) } });
    }
    const overdueDays = diffDaysIso(b.dueDate, todayIso);
    if (overdueDays >= 1) {
      add({ projectId: b.projectId, roomId: b.roomId, type: 'RENT_OVERDUE_DAILY', targetType: 'RENT_BILL', targetId: b.id, recipientActorType: 'INTERNAL_STAFF', recipientId: b.leasingStaffId, recipientNameMasked: maskName(b.leasingStaffName), summary: { dueDate: b.dueDate, overdueDays: String(overdueDays), canTerminate: String(overdueDays >= 10), action: 'PHONE_CALL' } });
    }
  }

  for (const m of snapshot.meters) {
    if (m.checkoutClosed) continue;
    if (compareMoney(m.balanceYuan, '0.00') <= 0) {
      add({ projectId: m.projectId, roomId: m.roomId, type: 'METER_DEPLETED_POWER_OFF', targetType: 'SMART_METER', targetId: m.meterId, recipientActorType: 'EXTERNAL_SUBJECT', recipientId: m.tenantId, recipientNameMasked: maskName(m.tenantName), summary: { balanceYuan: toMoneyStr(m.balanceYuan), action: 'CUT_OFF' } });
    } else if (compareMoney(m.balanceYuan, '20.00') < 0) {
      add({ projectId: m.projectId, roomId: m.roomId, type: 'METER_LOW_BALANCE', targetType: 'SMART_METER', targetId: m.meterId, recipientActorType: 'EXTERNAL_SUBJECT', recipientId: m.tenantId, recipientNameMasked: maskName(m.tenantName), summary: { balanceYuan: toMoneyStr(m.balanceYuan) } });
    }
  }

  for (const c of snapshot.contracts) {
    if (c.status !== 'ACTIVE') continue;
    const remDays = diffDaysIso(todayIso, c.endDate);
    if (!c.renewed && !c.checkoutInitiated && remDays >= 0 && remDays <= 30) {
      add({ projectId: c.projectId, roomId: c.roomId, type: 'CONTRACT_EXPIRING_RENEWAL', targetType: 'CONTRACT', targetId: c.id, recipientActorType: 'INTERNAL_STAFF', recipientId: c.leasingStaffId, recipientNameMasked: maskName(c.leasingStaffName), summary: { endDate: c.endDate, remainingDays: String(remDays) } });
    }
    if (c.filingStatus === 'PENDING' && diffDaysIso(c.signedDate, todayIso) >= filingGraceDays) {
      add({ projectId: c.projectId, roomId: c.roomId, type: 'HOUSING_FILING_UNREGISTERED', targetType: 'CONTRACT', targetId: c.id, recipientActorType: 'INTERNAL_STAFF', recipientId: c.leasingStaffId, recipientNameMasked: maskName(c.leasingStaffName), summary: { signedDate: c.signedDate } });
    }
  }

  for (const ch of snapshot.checkouts) {
    const noticeDays = diffDaysIso(ch.applyDate, ch.contractEndDate);
    if (ch.status === 'OPEN' && noticeDays > 0 && noticeDays < 30) {
      add({ projectId: ch.projectId, roomId: ch.roomId, type: 'CHECKOUT_ADVANCE_NOTICE', targetType: 'CHECKOUT', targetId: ch.id, recipientActorType: 'INTERNAL_STAFF', recipientId: ch.leasingStaffId, recipientNameMasked: maskName(ch.leasingStaffName), summary: { applyDate: ch.applyDate, noticeDays: String(noticeDays) } });
    }
    if (!ch.isRoomSwap && ch.inspectedDate && ch.refundStatus === 'PENDING' && diffDaysIso(ch.inspectedDate, todayIso) >= 0) {
      add({ projectId: ch.projectId, roomId: ch.roomId, type: 'DEPOSIT_REFUND_DUE', targetType: 'CHECKOUT', targetId: ch.id, recipientActorType: 'INTERNAL_STAFF', recipientId: ch.financeStaffId, recipientNameMasked: maskName(ch.financeStaffName), summary: { inspectedDate: ch.inspectedDate } });
    }
  }

  for (const dep of snapshot.deposits) {
    if (!dep.contractTerminated && compareMoney(dep.currentAmount, dep.agreedAmount) < 0 && diffDaysIso(dep.deductedDate, todayIso) >= 0) {
      add({ projectId: dep.projectId, roomId: dep.roomId, type: 'DEPOSIT_REPLENISH_DUE', targetType: 'DEPOSIT', targetId: dep.id, recipientActorType: 'EXTERNAL_SUBJECT', recipientId: dep.tenantId, recipientNameMasked: maskName(dep.tenantName), summary: { currentAmount: toMoneyStr(dep.currentAmount), agreedAmount: toMoneyStr(dep.agreedAmount) } });
    }
  }

  return { candidates, activeTargetKeys };
}
