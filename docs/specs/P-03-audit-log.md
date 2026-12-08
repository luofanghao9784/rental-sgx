# P-03 统一审计日志与审计红线规格说明

> - 需求编号：`P-03`（前置能力：统一审计日志 + X-3-5 审计工程红线）
> - 关联 Issue：`#52`（主交付，P0）、`#85`（X-3-5 工程红线：审计条款与守卫，P1）
> - 所属里程碑：`M1 交付（2026-12-15）`
> - 协同底座：`#51`/`#84`（`docs/specs/P-01-internal-auth-rbac.md`）、`#53`/`#86`（`docs/specs/X-3-6-test-infrastructure.md`）、`#50`（`docs/specs/P-02-file-storage.md`）、`#22`（外部主体认证）
> - 依据：`AGENTS.md`、《时光序新系统-交接文档》§4 / §8 / §10，以及既有代码契约 `apps/api/src/common/http-envelope.ts`、`apps/api/src/common/prisma.service.ts`、`packages/domain-rules/src/money.ts`、`packages/domain-rules/src/masking.ts`、`packages/domain-rules/src/masked-placeholder.ts`、`packages/domain-rules/src/clock.ts`。

## 1. 背景与目标

### 1.1 背景
M1 核心业务均强依赖「谁、何时、对什么、改前改后、金额差多少」的不可篡改留痕：`#9` 房源/宽带/门锁变动、`#10` 定价调整、`#12` 租客资格两级审核、`#13` 合同备案流水、`#15` 账单收款与违约金减免记人、`#18` 退租四级审批链与退款、`#19`/`#50` 证件原件与附件访问、`#51` 员工停用/离职与权限变更。当前仓库无统一审计底座，若各业务自建流水表将导致追溯口径分裂、金额差丢精度、明文 PII 泄露且无法防篡改与防绕过。

### 1.2 目标
1. 建立只追加（append-only）`AuditLog` 模型与不可篡改保护（数据库层禁止 `UPDATE`/`DELETE` + 角色权限收敛 + 哈希链校验能力，覆盖 `#52`）。
2. 提供与业务写操作同事务落库的 `AuditLogWriter` SDK，接收调用方 `Prisma.TransactionClient`（不修改冻结文件 `prisma.service.ts`），确保业务写与审计同成同败；敏感读操作在返回数据前同步落库，失败阻断返回（`#52`）。
3. 提供受 `P-01` RBAC 与项目数据范围约束的审计查询契约（按人、时间、资源、动作、金额差筛选），杜绝跨项目存在性泄露与委托方越权访问（`#52`/`#84`）。
4. 落地 `#85`（X-3-5）必须留痕动作清单与业务写绕过审计拦截守卫，不重复建设审计底座。

## 2. 范围与非目标

### 2.1 范围内（做）
- **`#52` 统一审计日志底座**：
  - 只追加 `AuditLog`（`audit_logs`）与校验记录 `AuditIntegrityCheck`（`audit_integrity_checks`）数据模型、数据库防修改/删除触发器与角色权限收敛。
  - 写入 SDK `AuditLogWriter`（同事务写 `record(tx, event)`、敏感只读 `recordReadAccess(event)`）、基于 `@sgx/domain-rules/masking` 的快照脱敏清洗器、基于 `@sgx/domain-rules/money` 的 `Decimal(14,2)` 金额差校验器。
  - 受 RBAC 与项目数据范围保护的审计查询接口、条件导出留痕契约与完整性校验任务入口。
- **`#85` 审计红线条款与守卫（引用 `#52`，不重复建设）**：
  - 固化必须留痕的 5 大类业务动作注册清单（`REQUIRED_AUDITED_ACTIONS`）。
  - 声明式 `@RequireAudit(actionCode)` 元数据、运行时/测试拦截守卫与全覆盖校验测试，发现业务写绕过审计时确定性失败。

### 2.2 范围外（不做）
- 不实现任何业务状态机、审批流本身；不把审计日志当应用运行日志（debug/access log）或业务记账流水表使用。
- **严禁引入不存在的维度**：业务归属严格遵循 RQ-002「项目—楼栋—房间」三级（`projectId`/`roomId?`），严禁引入门店（`storeId`）、城市（`cityId`）、多租户或公司（`tenantId`/`companyId`）字段及隔离逻辑。
- 不自写脱敏/掩码逻辑，不记录明文手机号、证件号、密码、Token、签名 URL 或密文私钥；禁止从脱敏文本反推原文。
- 不重复建设 `#50` 文件存储、`#51` 内部认证与 RBAC、`#53` 测试基建；不修改冻结路径文件（`apps/api/src/common/prisma.service.ts`、`apps/api/src/common/http-envelope.ts`、`packages/domain-rules/src/money.ts`、`packages/domain-rules/src/masked-placeholder.ts`、`apps/web/src/lib/auth-session.ts`、`scripts/ci/**`、`.github/**`、`eslint.config.mjs`、`**/vitest*.config.*`）。

## 3. 角色与权限矩阵

### 3.1 与 `P-01` / `X-3-6` 对齐的主体与权限契约
100% 复用 `docs/specs/P-01-internal-auth-rbac.md` §3.1/§3.4 与 `docs/specs/X-3-6-test-infrastructure.md` §3.2 定义，不另起枚举：
- `ActorType = 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT' | 'SYSTEM'`
- `InternalRoleCode = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER'`
- `ExternalSubjectRoleCode = 'CLIENT_READONLY' | 'TENANT'`；`MatrixRoleCode = InternalRoleCode | 'CLIENT_READONLY'`
- `ProjectDataScope = { mode: 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS'; projectIds: string[] }`
- `MatrixDecision = 'ALLOW' | 'DENY' | 'PENDING'`（标「待确认」项在拍板前不得写成业务硬断言，且禁止以 `skip`/`todo` 进测试）。

### 3.2 审计查询与导出权限矩阵（纳入 `P-01` 单一数据源）
> 依据 `#85` 与 `P-01` §3.3/§6.3：纯内部 `InternalAuthGuard` 仅放行 `INTERNAL_STAFF`（所有外部主体令牌均返 `401 AUTH_UNAUTHORIZED`）；为满足 `#85`「委托方查询审计返回 `403 AUTH_FORBIDDEN`」与 `X-3-6` §3.3 共享矩阵验收要求，审计 HTTP 路由采用与 `P-01` §3.3 / `#22` 对齐的共享认证入口（`SharedStaffAndEntrustAuthGuard`：验签并放行 `INTERNAL_STAFF` 与 `#22` `CLIENT_READONLY`，拒绝 `TENANT` 及失效/伪造令牌返 `401`），随后进入 `RbacPermissionGuard` 由下表 `DENY` 对 `CLIENT_READONLY` 确定性抛出 `403 AUTH_FORBIDDEN`。哪些内部角色可查本项目 vs 全局审计、是否开放导出及谁可执行校验任务均未拍板，全部标「待确认」（见 §8 `TBD-AUDIT-03`）。

| 操作域 | 操作码（`operationCode`） | `LEASING` | `FINANCE` | `BUSINESS_MANAGER` | `REGIONAL_MANAGER` | `CLIENT_READONLY` | 项目范围要求与依据 |
|---|---|---|---|---|---|---|---|
| 审计日志（`#52`） | `audit:read` | 待确认 | 待确认 | 待确认 | 待确认 | 拒绝 | `requiresProjectScope: true`；本项目内查询（`#52`/`#85`） |
| 审计日志（`#52`） | `audit:read_global` | 待确认 | 待确认 | 待确认 | 待确认 | 拒绝 | `requiresProjectScope: false`；跨项目及全局事件查询（`#52`） |
| 审计日志（`#52`） | `audit:export` | 待确认 | 待确认 | 待确认 | 待确认 | 拒绝 | `requiresProjectScope: true`；是否允许导出待确认，开放时必写审计（`#52`） |
| 审计日志（`#52`） | `audit:verify` | 待确认 | 待确认 | 待确认 | 待确认 | 拒绝 | `requiresProjectScope: false`；完整性校验任务触发与结果查看（`#52`） |

### 3.3 项目数据范围与防存在性泄露（`#51`/`#84`）
- **列表查询隔离（`GET /api/v1/audit-logs`）**：
  - `mode === 'ASSIGNED_PROJECTS'`：若显式传入 `projectId` 且不在 `actor.projectScope.projectIds` 内（无论该项目是否存在），立即返回 `403 AUTH_FORBIDDEN`；若省略 `projectId`，强制服务端叠加 `projectId IN (actor.projectScope.projectIds)`，且严格排除 `projectId IS NULL` 的全局审计记录。若显式传入 `roomId`，服务端须沿 `ROOM -> BUILDING -> PROJECT` 反查归属，跨项目或不存在均返回 `403 AUTH_FORBIDDEN`。
  - `mode === 'ALL_PROJECTS'`：须同时持有 `audit:read_global`（待确认）方可读取跨项目及 `projectId IS NULL` 的全局记录。
- **单条查询隔离（`GET /api/v1/audit-logs/:auditId`）**：对 `ASSIGNED_PROJECTS` 主体，若目标 `auditId` 不在已授权 `projectIds` 范围内（含目标归属未授权项目、为 `projectId IS NULL` 全局记录、或该 `auditId` 不存在），统一返回 `403 AUTH_FORBIDDEN`，**严禁返回 `404` 泄露存在性**；仅对持有 `ALL_PROJECTS` 且具 `audit:read_global` 权限、或已在授权项目上下文内校验通过的查询，不存在时方可返回 `404 AUDIT_NOT_FOUND`。
- **字段权限**：审计表落库即脱敏，查询与导出响应绝不返回明文姓名、手机号或证件号，亦不提供明文反查参数。

## 4. 业务规则（金额、账期、时区、舍入、边界日期）

### 4.1 金额差精度、舍入与正负号规则
- 全程调用 `@sgx/domain-rules/money`（`toDecimal`、`toMoneyStr`、`subMoney`、`compareMoney`，`Decimal(14,2)`，`ROUND_HALF_UP`，**严禁浮点运算**）；账期切分与逾期算术不由本模块计算，仅忠实留存业务写操作产生的金额变化。
- **非金额动作**（如房态变更、门锁授权、文件上传、证件原件查看、员工停用）：`money` 为 `null`，数据库 `amountBefore`、`amountAfter`、`deltaAmount` 三列均为 `NULL`。
- **涉金额动作**（如定价变更、账单出账、收款、违约金减免、押金退款）：调用方提供 `amountBefore` 与 `amountAfter`（`DecimalInput`），SDK 经 `toMoneyStr` 收敛（如 `1.005 -> '1.01'`）并强制计算 `deltaAmount = subMoney(amountAfter, amountBefore)`，**严格保留正负号**：
  - 增额/收款/出账为正（如 `0.00 -> 1200.00` 得 `deltaAmount = '1200.00'`）；
  - 减免/退款/降价为负（如违约金减免 `120.00 -> 0.00` 得 `deltaAmount = '-120.00'`）；
  - 涉金额动作但前后金额相等时 `deltaAmount = '0.00'`（与非金额动作的 `NULL` 明确区分）。
  - 若调用方显式传入 `deltaAmount`，SDK 校验 `compareMoney(deltaAmount, subMoney(amountAfter, amountBefore)) === 0`，不符立即抛 `400 AUDIT_AMOUNT_MISMATCH` 并回滚事务。
- 列表与报表展示单笔差额 vs 按资源累计差额列入 §8「待确认」，存储层固定按单笔事件落库。

### 4.2 时区、统一时钟与查询时间边界
- `occurredAt` 强制由注入的 `ClockPort.now()`（对齐 `X-3-6` §6.1，测试默认 `2026-12-08`、`Asia/Shanghai`）生成，禁止调用方自传时间或裸调 `new Date()`/`Date.now()`。
- PostgreSQL `timestamptz` 按 **UTC** 存储；API 同时输出 `occurredAt`（ISO-8601 UTC）与 `occurredAtShanghai`（经 `formatShanghaiTimestamp` 输出 `YYYY-MM-DDTHH:mm:ss+08:00`）。
- 时间范围筛选边界：
  - 传带显式时区偏移时间戳（`from`/`to`）采用左闭右开 `[from, to)`；
  - 传业务日历日（`YYYY-MM-DD`）按 `Asia/Shanghai` 换算为 `[from 00:00:00+08:00, (to + 1d) 00:00:00+08:00)`；跨日边界（`2026-12-07T15:59:59Z` 属 `2026-12-07`，`2026-12-07T16:00:00Z` 属 `2026-12-08`）与 `X-3-6` `DATE-07` 完全一致。

### 4.3 同事务落库与敏感读前置阻断
- **业务写同事务（`#52`/`#85`）**：业务数据变更与 `AuditLogWriter.record(tx, event)` 必须在同一 `prisma.$transaction` 内执行；业务失败回滚 → 零审计；审计校验或写库失败 → 业务写入完整回滚，杜绝「改了但没留痕」。
- **敏感只读同步前置落库（`#52`/`#50`/`#19`）**：纯读类敏感操作（内部员工 `document:view_original`、`file:download`、`audit:export` 若开放）必须在返回签名 URL 或数据流之前 `await AuditLogWriter.recordReadAccess(event)`；委托方消费逐次授权单查看原件（`P-02` §3.4）则在消费授权单同一事务内调用 `AuditLogWriter.record(tx, event)` 提交后才返回链接；任一路径落库失败均返回 `500 AUDIT_WRITE_FAILED` 阻断响应，严禁静默放行或改为异步事后补写。

### 4.4 统一脱敏清洗与假数据规则
- 操作人姓名快照与 `beforeSnapshot`/`afterSnapshot` 内全部 PII 键（姓名、手机号、证件号）统一调用 `@sgx/domain-rules/masking`（`maskName`/`maskPhone`/`maskIdCard`/`maskPerson`）脱敏后落库；对已通过 `@sgx/domain-rules/masked-placeholder` `isMaskedPlaceholder` 的值直接保留不二次改写（兼容 `P-01` 已脱敏的 `displayName`），`actorType === 'SYSTEM'` 使用固定非 PII 标识（如 `'SYSTEM_JOB'`）。严禁自写星号掩码、严禁写入明文或从脱敏值反推原文；`beforeSnapshot`/`afterSnapshot` 允许为 `null`（如新建时改前为空、只读查看时改后为空）。
- 写入前由内置清洗器 `sanitizeAuditSnapshot` 强制剥离凭据类键（`password`、`passwordHash`、`accessToken`、`refreshToken`、`signedUrl`、`secret`、`*Cipher`、`*BlindIndex`）；并对 `reason` 及未登记自由文本字段扫描疑似明文手机号或 18 位证件号，一旦检出即以 `400 AUDIT_SENSITIVE_DATA_REJECTED` 拒绝写入（Fail-Closed）。
- 全部测试与种子数据强制带「测试-勿用」前缀，严禁出现真实个人数据、密码/Token 或云环境 ID。

## 5. 数据模型与状态机

### 5.1 只追加数据模型（Prisma + PostgreSQL）
严格无门店/城市/租户列；`audit_logs` 为只追加不可变表，不设 `updatedAt` 与 `version` 乐观锁列：

| 模型 / 表名 | 核心字段与类型 | 约束、索引与语义说明 |
|---|---|---|
| `AuditLog` (`audit_logs`) | `id` (UUID PK), `seqNo` (`BigInt @unique @default(autoincrement())`), `actorType` (`ActorType`), `actorId` (`String`), `actorNameMasked` (`String`), `actorRolesSnapshot` (`String[]`), `occurredAt` (`DateTime @db.Timestamptz(6)`), `actionCode` (`String`), `resourceType` (`String`), `resourceId` (`String`), `projectId` (`String? @db.Uuid`), `roomId` (`String? @db.Uuid`), `beforeSnapshot` (`Json?`), `afterSnapshot` (`Json?`), `amountBefore` (`Decimal? @db.Decimal(14,2)`), `amountAfter` (`Decimal? @db.Decimal(14,2)`), `deltaAmount` (`Decimal? @db.Decimal(14,2)`), `requestId` (`String`), `traceId` (`String?`), `idempotencyKey` (`String?`), `outcome` (`AuditOutcome`), `reason` (`String?`), `payloadHash` (`String`), `chainScopeKey` (`String`), `chainSeq` (`BigInt?`), `prevHash` (`String?`), `entryHash` (`String?`) | `beforeSnapshot`/`afterSnapshot` 对应 `#52` `beforeData`/`afterData` 与 `#85` `before`/`after`；项目级资源 `projectId` 必非空（仅全局员工/系统事件可空）；`seqNo` 仅作全局单调排序与游标（PG 序列非事务性、允许空洞）；`chainSeq`/`prevHash`/`entryHash` 为可空预留列（仅 `TBD-AUDIT-01` 选同步建链时同事务填充，`@@unique([chainScopeKey, chainSeq])`）；索引：`[projectId, occurredAt(Desc)]`、`[resourceType, resourceId, occurredAt(Desc)]`、`[actorType, actorId, occurredAt(Desc)]`、`[actionCode, occurredAt(Desc)]`、`[projectId, deltaAmount]`、`[chainScopeKey, seqNo]` |
| `AuditIntegrityCheck` (`audit_integrity_checks`) | `id` (UUID PK), `checkedAt` (`DateTime @db.Timestamptz(6)`), `chainScopeKey` (`String`), `fromSeqNo` (`BigInt`), `toSeqNo` (`BigInt`), `checkedCount` (`Int`), `status` (`'PASSED' \| 'MISMATCH' \| 'GAP_DETECTED'`), `firstBrokenSeqNo` (`BigInt?`), `batchSealHash` (`String?`), `details` (`Json?`) | 只追加校验与异步封存锚点表，供巡检追溯异常缺口、篡改定位与外部 WORM 锚定；绝不反写 `audit_logs`、不含任何 PII |

### 5.2 只追加状态机与不可篡改保护
- **只追加生命周期**：`AuditLog` 仅存在唯一合法状态跃迁 `(业务事务提交 / 敏感读前置提交) -> APPENDED`（永久不可变终态），不存在任何 `UPDATE`、`SOFT_DELETE` 或 `DELETE` 状态转换；若业务事务回滚，行不落库。
- **数据库层防篡改（必选基线）**：
  1. **防修改/删除触发器**：迁移 SQL 创建触发器函数 `prevent_audit_log_mutation()`，绑定 `BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW`，无条件执行 `RAISE EXCEPTION 'AUDIT_IMMUTABLE_VIOLATION' USING ERRCODE = '55000'`。
  2. **数据库角色权限收敛**：应用数据库角色仅授予 `INSERT, SELECT`（及 `seqNo` 序列 `USAGE`），显式 `REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM <app_role>`；仅迁移角色持有 DDL 与测试库隔离清理权限（兼容 `X-3-6` §5.2 测试库 `resetData()` 经迁移连接清理，且生产严禁对 `audit_logs` 执行 `TRUNCATE`）。
- **行级摘要与可选链式/封存校验（兼容 `TBD-AUDIT-01` 全部候选方案）**：
  - **基线必选**：每条日志写入时无条件基于规范化核心字段计算非空 `payloadHash`（SHA-256），供校验任务重算发现行内篡改（`MISMATCH`）。**严禁**以 PG 非事务性自增 `seqNo` 空洞判定 `GAP_DETECTED`（业务回滚与 CAS `409` 会天然产生 `seqNo` 空洞）。
  - **候选方案兼容**：① 若 `TBD-AUDIT-01` 仅选「触发器 + 权限 + `payloadHash`」，`chainSeq`/`prevHash`/`entryHash` 保持 `NULL`，零额外锁开销；② 若选「同步按项目哈希链」，则在同事务 `tx` 内先取 `pg_advisory_xact_lock(hashtext('audit_chain'), hashtext(chainScopeKey))`，为每条链分配可随事务回滚的严格连续 `chainSeq`（从 1 递增）并写入 `prevHash`（首条 `'GENESIS'`）与 `entryHash = SHA-256(prevHash + '|' + payloadHash)`，由 `chainSeq` 断号或 `prevHash` 断链精准判定 `GAP_DETECTED`；③ 若选「异步批量封存 / 外部 WORM」，封存任务仅向独立只追加表 `audit_integrity_checks` 写入 `batchSealHash`（与外部锚点凭证）而**永不 `UPDATE` `audit_logs`**，通过历史封存区间重算比对检测删行或篡改。最终组合方案、校验频率与告警渠道均列入 §8「待确认」。

## 6. 接口契约

### 6.1 同事务写入 SDK（`apps/api/src/audit/audit-log.writer.ts`）
直接接收调用方 `Prisma.TransactionClient`，**不修改冻结文件 `apps/api/src/common/prisma.service.ts`**：
```ts
import type { Prisma } from '@prisma/client';
import type { DecimalInput } from '@sgx/domain-rules';

export type AuditTxClient = Prisma.TransactionClient;
export type AuditActorType = 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT' | 'SYSTEM';
export type AuditOutcome = 'SUCCESS' | 'FAILURE';
export type AuditResourceType =
  | 'PROJECT' | 'BUILDING' | 'ROOM' | 'PRICING_RULE' | 'STAFF_ACCOUNT'
  | 'TENANT' | 'COHABITANT' | 'CONTRACT' | 'BILL' | 'COLLECTION'
  | 'CHECKOUT' | 'REPAIR' | 'FILE_ASSET' | 'AUDIT_LOG';

export interface AuditActorSnapshot {
  actorType: AuditActorType;
  actorId: string;           // 必填；员工/外部主体 UUID 或系统任务标识
  actorName: string;         // SDK 经 maskName 脱敏；SYSTEM 写固定非 PII 标识
  actorRoles: readonly string[]; // 操作时角色快照，如 ['LEASING'] / ['CLIENT_READONLY']
}

export interface AuditMoneyChange {
  amountBefore: DecimalInput;
  amountAfter: DecimalInput;
  deltaAmount?: DecimalInput; // 选填；若传则校验 === subMoney(amountAfter, amountBefore)
}

export interface AuditEventInput {
  actor: AuditActorSnapshot;
  actionCode: string;        // 小写 snake_case：<domain>:<verb> 或 <domain>:<subresource>:<verb>
  resourceType: AuditResourceType;
  resourceId: string;
  projectId: string | null;  // 项目级资源必填；仅全局员工/系统事件可 null
  roomId?: string | null;
  beforeSnapshot?: Record<string, unknown> | null;
  afterSnapshot?: Record<string, unknown> | null;
  money?: AuditMoneyChange | null;
  requestId: string;
  traceId?: string | null;
  idempotencyKey?: string | null;
  outcome: AuditOutcome;
  reason?: string | null;
}

export interface AuditLogReceipt {
  id: string;
  seqNo: string;             // BigInt 十进制字符串，避免 JS 精度丢失
  occurredAt: string;        // UTC ISO-8601
  occurredAtShanghai: string;// Asia/Shanghai +08:00
  deltaAmount: string | null;
}

export interface AuditLogWriter {
  /** 业务写操作必须调用：复用业务同一 Prisma 事务，失败整体回滚 */
  record(tx: AuditTxClient, event: AuditEventInput): Promise<AuditLogReceipt>;
  /** 敏感只读操作（证件原件查看/文件下载/审计导出）返回数据前同步落库，失败阻断 */
  recordReadAccess(event: AuditEventInput): Promise<AuditLogReceipt>;
}
```
- **必填校验**：缺 `actor.actorType`/`actorId`、`actionCode`（须匹配 `/^[a-z][a-z0-9_]*(:[a-z][a-z0-9_]*){1,2}$/`）、`resourceType`/`resourceId`、`requestId`，或项目级 `resourceType` 缺少 `projectId` 时，抛 `DomainHttpException(400, 'AUDIT_PAYLOAD_INVALID', ...)` 并回滚事务。
- **结果语义**：业务写事务回滚不产生任何审计行（满足 `#85`「事务回滚 → 无审计」）；`outcome = 'FAILURE'` 仅用于独立的非回滚安全/校验事件显式落库。

### 6.2 `actionCode` 命名规范、必须留痕动作清单与绕过拦截守卫（`#52` + `#85`）
`actionCode` 统一小写 `snake_case`（`<domain>:<verb>` 或 `<domain>:<subresource>:<verb>`），与 `P-01`/`P-02` 严格对齐。以下注册表（`REQUIRED_AUDITED_ACTIONS`）为 `#85` 必须留痕单一数据源：

| 业务域与关联 Issue | 必须留痕 `actionCode` 清单 | 触发方式与 `money` 约定 |
|---|---|---|
| 房源、房态与设施（`#9`/`#11`） | `project:create`、`building:create`、`room:create`、`room:status_change`、`room:furniture_update`、`room:broadband_update`、`room:lock_grant`、`room:lock_revoke`、`project:handover_area_update` | 同事务 `record(tx)`；`money: null` |
| 定价与租客资格（`#10`/`#12`） | `pricing:unit_price_update`、`pricing:room_rent_update`（必填 `money`）；`tenant:register`、`tenant:update`、`cohabitant:add`、`cohabitant:remove`、`tenant:initial_review`、`tenant:final_review`（`money: null`） | 同事务 `record(tx)`；改价必带 `deltaAmount`，租客快照全脱敏 |
| 合同与备案（`#13`） | `contract:create`、`contract:filing_status_change`、`contract:amend`、`contract:renew` | 同事务 `record(tx)`；涉及租金/押金变更填 `money` |
| 账单、减免与退租审批（`#15`/`#18`） | `bill:generate`、`bill:collect`、`bill:waive`（减免为负 `deltaAmount`）；`checkout:inspect`、`checkout:approve`、`checkout:reject`、`checkout:refund`（退款为负 `deltaAmount`）、`checkout:transfer` | 同事务 `record(tx)`；账务动作必带 `money`；审批留痕每步审批人与意见 |
| 文件/证件、员工权限与审计导出（`#50`/`#19`/`#51`/`#52`） | `file:upload`、`file:scan_result_update`、`file:quarantine`、`file:delete`、`file:delete_expired`、`file:legal_hold`、`file:original_grant`、`staff:create`、`staff:status_change`、`staff:roles_update`、`staff:project_scopes_update`（同事务 `record(tx)`）；`file:download`、`document:view_original`（内部员工读前 `recordReadAccess`，委托方消费逐次授权单同事务 `record(tx)`）、`audit:export`（返回前 `recordReadAccess`） | `money: null`；与 `P-02` §6.4 1:1 对齐，敏感读落库失败阻断返回 |

- **`#85` 业务写绕过审计拦截机制**：
  - 受保护业务写与敏感读路由须标注 `@RequireAudit(actionCodes: string | readonly string[])`（支持单路由多动作分支，如 `['checkout:approve', 'checkout:reject']`、`['file:scan_result_update', 'file:quarantine']`，命中声明集合中任一 `actionCode` 即通过）并登记至 `REQUIRED_AUDITED_ACTIONS`。
  - **幂等重放豁免与已提交事务核验**：请求级 `AuditEnforcementInterceptor` 仅在路由返回成功（2xx）时生效：① 若幂等层标记本次请求命中 `Idempotency-Key` 缓存重放（`idempotentReplay === true`，未执行新写库也不重复记审计），直接豁免放行，避免误杀为 `AUDIT_BYPASS_DETECTED`；② 其余成功请求在事务提交后通过非事务只读查询核验 `audit_logs` 中存在匹配的已提交记录 `(requestId, actionCode IN declaredActionCodes)`（防业务吞异常假 `200` 或仅在回滚事务内调用），缺失则抛 `500 AUDIT_BYPASS_DETECTED`。启动期/单测完整性校验 `assertAuditedActionsIntegrity` 扫描全部业务写路由，遗漏标注或未登记即阻断 CI。

### 6.3 HTTP 查询、导出与校验接口（复用冻结 `http-envelope.ts`）
全部接口返回统一信封（`paginated()` / `DomainHttpException`，不修改冻结文件 `apps/api/src/common/http-envelope.ts`），并按 §3.2 挂载 `SharedStaffAndEntrustAuthGuard`（对齐 `P-01` §3.3 / `#22`：放行 `INTERNAL_STAFF` 与 `CLIENT_READONLY` 进入 `RbacPermissionGuard`，拒绝 `TENANT` 与失效令牌返 `401`，由 RBAC 对 `CLIENT_READONLY` 统一抛 `403 AUTH_FORBIDDEN`）：

| 方法与路径 | 鉴权与前置要求 | 请求参数（Zod 校验） | 成功响应 `data` |
|---|---|---|---|
| `GET /api/v1/audit-logs` | `SharedStaffAndEntrustAuthGuard` + `audit:read` + `ProjectScopeGuard` | `projectId?`, `roomId?`, `actorType?`, `actorId?`, `actionCode?`, `resourceType?`, `resourceId?`, `from?`, `to?`, `minDeltaAmount?`, `maxDeltaAmount?`, `outcome?`, `page`(默认 1), `pageSize`(1..100) | `200` 分页列表（`occurredAt DESC, seqNo DESC`），每项含脱敏快照、Decimal 金额差、UTC 与 `occurredAtShanghai` |
| `GET /api/v1/audit-logs/:auditId` | `SharedStaffAndEntrustAuthGuard` + `audit:read` + 归属反查 | 路径参数 `auditId`（UUID） | `200` 单条脱敏审计详情（跨项目或越权返回 `403 AUTH_FORBIDDEN`，禁返 `404`） |
| `POST /api/v1/audit-logs/export` | `SharedStaffAndEntrustAuthGuard` + `audit:export` + `ProjectScopeGuard` + `Idempotency-Key >= 16`（条件开放，见 `TBD-AUDIT-03`） | 同查询筛选条件 + 导出原因 `reason` | `200` 导出批次摘要；**返回前必同步写入 `audit:export` 审计**，导出内容全程脱敏 |
| `POST /api/v1/audit-logs/verify` | `SharedStaffAndEntrustAuthGuard` + `audit:verify` + `Idempotency-Key >= 16` | `{ chainScopeKey?: string, fromSeqNo?: string, toSeqNo?: string }` | `200` `{ checkId, status, checkedCount, firstBrokenSeqNo, batchSealHash? }` 并追加至 `audit_integrity_checks` |

### 6.4 统一错误码
复用 `P-01` 的 `401 AUTH_UNAUTHORIZED`/`AUTH_TOKEN_EXPIRED`/`AUTH_SESSION_REVOKED`、`403 AUTH_FORBIDDEN`、`400 IDEMPOTENCY_KEY_REQUIRED`/`IDEMPOTENCY_KEY_TOO_SHORT`，并新增审计专用码（均经 `DomainHttpException` 抛出）：
- `400 AUDIT_PAYLOAD_INVALID`：缺操作人/动作码/资源标识/请求 ID，或项目级资源缺 `projectId`、筛选日期非法。
- `400 AUDIT_AMOUNT_MISMATCH`：传入 `deltaAmount` 与 `subMoney(amountAfter, amountBefore)` 不一致或非法金额。
- `400 AUDIT_SENSITIVE_DATA_REJECTED`：快照含未脱敏明文手机号/证件号或被禁敏感信息。
- `404 AUDIT_NOT_FOUND`：仅限全局授权或已授权项目上下文确认记录不存在时返回（跨项目探测严禁返回 `404`）。
- `500 AUDIT_WRITE_FAILED`：审计写入失败导致业务事务回滚或敏感读阻断返回。
- `500 AUDIT_BYPASS_DETECTED`：`#85` 守卫检出必须留痕的业务写操作绕过 `AuditLogWriter`。

## 7. 验收标准

以下条款在固定业务时钟 `2026-12-08`（`Asia/Shanghai`）、PostgreSQL 16 真库测试环境及「测试-勿用」前缀假数据下验证：

- [ ] **AC-1 最小字段与时间边界（`#52`）**：每条审计包含操作人快照、UTC 时间、`Asia/Shanghai` 展示、`actionCode`/`resourceType`/`resourceId`、`projectId`/`roomId?`、前后快照、金额差与关联字段；缺失必填项返回 `400 AUDIT_PAYLOAD_INVALID`；跨日查询精准匹配 `X-3-6` `DATE-07`。
- [ ] **AC-2 统一脱敏与防明文泄露（`#52`/`#85`）**：姓名、手机号、证件号全部经 `@sgx/domain-rules/masking` 脱敏落库；空 `beforeSnapshot`/`afterSnapshot` 合法；密码/Token/签名 URL 等凭据键被剥离；未脱敏明文被 `AUDIT_SENSITIVE_DATA_REJECTED` 拦截；查询响应维持脱敏且不可反推原文。
- [ ] **AC-3 金额差 Decimal 精度与符号（`#52`/`#85`）**：使用 `@sgx/domain-rules/money` 计算 `Decimal(14,2)` + `ROUND_HALF_UP`，覆盖正差额（收款）、负差额（减免/退款）、零差额（`'0.00'`）与非金额动作（`null`）；`deltaAmount` 不一致抛 `AUDIT_AMOUNT_MISMATCH` 并回滚。
- [ ] **AC-4 同事务回滚与敏感读前置阻断（`#52`/`#85`）**：业务写（含委托方消费原件逐次授权单写 `document:view_original`）与 `record(tx)` 同事务，业务抛错回滚后零审计，审计失败时业务写同步回滚；纯读操作（内部 `document:view_original`/`file:download`）在返回前同步调用 `recordReadAccess`，失败返 `500 AUDIT_WRITE_FAILED` 阻断返回。
- [ ] **AC-5 只追加与不可篡改保护（`#52`）**：**基线必测**：真库集成测试证明应用角色对 `audit_logs` 执行 `UPDATE`/`DELETE`/`TRUNCATE` 均被触发器与权限拒绝且原行不变；校验任务重算 `payloadHash` 可检出测试迁移角色模拟篡改并返回 `MISMATCH`，且正常业务回滚产生的 `seqNo` 空洞不触发 `GAP_DETECTED` 误报（返回 `PASSED`）。**条件项（`TBD-AUDIT-01` 拍板后启用）**：同步 `chainSeq`/`prevHash` 断链缺口检验或异步批量封存/WORM 锚点核验按最终拍板方案补齐断言，拍板前不臆造。
- [ ] **AC-6 查询筛选、跨项目防泄露与权限隔离（`#52`/`#84`/`#85`）**：支持按人、时间范围、资源、动作、金额差筛选；授权项目 A 员工查项目 B（含不存在目标）或单条越权统一返回 `403 AUTH_FORBIDDEN`（禁返 `404`）；经 `SharedStaffAndEntrustAuthGuard` + RBAC 验证委托方 `CLIENT_READONLY` 返回 `403 AUTH_FORBIDDEN`、租客 `TENANT` 返回 `401 AUTH_UNAUTHORIZED`；导出动作本身写 `audit:export`（若开放）。
- [ ] **AC-7 必须留痕动作全覆盖与绕过拦截（`#85`）**：`apps/api/test/audit/audit-required.spec.ts` 固定通过 `it('必须留痕动作清单全覆盖')` 与 `it('业务写绕过审计被拦截')`，覆盖房态、备案、减免、审批、证件查看 5 类动作；验证多动作 `@RequireAudit([...])` 分支匹配、幂等重放豁免不误杀、以及绕过审计或回滚吞错假 `200` 确定性触发 `AUDIT_BYPASS_DETECTED`。

| 测试层级 | 建议路径 | 核心覆盖点 |
|---|---|---|
| 单元测试 | `apps/api/test/audit/audit-sanitizer.spec.ts` | 必填校验、Decimal 金额差正负号与 `ROUND_HALF_UP`、`masking` 脱敏、凭据剥离、`payloadHash` 纯函数 |
| 真 PG 集成测试 | `apps/api/test/audit/audit-log.integration.spec.ts` | 同事务提交/回滚（含 `seqNo` 空洞不误报）、敏感读失败阻断、`UPDATE`/`DELETE`/`TRUNCATE` 拒绝、查询筛选、跨项目 `403`、校验任务 |
| 契约测试 | `apps/api/test/audit/audit-contract.spec.ts` | 查询/导出/校验接口 Zod Schema、统一响应信封与 `occurredAtShanghai` 格式契约 |
| 红线守卫测试 | `apps/api/test/audit/audit-required.spec.ts` | `#85` `it('必须留痕动作清单全覆盖')`、`it('业务写绕过审计被拦截')`、5 类必留痕动作、多动作路由与幂等重放豁免 |

## 8. 待确认项

以下未拍板项在负责人确认前保持「待确认」，严禁写成业务硬断言或以 `skip`/`todo` 进入测试：

| 编号 | 待确认项 | 关联 Issue | 确认前兜底约束 |
|---|---|---|---|
| `TBD-AUDIT-01` | 不可篡改最终组合方案（仅只追加表+数据库权限与触发器 / 同步按项目哈希链 / 异步批量封存 / 外部 WORM 存储） | `#52` | 必落触发器+角色权限收敛+非空 `payloadHash`；`chainSeq`/`prevHash`/`entryHash` 可空预留且异步封存写 `audit_integrity_checks` 不 `UPDATE` `audit_logs` |
| `TBD-AUDIT-02` | 哈希链与完整性校验任务的执行频率、定时调度方式及异常告警渠道（日志/企微/邮件） | `#52` | 提供可独立调用的只读校验服务与 `audit_integrity_checks` 落库，不硬编码调度周期与外部告警通道 |
| `TBD-AUDIT-03` | 哪些内部角色可查本项目审计（`audit:read`）、哪些可查全局审计（`audit:read_global`）、是否允许导出审计日志（`audit:export`）及谁可触发校验（`audit:verify`） | `#52`/`#51` | 在 `P-01` 权限矩阵中保持 `PENDING`（仅固化 `CLIENT_READONLY` 为 `DENY`）；导出功能默认受开关关闭 |
| `TBD-AUDIT-04` | 审计日志保留年限、在线热存期、冷归档介质与到期合规清理机制 | `#52` | 确认前严禁建设任何应用侧 `DELETE` 或自动清理任务，全量只追加留存 |
| `TBD-AUDIT-05` | 金额差展示口径（单笔变动差额 vs 按合同/账单累计差额） | `#52` | 数据层与接口统一以单笔事件 `amountBefore`/`amountAfter`/`deltaAmount` 为唯一口径 |
| `TBD-AUDIT-06` | 是否记录客户端 IP 与 User-Agent，以及其脱敏方式与保留期 | `#52` | 确认前默认不采集、不落库 IP 与 User-Agent，避免引入额外 PII 风险面 |
| `TBD-AUDIT-07` | 敏感只读留痕是否需扩展至委托方报表导出（`#19`）与批量业务列表导出 | `#52`/`#19` | 当前固化 `document:view_original`、`file:download` 与 `audit:export`，其余扩展待确认后补录 |

## 9. 影响面与回滚方案

### 9.1 影响面与单 PR 拆分计划
- **下游影响**：`P-01`（员工状态与权限变更留痕）、`P-02`（文件上传/下载/删除/证件原件查看留痕）、`X-3-6`（`createAuditLog` 数据工厂与真 PG 测试库清理需避开或经迁移角色重建测试库）、以及 `#9`～`#21` 全部业务写与敏感读链路均复用本 Spec 的 `AuditLogWriter` 与 `REQUIRED_AUDITED_ACTIONS`。
- **单 PR 拆分（每 PR ≤ 400 行、迁移/权限/业务不混提）**：
  1. **PR-1（纯文档）**：本 Spec `docs/specs/P-03-audit-log.md`，零代码与运行影响。
  2. **PR-2（数据库迁移）**：新增 `audit_logs`、`audit_integrity_checks` 表、索引与不可 `UPDATE`/`DELETE` 触发器迁移 SQL，不改存量表。
  3. **PR-3（写入 SDK 与校验核心 `#52`）**：`AuditLogWriter`、脱敏清洗器、Decimal 金额差校验、哈希链计算与校验任务及单元/真 PG 集成测试（依赖 `#53` CI PG 16 前置 PR）。
  4. **PR-4（查询与权限集成 `#52`）**：查询、详情、条件导出与校验触发接口及跨项目 `403` 防泄露测试（依赖 `#51` 认证 RBAC 底座）。
  5. **PR-5（红线守卫 `#85`）**：`REQUIRED_AUDITED_ACTIONS`、`@RequireAudit` 拦截器与 `apps/api/test/audit/audit-required.spec.ts`（依赖 PR-3/PR-4）。

### 9.2 回滚方案
- **Spec 文档回滚**：纯文档增量，直接 `git revert` 零风险回滚。
- **代码与守卫回滚**：全部审计代码收口于 `apps/api/src/audit/`，按单 PR 粒度 `git revert` 卸载模块或拦截器，不涉及任何冻结路径；涉及只增不减测试目录（`apps/api/test/**`）删除时须按 `AGENTS.md` 走负责人 `allowlist.json` 审批。
- **数据库与测试环境回滚**：新增两表及触发器为纯增量结构，不改动存量业务表，代码回滚后保留历史只追加表零副作用（严禁在生产环境删除已有审计证据链）；CloudBase 测试环境同步回滚至上一正常版本后执行冒烟验证（`/`、`/dashboard`、`/favicon.ico` 与 `X-Robots-Tag: noindex, nofollow`）。
