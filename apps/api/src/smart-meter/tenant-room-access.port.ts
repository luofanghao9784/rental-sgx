/**
 * RQ-009 §3/§6.2：外部主体 TENANT 只能读取/充值「本人绑定房间」的智能电表。
 * 当前 main 尚无合同/在租绑定表（依赖合同模块 RQ-0xx），因此以端口注入：
 * 默认实现一律拒绝（fail-closed），由合同模块接入真实解析，测试注入确定性桩。
 */
export const SMART_METER_TENANT_ROOM_ACCESS_PORT = Symbol('sgx:smart-meter:tenantRoomAccessPort');

export interface MeterTenantRoomAccessQuery {
  tenantProfileId: string;
  projectId: string;
  roomId: string;
}

export interface MeterTenantRoomAccessPort {
  canAccessTenantRoom(query: MeterTenantRoomAccessQuery): Promise<boolean>;
}

/** 默认 fail-closed：收件人/租客与房间绑定关系未接入前，TENANT 一律 403。 */
export const DENY_ALL_TENANT_ROOM_ACCESS: MeterTenantRoomAccessPort = Object.freeze({
  canAccessTenantRoom: async (): Promise<boolean> => false,
});
