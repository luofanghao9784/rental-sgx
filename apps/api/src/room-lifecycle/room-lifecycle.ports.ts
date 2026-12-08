/**
 * RQ-004 §5.2 / §6.1：CHECKING_OUT 只能由「退租单已审批并结算」的 COMPLETE_CHECKOUT 回可租。
 * #193 不反向依赖 RQ-011（#77–#80 尚未实现），这里以只读端口表达依赖方向：结算模块就绪后覆盖实现，
 * 默认实现 fail-closed（一律视为未结算），避免未结算房间被错误释放。
 */
export const CHECKOUT_SETTLEMENT_READ_PORT = Symbol('sgx:room-lifecycle:checkoutSettlementRead');

export interface CheckoutSettlementQuery {
  projectId: string;
  roomId: string;
  checkoutId: string;
}

export interface CheckoutSettlementReadPort {
  isApprovedAndSettled(input: CheckoutSettlementQuery): Promise<boolean>;
}

export class UnavailableCheckoutSettlementReadPort implements CheckoutSettlementReadPort {
  async isApprovedAndSettled(): Promise<boolean> {
    return false;
  }
}
