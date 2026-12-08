# P-04 统一通知调度底座规格说明

> - 需求编号：`P-04`（跨需求基建：通知调度子项目，催缴 + 电表提醒 + 各类到期提醒）
> - 关联 Issue：`#23`（主交付，P1）
> - 所属里程碑：`M1 交付（2026-12-15）`
> - 协同底座：`#51`/`#84`（`docs/specs/P-01-internal-auth-rbac.md`）、`#50`（`docs/specs/P-02-file-storage.md`）、`#52`/`#85`（`docs/specs/P-03-audit-log.md`）、`#53`/`#86`（`docs/specs/X-3-6-test-infrastructure.md`）、`#22`（外部主体认证）
> - 被依赖：`#11`/`#64`/`#66`（RQ-004 房态）、`#13`/`#68`（RQ-006 合同备案）、`#15`/`#71`/`#73`（RQ-008 账单催缴）、`#16`/`#37`（RQ-009 智能电表）、`#18`/`#80`（RQ-011 退租结算）
> - 依据：`AGENTS.md`、《时光序新系统-交接文档》§8.2 建议② / §4 / §10，以及既有代码契约 `apps/api/src/common/http-envelope.ts`、`apps/api/prisma/schema.prisma`、`packages/domain-rules/src/money.ts`、`packages/domain-rules/src/clock.ts`、`packages/domain-rules/src/leasing-rules.ts`、`packages/domain-rules/src/masking.ts`、`packages/domain-rules/src/masked-placeholder.ts`。

## 1. 背景与目标

### 1.1 背景
交接文档 §8.2 立项建议②明确将「催缴调度 + 电表提醒 + 各类到期提醒」合并为一个跨需求「通知调度」底座子项目。当前仓库无统一定时调度框架，而 RQ-004 合同到期与退租提前量、RQ-006 住建备案未录入提醒、RQ-008 交租日前提醒与逾期每日催缴、RQ-009 电费余额三次提醒与耗尽断电复电、RQ-011 押金 7 天退款与 5 日补足均依赖统一的时间窗口扫描、同窗口幂等去重、失败重试告警与状态驱动自动停止能力。

### 1.2 目标
1. 建立统一通知规则注册表与调度扫描引擎，以可插拔规则提供方（Rule Scanner）收口全仓 9 类提醒，禁止各业务模块私自散落不可控定时任务。
2. 保证在固定业务时钟 `ClockPort`（默认 `2026-12-08`、`Asia/Shanghai`）与 `Decimal(14,2)` 口径下，同窗口扫描严格幂等、跨零点不漂移、业务状态恢复后自动停止提醒。
3. 提供发送失败可配置重试、不静默升级告警、手动触发/查询受 `P-01` RBAC 与项目级数据范围约束，以及电表自动断电/复电与人工调度操作的 `P-03` 审计留痕闭环。

## 2. 范围与非目标

### 2.1 范围内（做）
- 9 类业务提醒的统一注册、定时/手动扫描触发、同窗口幂等去重、投递状态持久化与查询接口。
- 统一投递通道端口 `NotificationChannelPort` 与智能电表控制桩端口 `SmartMeterGatewayPort`（支撑 `RQ-009` 余额 `< 20.00` 三次提醒、耗尽断电与充值恢复）。
- 投递失败重试调度、升级告警记录 `NotificationAlert` 与业务状态恢复自动收敛（`CANCELLED` / 停止扫描）。
- 与 `P-01`（RBAC 与 `ProjectDataScope`）、`P-03`（`AuditLogWriter`）、`X-3-6`（`ClockPort`、`FixedClock`）深度联动。

### 2.2 非目标（不做）
- **不做具体外部通道选型与真实硬件集成**：不实现短信网关、微信公众号/小程序模板消息、企业微信机器人或智房科技真实电表硬件直连（仅留端口抽象与模拟桩）。
- **不做各业务状态机与金额计算本身**：不修改房态、合同备案、账单/违约金、退租四级审批或退款状态机，仅只读扫描业务状态并发送提醒或调用约定门控动作。
- **严禁引入不存在的组织维度**：所有调度记录与规则配置严格归属「项目—楼栋—房间」（`projectId` / `roomId?`），绝不引入门店（`storeId`）、城市（`cityId`）、多租户/公司（`tenantId`/`companyId`）列。
- 不修改冻结路径文件：`apps/api/src/common/http-envelope.ts`、`apps/api/src/common/prisma.service.ts`、`packages/domain-rules/src/money.ts`、`packages/domain-rules/src/masked-placeholder.ts`、`apps/web/src/lib/auth-session.ts`、`scripts/ci/**`、`.github/**`、`eslint.config.mjs`、`**/vitest*.config.*`。

## 3. 角色与权限矩阵

### 3.1 主体与认证边界（对齐 `P-01` / `P-03` / `X-3-6`）
- 100% 复用 `P-01` §3.1 主体与角色枚举：`ActorType = 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT' | 'SYSTEM'`；`InternalRoleCode = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER'`；`ProjectDataScope = { mode: 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS'; projectIds: string[] }`。
- **认证 Guard 边界**：调度后台管理路由（`/api/v1/notifications/**`）属纯内部运营与系统管理接口，固定挂载 `P-01` `InternalAuthGuard`（拒绝任何 `EXTERNAL_SUBJECT` 令牌，统一返回 `401 AUTH_UNAUTHORIZED`）→ `RbacPermissionGuard` → `ProjectScopeGuard`；系统定时批处理以 `ActorType = 'SYSTEM'` 在服务端内部执行，不经外部 HTTP 暴露。租客端站内提醒收件箱属于 `#21`/`#22`（`P-05`）外部路由范畴，不在本 Spec 暴露。

### 3.2 角色 × 调度操作权限矩阵（接入 `P-01` 单一数据源）
> `#23` 约定「系统调度；手动触发仅管理员；管理员可查触发记录；其他角色 → `AUTH_FORBIDDEN`」。因 `P-01` `TBD-AUTH-03` 尚未拍板是否新增 `ADMIN` 角色，内部角色中具体哪一管理角色（或新设 `ADMIN`）具备手动触发、查询与告警确认权限统一标「待确认」（`PENDING`）；矩阵中任何被判 `DENY` 的非授权内部角色一律返回 `403 AUTH_FORBIDDEN` 且零写入；`EXTERNAL_SUBJECT`（含 `CLIENT_READONLY` 与 `TENANT`）访问纯内部调度路由由 `InternalAuthGuard` 统一拦截返 `401 AUTH_UNAUTHORIZED`（对齐 `P-01` §6.3）。注意：业务接收提醒对象（如逾期催收推给 `LEASING`、押金退款提醒推给 `FINANCE`）与「调度运维/查询全部触发记录」权限严格分离，不混淆。

| 操作域（`#23`） | 操作码（`operationCode`） | `LEASING` | `FINANCE` | `BUSINESS_MANAGER` | `REGIONAL_MANAGER` | 项目范围与说明 |
|---|---|---|---|---|---|---|
| 通知调度（`#23`） | `notification:trigger_manual` | 拒绝 | 拒绝 | 待确认 | 待确认 | `requiresProjectScope: true`；手动触发扫描（若 `TBD-AUTH-03` 增设 `ADMIN` 则仅 `ADMIN` 允许） |
| 通知调度（`#23`） | `notification:read` | 待确认 | 待确认 | 待确认 | 待确认 | `requiresProjectScope: true`；按项目查询触发记录与重试告警 |
| 通知调度（`#23`） | `notification:read_global` | 拒绝 | 拒绝 | 待确认 | 待确认 | `requiresProjectScope: false`；跨项目全局调度批次与告警总览 |
| 通知调度（`#23`） | `notification:ack_alert` | 拒绝 | 拒绝 | 待确认 | 待确认 | `requiresProjectScope: true`；确认/关闭死信重试告警，必写 `P-03` 审计 |

### 3.3 项目级数据范围与防存在性泄露
- `mode === 'ASSIGNED_PROJECTS'` 查询或手动触发时：若传入非授权 `projectId`（无论该项目是否存在）或传入跨项目 `roomId`（沿 `ROOM -> BUILDING -> PROJECT` 反查），或按 `:dispatchId`/`:alertId` 探测未授权项目或不存在 ID，统一返回 **`403 AUTH_FORBIDDEN`**，严禁返回 `404` 泄露存在性，且不产生任何写入。
- 所有调度记录严禁包含明文租客姓名、手机号、证件号或密钥 Token；展示与摘要仅引用无语义 ID 与经 `@sgx/domain-rules/masking` 脱敏后的接收人显示名。

## 4. 业务规则（金额、账期、时区、舍入、边界日期）

### 4.1 时区、统一时钟与数值精度红线
- **统一时钟**：所有扫描判定、触发时间 `scheduledAt`/`sentAt`、自然日窗口键 `windowKey` 强制经注入 `ClockPort`（对齐 `X-3-6` §6.1，测试固定 `2026-12-08`、`Asia/Shanghai`）计算，严禁裸调 `new Date()`/`Date.now()`。
- **跨零点边界**：PostgreSQL `timestamptz` 按 UTC 落库；所有天数差与自然日窗口严格按 `Asia/Shanghai`（UTC+8）换算，保证 `2026-12-07T15:59:59Z`（上海 `23:59:59`）归属 `2026-12-07`、`2026-12-07T16:00:00Z`（上海 `00:00:00`）归属 `2026-12-08`，与 `X-3-6` `DATE-07` 完全一致。
- **金额与舍入**：余额阈值、账单欠款、押金差额全程调用 `@sgx/domain-rules/money`（`toDecimal`、`compareMoney`、`toMoneyStr`，`Decimal(14,2)`、`ROUND_HALF_UP`），严禁浮点运算。

### 4.2 9 类提醒触发口径与状态驱动停止规则
> 所有提醒触发条件由对应业务域提供只读视图（Scanner），满足条件即生成派发任务；**一旦目标业务状态恢复或终结，下一次扫描不再生成，且同目标尚未成功送达的 `FAILED_RETRYING` 待重试任务自动转为 `CANCELLED`**（满足 `#23`「状态恢复后停止」）。

| 提醒枚举（`NotificationType`） | 出处 | 精确触发条件（`today = clock.todayIso()`） | 接收对象 | 状态恢复停止条件 |
|---|---|---|---|---|
| `RENT_PRE_DUE` | RQ-008 (`#71`) | 未结清租期账单（含提前 15 天排出的第 2 期起 `dueDate`），在 `dueDate - 3` 天（`diffDaysIso(today, bill.dueDate) === 3`）触发 | 租客 | 账单变为 `PAID` / `WAIVED` / `VOID`，或合同终止 |
| `RENT_OVERDUE_DAILY` | RQ-008 (`#73`) | 未结清账单已逾期（`today > bill.dueDate`），自 `dueDate + 1` 天起**每日**触发（同时生成租赁负责人电话催收待办；满 10 天附带可解约提醒标记，不做解约写操作） | 租赁负责人（电话催）+ 租客（通道待定） | 账单欠款归零（实收或减免至 `0.00`）或合同终止 |
| `METER_LOW_BALANCE` | RQ-009 (`#16`) | 智能电表余额经 `compareMoney(balance, '20.00') < 0`（如 `'19.99'` 触发、`'20.00'` 不触发）且 `> 0.00`；同一低余额周期（`MeterAlertEpisode`）最多提醒 **3 次**（首次 + 未充再提醒两次） | 租客 | 充值后 `balance >= '20.00'`（置 `RESOLVED`）、累计达 3 次、已耗尽转断电或退租关户 |
| `METER_DEPLETED_POWER_OFF` | RQ-009 (`#16`) | 电表余额用完（`compareMoney(balance, '0.00') <= 0`；负余额独立处理列 `TBD-NOTIF-04`）触发网关**自动断电**并发断电通知；充值恢复正余额后自动复电并发复电通知 | 租客 + 电表网关控制动作 | 充值后 `balance > '0.00'` 完成复电即停止断电催充态 |
| `CONTRACT_EXPIRING_RENEWAL` | RQ-004 (`#64`) | 在租合同未续租且未发起退租，进入到期前 **30 天**窗口（`0 <= diffDaysIso(today, contract.endDate) <= 30`） | 租赁负责人（续租跟进） | 已签续租新合同、已发起退租单、合同解除或到期终止 |
| `CHECKOUT_ADVANCE_NOTICE` | RQ-004/011 (`#66`) | ① 距合同到期提前 30 天节点提示；② 发起退租时若 `0 < diffDaysIso(applyDate, contract.endDate) < 30`（`<= 29` 天，如提前 1 天）触发提前量不足提醒（不阻断流程；`= 30` 天不标记） | 租赁负责人 / 退租申请人 | 退租单完成办结或撤回 |
| `DEPOSIT_REFUND_DUE` | RQ-011 (`#80`) | 常规退租单验房完成后（非换房），应在 **7 天内**完成退款（`deadline = addDaysIso(inspectedDate, 7)`）；到期前及超期触发提醒 | 财务（退款执行方） | 退款已完成（`REFUNDED`）或转为换房余额转用 |
| `DEPOSIT_REPLENISH_DUE` | RQ-011 (`#18`) | 在租期间押金被扣款后低于约定额，自扣款日起 **5 日内**提醒租客补足（`deadline = addDaysIso(deductedDate, 5)`） | 租客（+ 租赁负责人待确认） | 押金已补足至约定额或合同进入退租终止 |
| `HOUSING_FILING_UNREGISTERED` | RQ-006 (`#68`) | 合同已签约且住建备案仍为「待录入」（超过可配超时宽限，见 `TBD-NOTIF-06`） | 租赁负责人 | 住建备案状态离开「待录入」（进入「已录入」及后续态）或合同撤销 |

### 4.3 同窗口幂等、重试与告警规则
- **同窗口幂等键（未确认窗口时长前兜底）**：`TBD-NOTIF-05` 拍板前，统一按 **`Asia/Shanghai` 自然日**（`windowKey = clock.todayIso()`）作为默认触发窗口；每条派发构造确定性 `dedupKey = sha256(type + '|' + targetType + '|' + targetId + '|' + windowKey + '|' + channel)`（`METER_LOW_BALANCE` 跨日第 1/2/3 次各占不同自然日 `windowKey` 或配置间隔窗口，总计 `episodeAlertCount <= 3` 校验由 `MeterAlertEpisode` 计数器原子守卫）。同一扫描窗口内重复执行扫描任务，利用 `dedupKey` 唯一索引 + `pg_advisory_xact_lock` 确保**只发送 1 次**。
- **失败重试与不静默告警**：单次投递失败后状态置为 `FAILED_RETRYING` 并递增 `retryCount`；当 `retryCount >= maxRetries`（可配置上限，见 `TBD-NOTIF-03`，未拍板前不写死常量，示例场景 `3` 次）仍失败时，同事务流转为 `DEAD_LETTER` 并生成 `OPEN` 级别 `NotificationAlert` 告警记录，严禁吞错静默。已送达（`DELIVERED`）任务永久不再重发。
- **安全脱敏兜底**：投递记录 `payloadSummary` 仅存非敏感摘要（如合同编号、账期序号、`Decimal` 金额字符串、截止日期），经敏感词/正则守卫拦截明文手机号、18 位证件号与凭据 Token，违规写入抛出 `400 NOTIFICATION_SENSITIVE_PAYLOAD_REJECTED`。

## 5. 数据模型与状态机

### 5.1 核心数据模型（Prisma + PostgreSQL）
严格遵循 `apps/api/prisma/schema.prisma` 红线：无门店/城市/租户列；并发状态表携带 `version Int @default(0)`；时间戳使用 `@db.Timestamptz(6)`。

| 模型 / 表名 | 核心字段与索引约束 | 用途与红线 |
|---|---|---|
| `NotificationRuleConfig` (`notification_rule_configs`) | `id` (UUID PK), `projectId` (UUID), `type` (`NotificationType`), `enabled` (`Boolean @default(true)`), `channel` (`NotificationChannel`), `params` (`Json`), `version` (`Int @default(0)`), `updatedBy`, `createdAt`, `updatedAt`; `@@unique([projectId, type, channel])` | 按项目与提醒类型存储可配参数（重试上限、宽限期等）；不写死未拍板阈值 |
| `NotificationDispatch` (`notification_dispatches`) | `id` (UUID PK), `projectId` (UUID), `roomId?` (UUID), `type` (`NotificationType`), `targetType` (`String`), `targetId` (`String`), `recipientActorType` (`ActorType`), `recipientId` (`String`), `recipientNameMasked` (`String`), `channel` (`NotificationChannel`), `windowKey` (`String`), `dedupKey` (`String @unique`), `status` (`NotificationStatus`, 默认 `PENDING`), `delivered` (`Boolean @default(false)`), `retryCount` (`Int @default(0)`), `maxRetries` (`Int`), `nextRetryAt?` (`timestamptz`), `scheduledAt` (`timestamptz`), `sentAt?` (`timestamptz`), `lastErrorCode?` (`String`), `payloadSummary` (`Json`), `version` (`Int @default(0)`), `createdAt`, `updatedAt`; `@@index([projectId, type, scheduledAt(Desc)])`, `@@index([status, nextRetryAt])`, `@@index([targetType, targetId, status])` | 满足 `#23` 必填 `type / target / time / channel / delivered / retry`；`dedupKey` 唯一保障同窗口只发 1 次；无明文 PII |
| `NotificationAlert` (`notification_alerts`) | `id` (UUID PK), `dispatchId` (FK -> `NotificationDispatch.id`), `projectId` (UUID), `roomId?` (UUID), `type` (`NotificationType`), `severity` (`'WARN' \| 'CRITICAL'`), `status` (`'OPEN' \| 'ACKNOWLEDGED' \| 'RESOLVED'`), `reasonCode` (`String`), `ackedBy?` (UUID), `ackedAt?` (`timestamptz`), `version` (`Int @default(0)`), `createdAt`, `updatedAt`; `@@index([projectId, status, createdAt(Desc)])` | 重试超限、电表负余额异常或网关失败升级告警表，杜绝静默失败 |
| `MeterAlertEpisode` (`meter_alert_episodes`) | `id` (UUID PK), `projectId` (UUID), `roomId` (UUID), `meterId` (UUID), `lowBalanceSentCount` (`Int @default(0)`), `powerOffSent` (`Boolean @default(false)`), `status` (`'ACTIVE' \| 'RESOLVED'`), `lastTriggeredAt?` (`timestamptz`), `version` (`Int @default(0)`), `createdAt`, `updatedAt`; `@@index([meterId, status])` | 追踪电表 `< 20.00` 最多 3 次提醒计数与断电/复电状态，充值恢复后置 `RESOLVED` |

### 5.2 并发控制与状态机定义
- **并发写事务模式**：扫描器抢占、投递结果回写、重试调度、状态恢复取消与电表断电/复电均在 `prisma.$transaction` 内执行 `SELECT pg_advisory_xact_lock(hashtext('notification'), hashtext($lockKey))` → `version` CAS 更新，杜绝多实例重复下发与计数并发穿透。
- **派发状态机（`NotificationStatus`）**：
  - `PENDING` → `SENDING`（抢占锁定）→ `DELIVERED`（`delivered = true`，记录 `sentAt`，终态不可重发）。
  - `SENDING` → `FAILED_RETRYING`（失败且 `retryCount + 1 < maxRetries`，按配置计算 `nextRetryAt`）。
  - `FAILED_RETRYING` → `SENDING`（到达 `nextRetryAt` 且业务目标仍未恢复时重试）。
  - `SENDING` / `FAILED_RETRYING` → `DEAD_LETTER`（`retryCount >= maxRetries`，同事务创建 `NotificationAlert(status='OPEN')`）。
  - `PENDING` / `FAILED_RETRYING` → `CANCELLED`（扫描发现目标业务已结清/已备案/已充值恢复/已退款，立即停止后续重试并自动关闭未处理低优提醒）。

## 6. 接口契约

### 6.1 统一信封、端口抽象与 `P-03` 审计联动
- 全部 HTTP 接口复用冻结文件 `apps/api/src/common/http-envelope.ts`（`paginated()` / `DomainHttpException`）；全部鉴权与领域错误显式抛出 `DomainHttpException`。
- **内部端口抽象**：
  ```ts
  export interface NotificationChannelPort {
    readonly channel: 'IN_APP_TODO' | 'SMS' | 'WECHAT_TEMPLATE';
    send(input: { dispatchId: string; recipientId: string; templateKey: string; summary: Record<string, string> }): Promise<{ accepted: boolean; providerMsgId?: string; errorCode?: string }>;
  }
  export interface SmartMeterGatewayPort {
    readBalance(meterId: string): Promise<{ meterId: string; balanceYuan: string; powerState: 'ON' | 'OFF'; readAtUtc: string }>;
    cutOffPower(input: { meterId: string; reason: 'BALANCE_DEPLETED'; idempotencyKey: string }): Promise<{ powerState: 'OFF' }>;
    restorePower(input: { meterId: string; reason: 'RECHARGED'; idempotencyKey: string }): Promise<{ powerState: 'ON' }>;
  }
  ```
- **与 `P-03` 审计联动**：手动扫描触发（`notification:manual_scan`）、告警确认（`notification:alert_ack`）、规则更新（`notification:rule_update`）以及电表自动断电/复电控制（`meter:power_off` / `meter:power_restore`）必须在同一事务调用 `AuditLogWriter.record(tx, event)`（`money: null`；向 `P-03` `AuditResourceType` 增补 `'NOTIFICATION_RULE' | 'NOTIFICATION_ALERT' | 'SMART_METER'`），并接入 `@RequireAudit` 与 `REQUIRED_AUDITED_ACTIONS` 防绕过（`PATCH / PUT / POST` 命中幂等重放缓存时按 `P-03` §6.2 豁免重复审计）。

### 6.2 核心 HTTP 接口与统一错误码
| 方法与路径 | 鉴权与前置要求 | 请求参数 / 体（Zod 校验） | 成功响应 `data` |
|---|---|---|---|
| `POST /api/v1/notifications/scan` | `InternalAuthGuard` + `notification:trigger_manual` + `ProjectScopeGuard` + `Idempotency-Key >= 16` | `{ projectId, types?: NotificationType[], dryRun?: boolean }` | `200`: `{ batchId, scannedAt, triggeredCount, skippedIdempotentCount, stoppedCount }` |
| `GET /api/v1/notifications/dispatches` | `InternalAuthGuard` + `notification:read` + `ProjectScopeGuard`（`ASSIGNED_PROJECTS` 缺省 `projectId` 时服务端强制限定授权集合） | `projectId?`, `roomId?`, `type?`, `status?`, `targetId?`, `from?`, `to?`, `page`, `pageSize` | `200` 分页列表（含 `type/target/time/channel/delivered/retry/status` 及 `occurredAtShanghai`） |
| `GET /api/v1/notifications/alerts` | `InternalAuthGuard` + `notification:read` + `ProjectScopeGuard` | `projectId?`, `status?`, `type?`, `page`, `pageSize` | `200` 分页告警列表（重试超限、负余额异常等） |
| `PATCH /api/v1/notifications/alerts/:alertId/ack` | `InternalAuthGuard` + `notification:ack_alert` + 归属反查（跨项目/不存在同构 `403`）+ `Idempotency-Key >= 16` + 锁与 CAS | `{ expectedVersion: number, note?: string }` | `200`: `{ alertId, status: 'ACKNOWLEDGED', version }` |
| `PUT /api/v1/notifications/rules` | `InternalAuthGuard` + `notification:trigger_manual` + `ProjectScopeGuard` + `Idempotency-Key >= 16` + 锁与 CAS | `{ projectId, type, channel, enabled, params, expectedVersion }` | `200`: 更新后配置与最新 `version` |

- **错误码清单**：复用 `P-01` 的 `401 AUTH_UNAUTHORIZED`/`AUTH_TOKEN_EXPIRED`/`AUTH_SESSION_REVOKED`、`403 AUTH_FORBIDDEN`（含跨项目 `EXISTING`/`MISSING` 同构 `403`）、`400 IDEMPOTENCY_KEY_REQUIRED`/`IDEMPOTENCY_KEY_TOO_SHORT`、`409 CONFLICT`（及 `VERSION_CONFLICT`）；新增 `400 NOTIFICATION_SENSITIVE_PAYLOAD_REJECTED`（拦截明文 PII/Token）、`404 NOTIFICATION_NOT_FOUND`（仅限已授权项目上下文确认缺失，禁返用于跨项目探测）、`500 AUDIT_WRITE_FAILED`（对齐 `P-03`）。

## 7. 验收标准

以下条款逐条对应 `#23`，在固定业务时钟 `2026-12-08`（`Asia/Shanghai`）、PostgreSQL 16 测试库及「测试-勿用」前缀假数据下验证，严禁使用 `skip`/`todo`/`expect.soft`：

- [ ] **AC-1 9 类提醒全覆盖与精确边界（`#23`）**：`apps/api/test/notification/scheduler.spec.ts` → `it('9 类提醒可触发')` 覆盖全部 9 类提醒：交租日前 `3` 天、逾期每天（通知 `LEASING` 电话催）、电费余额 `< 20.00`（`19.99` 触发、`20.00` 不触发，低余额期最多 3 次）、耗尽断电与充值恢复（网关桩）、合同到期 `2026-12-09`（含提前 30 天续租与提前 30 天退租校验）、验房后 `7` 天退款、押金扣后 `5` 日补足、签约后住建备案未录入提醒；每条记录齐全 `type / target / time / channel / delivered / retry`；金额比较全程 `Decimal(14,2)`。
- [ ] **AC-2 同窗口幂等与跨零点时区不漂移（`#23`/`#68`）**：`apps/api/test/notification/scheduler.spec.ts` → `it('同窗口幂等')` 与 `filing-reminder.spec.ts` → `it('同窗口幂等')` 验证同自然日内多次扫描仅发送 1 次；`FixedClock` 在 `2026-12-07T15:59:59Z` 与 `2026-12-07T16:00:00Z` 下分别归入 `2026-12-07` 与 `2026-12-08`，在 `TZ=UTC` 与 `TZ=Asia/Shanghai` 运行结果完全一致。
- [ ] **AC-3 失败重试、超限告警与状态恢复停止（`#23`）**：`apps/api/test/notification/scheduler.spec.ts` → `it('失败重试且告警')`、`it('状态恢复后停止')` 验证发送失败按配置重试，达到可配上限（如 `3` 次）流转 `DEAD_LETTER` 并生成 `NotificationAlert`（不静默）；已 `DELIVERED` 不重发；账单结清、备案「已录入」或电表充值至 `>= 20.00` 后，下一次扫描立即停止并取消未完成重试任务。
- [ ] **AC-4 权限隔离、脱敏安全与审计闭环（`#23`/`#84`/`#85`）**：非管理员及无权内部角色手动触发/查记录/确认告警返回 `403 AUTH_FORBIDDEN`；跨项目 `EXISTING`/`MISSING` 探测返回同构 `403 AUTH_FORBIDDEN`；外部令牌访内部路由返回 `401 AUTH_UNAUTHORIZED`；写接口缺/短 `Idempotency-Key` 返回 `400`；投递摘要与日志不含明文 PII 或 Token；手动触发、告警确认及电表断电/复电同事务写入 `P-03` 审计日志。

| 测试层级 | 建议路径 | 核心覆盖点 |
|---|---|---|
| 单元测试 | `apps/api/test/notification/notification-rules.spec.ts` | 9 类提醒日期与 `Decimal(14,2)` 阈值（`19.99`/`20.00`）、`ClockPort` 跨零点、PII 摘要脱敏校验 |
| 调度与集成测试 | `apps/api/test/notification/scheduler.spec.ts` | `#23` 四个必过 `it(...)` 用例、真 PG 唯一键 + 锁并发幂等、状态恢复取消、跨项目 `403` 与审计同事务 |
| 契约与矩阵测试 | `apps/api/test/notification/notification-contract.spec.ts` | Zod 契约、统一信封、以及接入 `permission-matrix.spec.ts` 验证权限拒绝 |

## 8. 待确认项

以下未拍板项在负责人确认前保持「待确认」，严禁写成硬编码断言：

| 编号 | 待确认项 | 关联 Issue | 确认前兜底约束 |
|---|---|---|---|
| `TBD-NOTIF-01` | 「管理员」究竟指向新增 `ADMIN` 角色还是现有 `REGIONAL_MANAGER`/`BUSINESS_MANAGER`，及各内部角色查阅权限矩阵 | `#23`/`#51` | `P-01` 矩阵相关单元格维持 `PENDING`，经 RBAC 配置驱动，不硬编码角色名 |
| `TBD-NOTIF-02` | 短信 / 微信 / 站内待办渠道选型、模板内容规范与外部触达开关 | `#23`/`#21` | 抽象 `NotificationChannelPort`，M1 优先以内部/模拟适配器验证闭环 |
| `TBD-NOTIF-03` | 投递失败重试次数上限（如示例 `3` 次）、重试退避间隔与升级告警阈值/接收人 | `#23` | 通过 `NotificationRuleConfig.params` 注入配置，测试按注入配置断言行为 |
| `TBD-NOTIF-04` | 电费余额为负（`< 0.00`）时的欠费追缴/立即断电策略、断电是否避开夜间及复电实时性要求 | `#23`/`#16`/`#37` | 暂按 `<= 0.00` 触发 `SmartMeterGatewayPort` 断电桩并告警，行为可配置 |
| `TBD-NOTIF-05` | 「同一触发窗口」精确时长（自然日 vs 小时窗口）与电费低余额「共三次」第 2/3 次重发间隔 | `#23`/`#16` | 按 `#23` 明确兜底：「同一 `Asia/Shanghai` 自然日同类型同目标只发 1 次」 |
| `TBD-NOTIF-06` | 住建备案「签约后没录入」具体超时宽限时长（如 24h / 3 天） | `#23`/`#13`/`#68` | 通过规则参数 `filingGraceDays` 注入，不写死固定天数 |
| `TBD-NOTIF-07` | 后台定时调度运行载体（`@nestjs/schedule` / 独立 Worker 进程 / 云托管定时触发）与扫描周期 | `#23` | 核心扫描服务无状态化 + 数据库锁/唯一键防重，任意调度入口均可安全调用 |
| `TBD-NOTIF-08` | 押金补足提醒接收方抄送口径与各提醒夜间免打扰时段 | `#23`/`#18` | 规则配置预留免打扰时段字段，确认前不强加静默截断 |

## 9. 影响面与回滚方案

### 9.1 影响面与单 PR 拆分计划
严格遵守「一个 PR 只做一件事、迁移/权限/业务不混提、有效改动 ≤ 400 行」：
- **PR-1（本 Spec，纯文档）**：仅新增 `docs/specs/P-04-notification-scheduler.md`，零代码影响。
- **PR-2（数据迁移）**：仅新增 `notification_rule_configs`、`notification_dispatches`、`notification_alerts`、`meter_alert_episodes` 4 张增量表，不改存量业务表。
- **PR-3（核心规则引擎、端口抽象与纯单测）**：实现 9 类触发判定纯函数、`dedupKey` 生成、PII 摘要守卫与端口接口（无库单测先行）。
- **PR-4（调度服务、重试告警、HTTP 接口与真 PG 集成测试）**：显式依赖 `#53` CI PG 16 环境、`P-01` RBAC 与 `P-03` `AuditLogWriter` 合入，交付 `apps/api/src/notification/` 与 `scheduler.spec.ts`。
- **下游接入**：`#11`/`#64`/`#66`、`#13`/`#68`、`#15`/`#71`/`#73`、`#16`、`#18`/`#80` 仅通过向调度注册表注册只读 `Scanner` 接入，无需各自重造 Cron 与去重表。

### 9.2 回滚方案
- **Spec 与代码回滚**：模块完全收口于 `docs/specs/P-04-notification-scheduler.md` 与 `apps/api/src/notification/`，按单 PR `git revert` 即可卸载调度器与接口，零冻结路径影响；测试环境按规范执行冒烟校验（`/`、`/dashboard`、`/favicon.ico` 与 `X-Robots-Tag: noindex, nofollow`）。
- **调度降级与数据库回滚**：运行期可通过 `NotificationRuleConfig.enabled = false` 按项目或提醒类型秒级停用对应扫描器；4 张表均为纯增量表，回滚代码后保留空表零副作用。
