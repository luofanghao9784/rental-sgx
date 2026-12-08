/**
 * RQ-002 §6.3：智能门锁可替换网关端口。M1 仅提供模拟桩实现，外部硬件协议/超时阈值/重试策略见 TBD-RQ002-07。
 * 门锁密码属高敏凭证：端口仅返回网关引用与非可逆摘要，严禁返回或记录明文密码。
 */
export const DOOR_LOCK_GATEWAY_PORT = Symbol('sgx:property:doorLockGateway');

export type DoorLockGatewayFailureKind = 'TIMEOUT' | 'FAILED';

/** 网关超时（TIMEOUT）或非超时拒绝/错误（FAILED）：调用方分别映射 504 / 502，且不落成功态、不递增版本。 */
export class DoorLockGatewayError extends Error {
  constructor(
    readonly kind: DoorLockGatewayFailureKind,
    message: string,
  ) {
    super(message);
    this.name = 'DoorLockGatewayError';
  }
}

export interface DoorLockGatewayCommand {
  projectId: string;
  roomId: string;
  idempotencyKey: string;
}

export interface DoorLockGatewayGrantResult {
  gatewayRefId: string;
  credentialDigest: string;
}

export interface DoorLockGatewayRevokeResult {
  gatewayRefId: string;
}

export interface DoorLockGatewayPort {
  grantPassword(command: DoorLockGatewayCommand): Promise<DoorLockGatewayGrantResult>;
  revokePassword(command: DoorLockGatewayCommand): Promise<DoorLockGatewayRevokeResult>;
}
