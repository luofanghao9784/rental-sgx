import { describe, expect, it } from 'vitest';
import { DoorLockGatewayError } from '../../src/property/ports/door-lock-gateway.port';
import { StubDoorLockGateway } from '../../src/property/ports/door-lock-gateway.stub';

// RQ-002 §4.4：M1 门锁网关由可注入模拟桩实现（TBD-RQ002-07 外部协议待确认，不写死真实协议）。
describe('StubDoorLockGateway（M1 门锁网关模拟桩）', () => {
  const command = { projectId: '测试-勿用-project', roomId: '测试-勿用-room', idempotencyKey: '测试-勿用-idem-key-0001' };

  it('默认成功：返回网关引用与非明文凭证摘要，不含明文密码字段', async () => {
    const gateway = new StubDoorLockGateway();
    const granted = await gateway.grantPassword(command);
    expect(granted.gatewayRefId.startsWith('stub-lock-')).toBe(true);
    expect(granted.credentialDigest.startsWith('stub-digest-')).toBe(true);
    expect(Object.keys(granted)).toEqual(['gatewayRefId', 'credentialDigest']);
    const revoked = await gateway.revokePassword(command);
    expect(revoked.gatewayRefId.startsWith('stub-lock-')).toBe(true);
  });

  it('预置 TIMEOUT：抛出 kind=TIMEOUT 的网关错误，且下一次调用恢复成功（故障不锁死）', async () => {
    const gateway = new StubDoorLockGateway();
    gateway.scriptOutcomes('TIMEOUT');
    await expect(gateway.grantPassword(command)).rejects.toBeInstanceOf(DoorLockGatewayError);
    const failure = await gateway.grantPassword(command).then(() => null, (error: unknown) => error);
    expect(failure).toBeNull();
    const recovered = await gateway.grantPassword(command);
    expect(recovered.gatewayRefId.startsWith('stub-lock-')).toBe(true);
  });

  it('预置 FAILED：收回动作抛 kind=FAILED 的网关错误', async () => {
    const gateway = new StubDoorLockGateway();
    gateway.scriptOutcomes('FAILED');
    const failure = await gateway.revokePassword(command).then(() => null, (error: unknown) => error);
    expect(failure).toBeInstanceOf(DoorLockGatewayError);
    expect((failure as DoorLockGatewayError).kind).toBe('FAILED');
  });

  it('多结果预置按调用顺序消费：TIMEOUT、FAILED、成功', async () => {
    const gateway = new StubDoorLockGateway();
    gateway.scriptOutcomes('TIMEOUT', 'FAILED');
    const first = await gateway.grantPassword(command).then(() => null, (error: unknown) => error);
    const second = await gateway.grantPassword(command).then(() => null, (error: unknown) => error);
    expect([(first as DoorLockGatewayError).kind, (second as DoorLockGatewayError).kind]).toEqual(['TIMEOUT', 'FAILED']);
    const third = await gateway.grantPassword(command);
    expect(third.gatewayRefId.startsWith('stub-lock-')).toBe(true);
  });
});
