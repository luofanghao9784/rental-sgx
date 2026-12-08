import { expect, it } from 'vitest';
import type { ProjectDataScope } from '../../src/auth/auth.constants';
import type { MatrixDecision, MatrixRoleCode, PermissionMatrixEntry } from '../../src/auth/permission-matrix';

export type { MatrixDecision, MatrixRoleCode, PermissionMatrixEntry };
export type { ProjectDataScope };

const VALID_DECISIONS: readonly MatrixDecision[] = ['ALLOW', 'DENY', 'PENDING'];
const OPERATION_CODE_PATTERN = /^[a-z][a-z0-9_]*:[a-z0-9_]+(?::[a-z0-9_]+)*$/;
const DOMAIN_ISSUE_PATTERN = /^#\d+/;
const AUTH_FORBIDDEN = 'AUTH_FORBIDDEN';

// 操作探针：以真实 HTTP 调用覆盖一个受保护操作的读写路径，并提供写状态快照用于断言「拒绝时零写入」。
export interface OperationProbe {
  operationCode: string;
  invoke: (args: { actorToken: string; projectId: string; targetState?: 'EXISTING' | 'MISSING'; idempotencyKey?: string }) => Promise<{ statusCode: number; body: unknown }>;
  expectedAllowStatuses: readonly number[];
  expectedDenyCode?: 'AUTH_FORBIDDEN' | 'APPROVAL_NOT_CURRENT_NODE';
  snapshotWriteState: () => Promise<Record<string, number | string>>;
}

export interface RunPermissionMatrixSuiteOptions<R extends MatrixRoleCode> {
  roles: readonly R[];
  matrix: readonly PermissionMatrixEntry<R>[];
  probes: readonly OperationProbe[];
  issueActor: (role: R, scope: ProjectDataScope) => Promise<{ token: string }>;
  projectAId: string;
  projectBId: string;
}

// 单一数据源完整性：矩阵、已登记受保护操作与探针三者必须一一对应，否则确定性失败（AC-10）。
export function assertPermissionMatrixIntegrity<R extends MatrixRoleCode>(
  matrix: readonly PermissionMatrixEntry<R>[],
  roles: readonly R[],
  registeredOperationCodes: readonly string[],
  probes: readonly OperationProbe[],
): void {
  expect(matrix.length > 0, '权限矩阵不能为空').toBe(true);
  expect(roles.length > 0, '角色清单不能为空').toBe(true);
  const matrixCodes = matrix.map((entry) => entry.operationCode);
  expect(new Set(matrixCodes).size, '权限矩阵存在重复操作码').toBe(matrixCodes.length);
  const registered = new Set(registeredOperationCodes);
  expect(registered.size, '已登记操作码存在重复').toBe(registeredOperationCodes.length);
  for (const code of registeredOperationCodes) {
    expect(matrixCodes.includes(code), `受保护操作 ${code} 未登记到权限矩阵`).toBe(true);
  }
  for (const code of matrixCodes) {
    expect(registered.has(code), `矩阵操作 ${code} 未登记为受保护操作`).toBe(true);
  }
  const probeCodes = probes.map((probe) => probe.operationCode);
  expect(new Set(probeCodes).size, '探测操作码存在重复').toBe(probeCodes.length);
  for (const code of matrixCodes) {
    expect(probeCodes.includes(code), `操作 ${code} 缺少 probe`).toBe(true);
  }
  for (const code of probeCodes) {
    expect(matrixCodes.includes(code), `probe ${code} 不在权限矩阵中`).toBe(true);
  }
  for (const entry of matrix) {
    expect(entry.operationCode).toMatch(OPERATION_CODE_PATTERN);
    expect(entry.domainIssue).toMatch(DOMAIN_ISSUE_PATTERN);
    for (const role of roles) {
      const decision: MatrixDecision | undefined = entry.decisions[role];
      const valid = decision !== undefined && VALID_DECISIONS.includes(decision);
      expect(valid, `${entry.operationCode} 的 ${role} 决策为空或非法`).toBe(true);
    }
  }
}

type ResponseBody = { success?: boolean; data?: unknown; error?: { code?: string; message?: string } };

function asBody(response: { body: unknown }): ResponseBody {
  return response.body as ResponseBody;
}

function createProbeResolver<R extends MatrixRoleCode>(probes: readonly OperationProbe[]) {
  const probeByCode = new Map(probes.map((probe) => [probe.operationCode, probe]));
  return (entry: PermissionMatrixEntry<R>): OperationProbe => {
    const probe = probeByCode.get(entry.operationCode);
    expect(Boolean(probe), `操作 ${entry.operationCode} 缺少 probe`).toBe(true);
    if (!probe) throw new Error(`操作 ${entry.operationCode} 缺少 probe`);
    return probe;
  };
}

// 注册「角色×操作矩阵参数化」与「跨项目 403 且不泄露」两个固定用例：ALLOW/DENY 严格断言，
// PENDING 单元格不生成任何业务通过/拒绝断言（也不使用 skip/todo），仅由完整性校验覆盖。
export function runPermissionMatrixSuite<R extends MatrixRoleCode>(options: RunPermissionMatrixSuiteOptions<R>): void {
  const { roles, matrix, probes, issueActor, projectAId, projectBId } = options;
  const resolveProbe = createProbeResolver<R>(probes);
  const tokens = new Map<R, string>();

  const tokenFor = async (role: R): Promise<string> => {
    const cached = tokens.get(role);
    if (cached !== undefined) return cached;
    const actor = await issueActor(role, { mode: 'ASSIGNED_PROJECTS', projectIds: [projectAId] });
    tokens.set(role, actor.token);
    return actor.token;
  };

  it('角色×操作矩阵参数化', async () => {
    tokens.clear();
    for (const entry of matrix) {
      const probe = resolveProbe(entry);
      for (const role of roles) {
        const decision: MatrixDecision = entry.decisions[role];
        if (decision === 'PENDING') continue;
        const actorToken = await tokenFor(role);
        const beforeSnapshot = await probe.snapshotWriteState();
        const response = await probe.invoke({ actorToken, projectId: projectAId, targetState: 'EXISTING' });
        const afterSnapshot = await probe.snapshotWriteState();
        const body = asBody(response);
        if (decision === 'ALLOW') {
          expect(probe.expectedAllowStatuses.includes(response.statusCode), `${role} 执行 ${entry.operationCode} 预期成功，实际 ${response.statusCode}`).toBe(true);
          expect(body.success).toBe(true);
          expect((body.data as { operationCode?: string } | undefined)?.operationCode).toBe(entry.operationCode);
        } else {
          expect(response.statusCode, `${role} 执行 ${entry.operationCode} 应返回 403`).toBe(403);
          expect(body.success).toBe(false);
          expect(body.error?.code).toBe(probe.expectedDenyCode ?? AUTH_FORBIDDEN);
          expect(body.data).toBeUndefined();
          expect(afterSnapshot, `${role} 被拒绝执行 ${entry.operationCode} 时不得产生写入`).toEqual(beforeSnapshot);
        }
      }
    }
  });

  it('跨项目 403 且不泄露', async () => {
    tokens.clear();
    for (const entry of matrix) {
      if (!entry.requiresProjectScope) continue;
      const probe = resolveProbe(entry);
      for (const role of roles) {
        const decision: MatrixDecision = entry.decisions[role];
        if (decision === 'PENDING') continue;
        const actorToken = await tokenFor(role);
        const beforeSnapshot = await probe.snapshotWriteState();
        const existing = await probe.invoke({ actorToken, projectId: projectBId, targetState: 'EXISTING' });
        const missing = await probe.invoke({ actorToken, projectId: projectBId, targetState: 'MISSING' });
        const afterSnapshot = await probe.snapshotWriteState();
        for (const response of [existing, missing]) {
          const body = asBody(response);
          expect(response.statusCode, `${role} 跨项目执行 ${entry.operationCode} 应返回 403`).toBe(403);
          expect(body.success).toBe(false);
          expect(body.error?.code).toBe(AUTH_FORBIDDEN);
          expect(body.data).toBeUndefined();
        }
        expect(asBody(existing).error, `${role} 跨项目探测 ${entry.operationCode} 的 EXISTING/MISSING 响应必须同构`).toEqual(asBody(missing).error);
        expect(afterSnapshot, `${role} 跨项目执行 ${entry.operationCode} 时不得产生写入`).toEqual(beforeSnapshot);
      }
    }
  });
}
