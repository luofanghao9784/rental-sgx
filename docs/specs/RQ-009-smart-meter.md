# RQ-009 智能电表规格说明

> - 需求编号：`RQ-009`（所属里程碑：`M1 交付（2026-12-15）` | 优先级：`P1`）
> - 关联 Issue：`#16`（主需求），联动决策台账 `#37`（智能电表供应商定稿和装表时间，暂定智房科技）
> - 协同底座：`P-01`（`docs/specs/P-01-internal-auth-rbac.md`，`#51`/`#84`）、`P-03`（`docs/specs/P-03-audit-log.md`，`#52`/`#85`）、`P-04`（`docs/specs/P-04-notification-scheduler.md`，`#23`）、`P-05`（`docs/specs/P-05-external-subject-auth.md`，`#22`/`#25`）、`X-3-6`（`docs/specs/X-3-6-test-infrastructure.md`，`#53`/`#86`）、`#81`/`#82`/`#83`
> - 被依赖：`#18`/`#77`/`#78`/`#80`（RQ-011 退租水电核对与结算）、`#21`（RQ-014 租客手机端查余额与充电费）
> - 依据：`AGENTS.md`、《时光序新系统-交接文档》RQ-009 / §1.3 / §4.2-12 / §4.2-17 / §4.3.3 / §7.2 / §8.3 / §10，及既有代码 `packages/domain-rules/src/{money,clock,rule-inheritance,masking,masked-placeholder}.ts`、`apps/web/src/prototype/{types,dataset}.ts`、`apps/api/prisma/schema.prisma`。

## 1. 背景与目标

### 1.1 背景
当前 M0 原型仅在房间数据模型中预留了 `meterReading: '0.00'` 展示字段（`apps/web/src/prototype/types.ts`），尚无先充值按读数扣费账户、电价三级配置、低余额三次提醒调度、余额归零自动断电与充值自动复电能力。根据交接文档 §8.3 与 `#37` 决策台账，智能电表供应商暂定智房科技、硬件尚未安装，原型与 M1 交付必须能在「无真实网关」时通过模拟桩与模拟读数跑通全流程；同时交接文档 §1.3 明确**不装智能水表**。

### 1.2 目标
1. **先充值按读数扣费闭环**：建立房间级智能电表账户、充值流水与按读数增量扣费账务逻辑，全程采用 `Decimal(14,2)`/`Decimal(14,4)` 与 `ROUND_HALF_UP`，严禁浮点。
2. **可配置电价与待采集占位**：落地 `电价 = 供电局价 + 0.1000 元/度`（默认加价可按 `PROJECT > BUILDING > ROOM` 三级继承覆写），供电局电价未采集前以 `NULL` 与「待采集」占位，不写死猜测值。
3. **低余额三次提醒与自动断电恢复**：联动 `P-04`（`#23`）实现余额 `< 20.00` 触发（`20.00` 不触发）最多 3 次提醒、余额归零（`<= 0.00`）自动断电、充值恢复正余额自动复电。
4. **网关留桩与强并发审计**：抽象 `SmartMeterGatewayPort` 与无真实网关模拟桩适配器 `SimulatedSmartMeterGatewayAdapter`，写操作强制 `Idempotency-Key >= 16`、`pg_advisory_xact_lock` + `version` CAS 与 `P-03` 同事务审计。

## 2. 范围与非目标

### 2.1 范围内（做）
- 房间智能电表主数据（`SmartMeter`）、三级电价与阈值规则（`MeterTariffRule`）、读数扣费流水（`MeterReadingRecord`）、充值流水（`MeterRechargeRecord`）、断电/复电指令记录（`MeterPowerCommand`）增量数据模型。
- 纯领域计算：电价三级继承解析、读数增量与电费扣减计算、低余额（`< 20.00`）与耗尽（`<= 0.00`）状态判定。
- 硬件网关端口 `SmartMeterGatewayPort` 扩展与模拟桩 `SimulatedSmartMeterGatewayAdapter`（支持无真实网关时模拟读数推进、断电、复电）。
- 管理端与租客端 HTTP 接口契约，对接 `P-01`/`P-05` 认证隔离、`P-03` 审计、`P-04` 三次提醒与断电调度。

### 2.2 范围外（不做）
- **明确不做智能水表**：交接文档 §1.3 与 `#16` 明确不装智能水表，本 Spec 与后续实现绝不建设智能水表网关、水表充值或水表远程断水。
- **不做真实硬件厂商直连**：暂定智房科技真实网关协议对接在 `#37` 正式定稿与装表后通过新增适配器实现，本阶段仅留端口抽象与模拟桩。
- **不做退租水电清算写操作与第三方支付渠道直连**：退租时水电结余/欠费清算归 `RQ-011`（`#18`/`#78`），第三方支付通道选型归 `P-05`/`#21`。
- **严禁引入不存在维度与改冻结路径**：严格「项目—楼栋—房间」（`PROJECT > BUILDING > ROOM`）三级，绝无门店（`storeId`）、城市（`cityId`）、多租户/公司（`tenantId`/`companyId`）列；不修改 `http-envelope.ts`、`prisma.service.ts`、`money.ts`、`masked-placeholder.ts`、`scripts/ci/**`、`.github/**` 等冻结路径。

## 3. 角色与权限矩阵

### 3.1 主体隔离与项目范围（对齐 `P-01`、`P-05`、`X-3-6`）
- 100% 复用 `P-01` 与 `P-05` 枚举：`ActorType = 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT' | 'SYSTEM'`、`InternalRoleCode = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER'`、`ExternalSubjectRoleCode = 'CLIENT_READONLY' | 'TENANT'`、`ProjectDataScope`。
- **认证 Guard 分流**：
  - 管理写/模拟桩接口挂载 `P-01` `InternalAuthGuard`（拒绝 `EXTERNAL_SUBJECT` 返 `401 AUTH_UNAUTHORIZED`）`-> RbacPermissionGuard -> ProjectScopeGuard`。
  - 共享只读接口挂载 `P-05` `SharedPropertyReadAuthGuard`（`INTERNAL_STAFF` 与 `CLIENT_READONLY` 按 `ProjectDataScope` 只读；`TENANT` 仅可查看本人有效在租房间电表，访他人房间返 `403 AUTH_FORBIDDEN`）。
  - 租客充值接口走 `P-05` `ExternalAuthGuard`（`@AllowExternalRoles('TENANT')`），强绑定 `actor.tenantProfileId` 与当前在租合同房间，替他人房间充值返 `403 AUTH_FORBIDDEN`。
- **防存在性泄露（`#84`）**：跨项目读写或探测 `EXISTING`/`MISSING` 的 `meterId`/`roomId` 统一返回 `403 AUTH_FORBIDDEN`（禁返 `404`），零写入。

### 3.2 角色 × 智能电表操作权限矩阵（接入 `P-01` 单一数据源）
单元格严格取 `允许`（`ALLOW`）/ `拒绝`（`DENY`）/ `待确认`（`PENDING`）；未拍板角色授权严禁硬编码或以 `skip`/`todo` 进测试：

| 操作域（`#16`） | 操作码（`operationCode`） | `LEASING` | `FINANCE` | `BUSINESS_MANAGER` | `REGIONAL_MANAGER` | `CLIENT_READONLY` | `TENANT`（`#22`） | 依据与越权要点 |
|---|---|---|---|---|---|---|---|---|
| 电表读数与余额只读 | `smart_meter:read` | 允许 | 允许 | 待确认 | 待确认 | 允许（只读） | 仅本人绑定房间 | `requiresProjectScope: true`；跨项目/跨租客 `403` |
| 电价与阈值三级配置 | `smart_meter:config` | 待确认 | 待确认 | 待确认 | 待确认 | 拒绝（`403`） | 拒绝（`401`） | `requiresProjectScope: true`；待拍板 |
| 电表预付费充值 | `smart_meter:recharge` | 待确认 | 允许 | 拒绝 | 拒绝 | 拒绝（`403`） | 仅本人房间允许 | `requiresProjectScope: true`；财务代充/租客自充，租赁是否代充待确认 |
| 远程断电/复电人工控制 | `smart_meter:power_control` | 待确认 | 拒绝 | 待确认 | 待确认 | 拒绝（`403`） | 拒绝（`401`） | `requiresProjectScope: true`；自动断复电由 `SYSTEM` 执行 |
| 模拟读数推进（测试/无网关） | `smart_meter:simulate_reading` | 待确认 | 拒绝 | 待确认 | 待确认 | 拒绝（`403`） | 拒绝（`401`） | `requiresProjectScope: true`；仅 `gatewayMode === 'SIMULATED_STUB'` 可用 |

## 4. 业务规则（金额、账期、时区、舍入、边界日期）

### 4.1 金额、电价计算与精度红线（`#16`、`#81`）
- 全模块禁用浮点运算与 JSON `number` 金额传输，全程调用 `@sgx/domain-rules/money`（`Decimal(14,2)` 金额、`Decimal(14,4)` 电价与比率、`ROUND_HALF_UP`）。
- **电价三级继承与计算**：
  - 复用 `packages/domain-rules/src/rule-inheritance.ts` 的 `resolveEffectiveRules`（`ScopeTier = 'PROJECT' | 'BUILDING' | 'ROOM'`，`ruleKey = 'smart_meter_tariff'`），按 `PROJECT > BUILDING > ROOM` 合并有效 `utilityBasePrice`、`markupPerKwh`、`lowBalanceThreshold`。
  - 有效电价公式：`effectiveUnitPrice = toRateStr(toDecimal(utilityBasePrice).plus(toDecimal(markupPerKwh)))`（默认 `markupPerKwh = '0.1000'` 元/度）。
  - **待采集占位约束**：当有效 `utilityBasePrice === null`（供电局电价未采集）时，数据库存 `NULL`，接口返回 `utilityBasePrice: null`、`effectiveUnitPrice: null` 及 `pendingCollectionFields: ['utilityBasePrice']`，界面展示「待采集」；若此时触发非零用量扣费，服务端拒绝按默认/猜测值算费并返回 `409 METER_UTILITY_PRICE_PENDING`。
- **先充值按读数扣费算例**：
  - 假设测试注入供电局电价 `'0.5000'` + 默认加价 `'0.1000'` = 有效电价 `'0.6000'` 元/度：
  - 读数增量 `deltaKwh = subDecimal(currReadingKwh, prevReadingKwh)`（若 `currReadingKwh < prevReadingKwh` 抛 `400 METER_READING_REGRESSION`；`deltaKwh === 0` 时扣费 `'0.00'` 不发负扣款）；
  - 本次扣费 `deductedAmount = toMoneyStr(toDecimal(deltaKwh).mul(toDecimal(effectiveUnitPrice)))`（`ROUND_HALF_UP`；如 `deltaKwh = '33.34'` × `'0.6000'` = `20.004 -> '20.00'`；`deltaKwh = '10.01'` × `'0.5500'` = `5.5055 -> '5.51'`）；
  - 扣费后余额 `balanceAfter = subMoney(balanceBefore, deductedAmount)`；充值后余额 `balanceAfter = addMoney(balanceBefore, rechargeAmount)`（充值金额须 `> 0.00`，否则返 `400 INVALID_AMOUNT`）。

### 4.2 低余额三次提醒、归零断电与充值恢复（联动 `P-04`）
- **阈值比较**：全程使用 `compareMoney(balanceYuan, threshold)`（默认 `threshold = '20.00'`）：
  - `balanceYuan = '19.99'` → `compareMoney('19.99', '20.00') < 0` **触发**低余额提醒；
  - `balanceYuan = '20.00'` → `compareMoney('20.00', '20.00') === 0` **不触发**低余额提醒。
- **三次提醒规则**：在 `0.00 < balanceYuan < 20.00` 期间，关联 `P-04` `MeterAlertEpisode`（`status = 'ACTIVE'`）最多发送 **3 次** `METER_LOW_BALANCE` 提醒（首次触发 + 未充值再提醒两次；同一 `Asia/Shanghai` 自然日同目标按 `P-04` `dedupKey` 幂等只发 1 次；第 2/3 次重发间隔可配，见 `TBD-METER-03`）。
- **归零自动断电**：当读数扣费后 `compareMoney(balanceYuan, '0.00') <= 0`（余额用完；负余额追缴/透支策略见 `TBD-METER-04`），系统置 `powerState` 目标为 `OFF`：同事务内生成 `METER_DEPLETED_POWER_OFF` 调度指令并调用 `SmartMeterGatewayPort.cutOffPower`，发送断电通知；若已是 `OFF` 则幂等跳过重复下发。
- **充值恢复供电与状态收敛**：充值成功且 `compareMoney(balanceAfter, '0.00') > 0` 时：
  1. 若 `powerState === 'OFF'`，自动调用 `SmartMeterGatewayPort.restorePower` 置为 `ON` 并发送复电通知；
  2. 若 `compareMoney(balanceAfter, '20.00') >= 0`，将活跃 `MeterAlertEpisode` 置为 `RESOLVED`，同时将 `P-04` 尚未送达的 `METER_LOW_BALANCE` 待重试任务转为 `CANCELLED`；
  3. 若 `0.00 < balanceAfter < 20.00`，仍恢复供电（`ON`），但保留低余额监控状态直至充至 `>= 20.00` 或达到 3 次上限。

### 4.3 时区、统一时钟与脱敏规则
- 禁止调用 `new Date()`/`Date.now()`，统一注入 `ClockPort`（测试固定业务时钟 **`2026-12-08`**、业务时区 **`Asia/Shanghai`** UTC+8）；数据库 `timestamptz` 按 UTC 存储，自然日窗口与日切严格对齐 `X-3-6` `DATE-07`。
- 展示租客/操作人姓名、手机号统一调用 `@sgx/domain-rules/masking`，写回经 `masked-placeholder.ts` 拦截；测试数据统一带「测试-勿用」前缀。

## 5. 数据模型与状态机

### 5.1 核心数据表（Prisma + PostgreSQL，严格三级归属）
遵循 `apps/api/prisma/schema.prisma` 红线：含 `projectId`/`buildingId`/`roomId`（绝无门店/城市/租户列）；金额 `@db.Decimal(14,2)`、电价/读数 `@db.Decimal(14,4)`；并发主表带 `version Int @default(0)`；`MeterAlertEpisode` 直接复用 `P-04` 定义。

| 模型 / 表名 | 核心字段与索引约束 | 用途与红线 |
|---|---|---|
| `SmartMeter` (`smart_meters`) | `id` (UUID PK), `projectId` (UUID), `buildingId` (UUID), `roomId` (UUID `UNIQUE`), `meterNo` (String `UNIQUE`), `vendorCode` (`'ZHIFANG_TECH' \| 'SIMULATED'`), `gatewayMode` (`'SIMULATED_STUB' \| 'REAL_GATEWAY'`), `balanceYuan` (`Decimal(14,2) @default(0.00)`), `lastReadingKwh` (`Decimal(14,4) @default(0.0000)`), `lastReadAt?` (`Timestamptz(6)`), `powerState` (`'ON' \| 'OFF'`, 默认 `'ON'`), `status` (`'ACTIVE' \| 'MAINTENANCE' \| 'DECOMMISSIONED'`), `version` (`Int @default(0)`), `createdAt`, `updatedAt`; `@@index([projectId, powerState])` | 房间智能电表主表；`roomId` 唯一绑定当前活跃表；`balanceYuan` 受锁与 CAS 保护 |
| `MeterTariffRule` (`meter_tariff_rules`) | `id` (UUID PK), `projectId` (UUID), `scopeType` (`'PROJECT' \| 'BUILDING' \| 'ROOM'`), `scopeId` (UUID), `utilityBasePrice` (`Decimal(14,4)?`), `markupPerKwh` (`Decimal(14,4)?`), `lowBalanceThreshold` (`Decimal(14,2)?`), `version` (`Int @default(0)`), `updatedBy` (UUID), `createdAt`, `updatedAt`; `@@unique([projectId, scopeType, scopeId])` | 三级电价与低余额阈值规则表；`utilityBasePrice` 待采集存 `NULL`；DB `CHECK` 约束非空值 `> 0`（`markupPerKwh >= 0`） |
| `MeterReadingRecord` (`meter_reading_records`) | `id` (UUID PK), `projectId` (UUID), `roomId` (UUID), `meterId` (FK -> `SmartMeter.id`), `prevReadingKwh` (`Decimal(14,4)`), `currReadingKwh` (`Decimal(14,4)`), `deltaKwh` (`Decimal(14,4)`), `effectiveUnitPrice` (`Decimal(14,4)`), `deductedAmount` (`Decimal(14,2)`), `balanceBefore` (`Decimal(14,2)`), `balanceAfter` (`Decimal(14,2)`), `source` (`'GATEWAY_SYNC' \| 'SIMULATED_STUB'`), `idempotencyKey` (`String`), `readAt` (`Timestamptz(6)`); `@@unique([meterId, idempotencyKey])`, `@@index([meterId, readAt(Desc)])` | 只追加读数与扣费流水；`idempotencyKey` 防重放重复扣费 |
| `MeterRechargeRecord` (`meter_recharge_records`) | `id` (UUID PK), `projectId` (UUID), `roomId` (UUID), `meterId` (FK -> `SmartMeter.id`), `tenantProfileId?` (UUID), `amount` (`Decimal(14,2)`), `balanceBefore` (`Decimal(14,2)`), `balanceAfter` (`Decimal(14,2)`), `channel` (`String`), `idempotencyKey` (`String`), `operatorType` (`ActorType`), `operatorId` (`String`), `rechargedAt` (`Timestamptz(6)`); `@@unique([meterId, idempotencyKey])`, `@@index([meterId, rechargedAt(Desc)])` | 只追加预付费充值流水；同事务写入 `P-03` 审计 |
| `MeterPowerCommand` (`meter_power_commands`) | `id` (UUID PK), `projectId` (UUID), `meterId` (FK -> `SmartMeter.id`), `commandType` (`'CUT_OFF' \| 'RESTORE'`), `triggerReason` (`'BALANCE_DEPLETED' \| 'RECHARGED' \| 'MANUAL'`), `gatewayMode` (`'SIMULATED_STUB' \| 'REAL_GATEWAY'`), `status` (`'SUCCEEDED' \| 'FAILED'`), `idempotencyKey` (`String`), `errorCode?` (`String`), `executedAt` (`Timestamptz(6)`); `@@unique([meterId, idempotencyKey])` | 断电/复电网关控制流水；失败不静默，联动 `P-04` 告警 |

### 5.2 并发写事务模式与状态机
- **并发锁与 CAS 铁律（`#83`）**：充值、读数扣费、电价配置、断电/复电控制必须在同一 `prisma.$transaction` 内：① 校验权限与 `Idempotency-Key >= 16`；② 执行 `SELECT pg_advisory_xact_lock(hashtext('smart_meter'), hashtext($meterId))`（规则写锁 `'meter_tariff'` + `projectId`）；③ 锁内查幂等流水（同键同载荷返回原结果，异载荷返 `409 CONFLICT`）；④ 校验 `expectedVersion` CAS（不匹配返 `409 VERSION_CONFLICT`）；⑤ 更新 `SmartMeter`（`version += 1`）并追加流水，同事务调用 `P-03` `AuditLogWriter.record(tx, event)`（充值正 `deltaAmount`、扣费负 `deltaAmount`、控电/改价按规范传 `money`）。
- **供电与提醒状态机**：
  - 供电态：`ON` ──(`balance <= 0.00` 或人工断电)──▶ `OFF` ──(充值至 `balance > 0.00` 或人工复电)──▶ `ON`。
  - 提醒周期（复用 `P-04` `MeterAlertEpisode`）：`IDLE` ──(`0.00 < balance < 20.00`)──▶ `ACTIVE(count: 1..3)` ──(充值至 `>= 20.00` 或退租关户)──▶ `RESOLVED`。

## 6. 接口契约

### 6.1 硬件网关端口与模拟桩契约（对齐 `P-04` §6.1）
扩展 `P-04` `SmartMeterGatewayPort`，以依赖注入切换模拟桩与未来真实智房科技适配器：
```ts
export interface SmartMeterGatewayPort {
  readMeter(meterId: string): Promise<{
    meterId: string;
    readingKwh: string;        // Decimal(14,4) 字符串
    balanceYuan: string;       // Decimal(14,2) 字符串（实时或本地账本投影）
    powerState: 'ON' | 'OFF';
    readAtUtc: string;
    source: 'GATEWAY_SYNC' | 'SIMULATED_STUB';
  }>;
  cutOffPower(input: { meterId: string; reason: 'BALANCE_DEPLETED' | 'MANUAL'; idempotencyKey: string }): Promise<{ powerState: 'OFF' }>;
  restorePower(input: { meterId: string; reason: 'RECHARGED' | 'MANUAL'; idempotencyKey: string }): Promise<{ powerState: 'ON' }>;
}
```
- **模拟桩 `SimulatedSmartMeterGatewayAdapter`**：无真实网关时直接维护可确定推进的模拟读数与通断电状态，供 `#16`/`#23` 全流程测试与演示环境使用；当 `gatewayMode === 'REAL_GATEWAY'` 但厂商适配尚未上线时抛出 `501 METER_GATEWAY_NOT_IMPLEMENTED`。

### 6.2 HTTP 接口清单与统一错误码
全部接口复用冻结 `apps/api/src/common/http-envelope.ts`，写接口强制 `Idempotency-Key >= 16` 并标注 `P-03` `@RequireAudit(...)`（需在 `P-03` `REQUIRED_AUDITED_ACTIONS` 增补 `smart_meter:*` 动作码与 `'SMART_METER'` 资源类型）：

| 方法与路径 | 鉴权与前置要求 | 请求体 / 查询（Zod 校验） | 成功响应 `data` |
|---|---|---|---|
| `GET /api/v1/rooms/:roomId/smart-meter` | `SharedPropertyReadAuthGuard` + `smart_meter:read`（`TENANT` 仅本人房） | 路径 `roomId` | `200`: `{ meterId, meterNo, gatewayMode, balanceYuan, lastReadingKwh, powerState, effectiveUnitPrice, utilityBasePrice, markupPerKwh, pendingCollectionFields }` |
| `PUT /api/v1/projects/:projectId/meter-tariff-rules` | `InternalAuthGuard` + `smart_meter:config` + `ProjectScopeGuard` + `Idempotency-Key >= 16` + 锁/CAS + `@RequireAudit('smart_meter:tariff_update')` | `{ scopeType, scopeId, utilityBasePrice?, markupPerKwh?, lowBalanceThreshold?, expectedVersion }` | `200`: 更新后规则与合并有效电价摘要 + `version` |
| `POST /api/v1/smart-meters/:meterId/recharges` | `InternalAuthGuard`（`smart_meter:recharge`）或 `ExternalAuthGuard`（`TENANT` 本人房）+ `Idempotency-Key >= 16` + 锁/CAS + `@RequireAudit('smart_meter:recharge')` | `{ amount, channel, expectedVersion }` | `201`: `{ rechargeId, balanceBefore, balanceAfter, powerRestored, powerState, version }` |
| `POST /api/v1/smart-meters/:meterId/simulate-reading` | `InternalAuthGuard` + `smart_meter:simulate_reading` + `ProjectScopeGuard` + `Idempotency-Key >= 16` + 锁/CAS + `@RequireAudit('smart_meter:reading_deduct')` | `{ currReadingKwh, expectedVersion }`（仅 `SIMULATED_STUB`） | `200`: `{ readingId, deltaKwh, deductedAmount, balanceAfter, triggeredLowBalance, triggeredPowerOff, powerState, version }` |
| `POST /api/v1/smart-meters/:meterId/power-control` | `InternalAuthGuard` + `smart_meter:power_control` + `ProjectScopeGuard` + `Idempotency-Key >= 16` + 锁/CAS + `@RequireAudit(['meter:power_off', 'meter:power_restore'])` | `{ action: 'CUT_OFF' \| 'RESTORE', reason, expectedVersion }` | `200`: `{ commandId, powerState, version }` |

- **错误码清单**：复用 `401 AUTH_UNAUTHORIZED`/`AUTH_TOKEN_EXPIRED`/`AUTH_SESSION_REVOKED`、`403 AUTH_FORBIDDEN`（跨项目/跨租客 `EXISTING`/`MISSING` 同构 `403`）、`400 IDEMPOTENCY_KEY_REQUIRED`/`IDEMPOTENCY_KEY_TOO_SHORT`/`INVALID_AMOUNT`、`409 VERSION_CONFLICT`/`CONFLICT`、`500 AUDIT_WRITE_FAILED`；新增 `400 METER_READING_REGRESSION`（新读数低于上次读数）、`409 METER_UTILITY_PRICE_PENDING`（供电局电价未采集拒绝非零算费）、`409 METER_STUB_MODE_REQUIRED`（非模拟桩模式禁调模拟读数）、`404 METER_NOT_FOUND`（仅限已授权上下文确认缺失）、`501 METER_GATEWAY_NOT_IMPLEMENTED`。

## 7. 验收标准

以下条款逐条对应 `#16` 与 `#37`，在固定业务时钟 `2026-12-08`（`Asia/Shanghai`）、PostgreSQL 16 真库、无真实网关模拟桩与「测试-勿用」前缀假数据下验证，严禁 `skip`/`todo`/`expect.soft`：

- [ ] **AC-1 先充值按读数扣费与 Decimal 精度（`#16`）**：注入测试供电局电价 `'0.5000'` + 默认加价 `'0.1000'` = `'0.6000'` 元/度；充值 `'100.00'` 后按模拟读数增量扣费，消费金额全流程 `Decimal(14,2)`、`ROUND_HALF_UP`，无浮点误差；新读数低于旧读数返回 `400 METER_READING_REGRESSION`；供电局电价未采集（`NULL`）时返回 `pendingCollectionFields: ['utilityBasePrice']` 且拒绝非零算费（`409 METER_UTILITY_PRICE_PENDING`）。
- [ ] **AC-2 低余额三次提醒、归零断电与充值恢复（`#16`/`#23`）**：余额 `'20.00'` 不触发提醒；扣费后 `'19.99'` 触发第 1 次 `METER_LOW_BALANCE`，未充值在后续窗口再触发 2 次（共 3 次即止）；扣费至 `<= '0.00'` 调用 `SmartMeterGatewayPort.cutOffPower` 置 `powerState = 'OFF'`；充值后恢复正余额自动调用 `restorePower` 置 `ON`，充至 `>= '20.00'` 后 `MeterAlertEpisode` 置 `RESOLVED` 并取消未完成低余额重试。
- [ ] **AC-3 无真实网关全流程贯通与水表明确不做（`#16`/`#37`）**：不依赖智房科技真实硬件，通过 `SimulatedSmartMeterGatewayAdapter` 跑通「电价配置 → 充值 → 模拟读数扣费 → 低余额三次提醒 → 归零断电 → 充值复电」全链路；代码与 Schema 不包含智能水表模型或接口。
- [ ] **AC-4 并发锁、幂等、权限隔离与审计闭环（`#83`/`#84`/`#85`）**：所有写接口缺/短 `Idempotency-Key` 返回 `400`，同键重放幂等、异载荷返 `409 CONFLICT`；并发扣费/充值受 `pg_advisory_xact_lock` + `version` CAS 保护（冲突返 `409 VERSION_CONFLICT`）；跨项目与跨租客探测返回同构 `403 AUTH_FORBIDDEN`；每次充值、扣费、改价、断复电同事务写入 `P-03` 审计；核心计费与状态判定模块变异测试分数 `>= 80%`。

| 测试层级 | 建议路径 | 核心覆盖点 |
|---|---|---|
| 单元测试 + 属性测试 | `packages/domain-rules/test/smart-meter.spec.ts` | 三级电价继承（`PROJECT > BUILDING > ROOM`）、`Decimal` `ROUND_HALF_UP`、`< 20.00` / `20.00` / `<= 0.00` 边界、电量与余额守恒属性（固定 `seed`） |
| 真 PG 集成测试 | `apps/api/test/smart-meter/smart-meter.integration.spec.ts` | 模拟桩全流程、三次提醒与状态收敛、并发锁 + CAS、幂等重放、跨项目/跨租客 `403`、同事务 `P-03` 审计 |
| 契约测试 | `apps/api/test/smart-meter/smart-meter-contract.spec.ts` | Zod 入参/出参、十进制字符串金额、待采集占位及统一响应信封 |

## 8. 待确认项

以下未拍板项在负责人确认前保持「待确认」，严禁写成硬编码断言或业务写死逻辑：

| 编号 | 待确认项 | 关联 Issue | 确认前兜底约束 |
|---|---|---|---|
| `TBD-METER-01` | 智能电表供应商最终定稿（暂定智房科技）、装表时间排期及选型确认（须支持先充值与远程断电） | `#16`/`#37` | 抽象 `SmartMeterGatewayPort`，M1 全流程经 `SimulatedSmartMeterGatewayAdapter` 验证 |
| `TBD-METER-02` | 供电局电价基准数值采集及各项目/楼栋/房间加价调整规则（当前默认 `+0.10 元/度`） | `#16` | `utilityBasePrice` 存 `NULL` 并显式标「待采集」，`markupPerKwh` 默认 `'0.1000'` 可按三级规则覆写 |
| `TBD-METER-03` | 低余额 `< 20.00` 第 2 次、第 3 次提醒的精确重发间隔与送达渠道（站内/短信/微信） | `#16`/`#23` | 复用 `P-04` `MeterAlertEpisode` 计数上限 3 次与同自然日去重，间隔通过 `NotificationRuleConfig` 配置 |
| `TBD-METER-04` | 余额耗尽产生负余额（`< 0.00`）时的欠费追缴、自动抵扣与夜间免断电保护策略 | `#16`/`#23` | 暂按 `<= 0.00` 触发断电桩并记录实际 `balanceAfter`（联动 `P-04` `TBD-NOTIF-04`） |
| `TBD-METER-05` | 真实电表读数采集精度（2 位 vs 4 位小数）、自动抄表周期及硬件离线重试告警策略 | `#16` | 存储预留 `Decimal(14,4)`，同步频率可配，不硬编码轮询周期 |
| `TBD-METER-06` | `smart_meter:config`、`smart_meter:power_control`、`smart_meter:simulate_reading` 与 `LEASING` 代充在 `P-01` 矩阵的角色授权，以及租客端充电费是否复用 `#25` 线上免审开关 | `#16`/`#51`/`#25` | `P-01` 矩阵相关单元格维持 `PENDING`，租客线上支付渠道与免审开关通过配置注入 |

## 9. 影响面与回滚方案

### 9.1 影响面与单 PR 拆分计划
严格遵守「一个 PR 只做一件事、迁移/权限/金额/并发不混提、有效改动 ≤ 400 行」：
- **PR-1（本 Spec，纯文档）**：仅新增 `docs/specs/RQ-009-smart-meter.md`，零代码影响。
- **PR-2（纯领域规则与属性测试）**：新增 `packages/domain-rules/src/smart-meter.ts`（三级电价合并、扣费与阈值判定）及单测/属性测试（不改冻结 `money.ts`）。
- **PR-3（纯数据库迁移）**：新增 `smart_meters`、`meter_tariff_rules`、`meter_reading_records`、`meter_recharge_records`、`meter_power_commands` 5 张增量表（不改存量表）。
- **PR-4（网关模拟桩、充值/读数/控电 API 与真 PG 集成测试）**：实现 `SimulatedSmartMeterGatewayAdapter`、`apps/api/src/smart-meter/` 与 `smart-meter.integration.spec.ts`（依赖 `P-01`/`P-03`/`P-05`/`#53`）。
- **PR-5（`P-04` 调度接入与前端/租客端联调）**：注册低余额三次提醒与断电 Scanner，接入原型模块三真实 API（并同步更新前端测试选择器）。
- **下游消费**：`#18`/`#80` 退租清算直接读取 `SmartMeter.balanceYuan` 与 `lastReadingKwh`；`#21` 租客端直接消费 `/rooms/:roomId/smart-meter` 与 `/recharges` 接口。

### 9.2 回滚方案
- **Spec 与代码回滚**：纯文档与按 PR 拆分的领域/接口模块均独立收口，按单 PR `git revert` 即可卸载，零冻结路径影响；5 张新增表均为纯增量表，回滚代码后保留空表无副作用。
- **运行降级**：若真实网关异常或未就绪，通过配置将 `gatewayMode` 保持为 `SIMULATED_STUB` 并禁用 `P-04` 自动断电调度即可秒级降级，不影响签约、账单与房源主链路。
