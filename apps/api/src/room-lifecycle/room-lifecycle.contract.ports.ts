/**
 * RQ-004 AC-4：续租需校验原合同押金未退还。RQ-007 押金退还数据源尚未落地（#70/#72 未实现），
 * 先以只读端口抽象；默认实现按「未退还」放行续租，待退押金模块接入后替换为真实查询（见 PR「风险与回滚」）。
 */
export const DEPOSIT_REFUND_READ_PORT = Symbol('sgx:room-lifecycle:depositRefundRead');

export interface DepositRefundQuery {
  contractId: string;
  projectId: string;
}

export interface DepositRefundReadPort {
  isDepositRefunded(input: DepositRefundQuery): Promise<boolean>;
}

export class NoDepositRefundReadPort implements DepositRefundReadPort {
  async isDepositRefunded(): Promise<boolean> {
    return false;
  }
}

/**
 * RQ-004 §4.3-6：提前退租触发后需向 RQ-011（#77）推送退租事件。RQ-011 尚未落地，
 * 先以端口抽象；默认实现 no-op，待退租申请模块接入后替换为真实事件投递（见 PR「风险与回滚」）。
 */
export const CHECKOUT_TRIGGER_PORT = Symbol('sgx:room-lifecycle:checkoutTrigger');

export interface EarlyTerminationTriggerEvent {
  projectId: string;
  contractId: string;
  roomId: string;
  triggerRecordId: string;
}
export interface CheckoutTriggerPort {
  notifyEarlyTermination(input: EarlyTerminationTriggerEvent): Promise<void>;
}

export class NoopCheckoutTriggerPort implements CheckoutTriggerPort {
  async notifyEarlyTermination(): Promise<void> {
    return;
  }
}