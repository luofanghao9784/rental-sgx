import { randomUUID } from 'node:crypto';
import {
  DoorLockGatewayError,
  type DoorLockGatewayCommand,
  type DoorLockGatewayGrantResult,
  type DoorLockGatewayPort,
  type DoorLockGatewayRevokeResult,
} from './door-lock-gateway.port';

export type StubDoorLockOutcome = 'SUCCESS' | 'TIMEOUT' | 'FAILED';

/**
 * M1 门锁网关模拟桩（TBD-RQ002-07 外部协议未定前不写死真实协议）：
 * 默认返回成功；集成测试可用 scriptOutcomes 预置 TIMEOUT / FAILED，按调用顺序消费，故障不落永久状态、也不锁死后续重试。
 */
export class StubDoorLockGateway implements DoorLockGatewayPort {
  private readonly outcomes: StubDoorLockOutcome[] = [];

  scriptOutcomes(...outcomes: StubDoorLockOutcome[]): void {
    this.outcomes.push(...outcomes);
  }

  async grantPassword(_command: DoorLockGatewayCommand): Promise<DoorLockGatewayGrantResult> {
    const outcome = this.nextOutcome();
    if (outcome !== 'SUCCESS') throw new DoorLockGatewayError(outcome, `门锁网关${outcome === 'TIMEOUT' ? '超时' : '失败'}（模拟桩）`);
    return { gatewayRefId: `stub-lock-${randomUUID()}`, credentialDigest: `stub-digest-${randomUUID()}` };
  }

  async revokePassword(_command: DoorLockGatewayCommand): Promise<DoorLockGatewayRevokeResult> {
    const outcome = this.nextOutcome();
    if (outcome !== 'SUCCESS') throw new DoorLockGatewayError(outcome, `门锁网关${outcome === 'TIMEOUT' ? '超时' : '失败'}（模拟桩）`);
    return { gatewayRefId: `stub-lock-${randomUUID()}` };
  }

  private nextOutcome(): StubDoorLockOutcome {
    return this.outcomes.shift() ?? 'SUCCESS';
  }
}
