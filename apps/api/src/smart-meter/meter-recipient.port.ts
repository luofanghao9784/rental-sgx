/**
 * RQ-009 §4.2 低余额/欠费提醒的收件人解析端口。
 * 当前合同与在租绑定模块尚未交付，生产默认实现 fail-closed 返回 null：
 * 不创建 NotificationDispatch、不向租客发送提醒；待合同模块接入后替换实现。
 */
export const SMART_METER_RECIPIENT_RESOLVER_PORT = Symbol('sgx:smart-meter:recipientResolver');

export interface MeterRecipientQuery {
  projectId: string;
  roomId: string;
  meterId: string;
}

export interface MeterRecipient {
  tenantProfileId: string;
  tenantName: string;
}

export interface MeterRecipientResolverPort {
  resolveRecipient(query: MeterRecipientQuery): Promise<MeterRecipient | null>;
}

/** fail-closed 默认实现：无收件人来源时不发送任何提醒。 */
export const NOOP_METER_RECIPIENT_RESOLVER: MeterRecipientResolverPort = {
  resolveRecipient: async () => null,
};
