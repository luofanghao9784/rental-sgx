# RQ-011 退租结算与四级审批规格说明

> - 需求编号：`RQ-011`（所属里程碑：`M1 交付（2026-12-15）` | 优先级：`P0`）
> - 关联 Issue：`#18`（父追踪），子项 `#77`（退租申请与验房）、`#78`（结算算法与四类扣款）、`#79`（四级审批链）、`#80`（退款执行、提醒与余额转用）；联动决策台账 `#27`、`#31`、`#32`。
> - 协同底座与上下游：`P-01`（`docs/specs/P-01-internal-auth-rbac.md`，`#51`/`#84`）、`P-02`（`docs/specs/P-02-file-storage.md`，`#50`）、`P-03`（`docs/specs/P-03-audit-log.md`，`#52`/`#85`）、`P-04`（`docs/specs/P-04-notification-scheduler.md`，`#23`）、`P-05`（`#22`）、`X-3-6`（`docs/specs/X-3-6-test-infrastructure.md`，`#53`/`#86`）、`#81`/`#82`/`#83`、`RQ-002`（`#57`）、`RQ-004`（`#11`/`#61`/`#63`/`#65`/`#66`）、`RQ-006`（`#13`/`#67`/`#70`）、`RQ-008`（`#15`/`#71`/`#73`）、`RQ-009`（`#16`）。
> - 依据：`AGENTS.md`、《时光序新系统-交接文档》RQ-011 / §4.1 / §4.2 / §6.2 / §6.3 / §7.1 / §7.2，及 `packages/domain-rules/src/{money,clock,overdue-fee,masking,masked-placeholder}.ts`。

## 1. 背景与目标

### 1.1 背景
M0 原型仅以静态数据演示退租算例与四级审批视图，缺少退租验房与重新验房版本留痕、四类扣款与电费余额联动结算、固定四级审批链与驳回回退、7 天退款防重、换房余额转用分科目记账，以及完成后单向释放房态与终止合同的事务闭环。

### 1.2 目标
1. **退租申请与验房（`#77`）**：支持退租申请提前量校验、验房抄表与按入住交接单逐项核对损坏、重新验房保留旧版本且审批开始后锁定。
2. **结算算法与四类扣款（`#78`）**：落地欠费、逾期违约金、5 元/㎡ 清洁费、损坏赔付四类扣款与电费余额随押金退；明确「不满一月按一月算」与「房屋问题按天退」互不套用；换房服务费恒 `0.00`（`#27`）。
3. **固定四级审批链（`#79`）**：固化 `LEASING → BUSINESS_MANAGER → REGIONAL_MANAGER → FINANCE` 顺序审批、非当前节点 `403 APPROVAL_NOT_CURRENT_NODE`、驳回留痕与未审完禁退款。
4. **退款执行、提醒与余额转用（`#80`）**：验房完 7 天内退回原账户（接入 `#23` 提醒）、防重复退款、换房余额转用与实际收款分记、单向触发 `#11` 房态「退租 → 再次可租」与 `#70` 合同终止。

## 2. 范围与非目标

### 2.1 范围内（做）
- 退租申请接入（消费 `#66` `CheckoutTriggerRecord`）、验房与重新验房版本管理（`#77`）。
- 押金结算与四类扣款算法、超额应补（+5 天截止）、电费余额联动、换房余额转用 A/B 类分记（`#78`/`#80`）。
- 固定四级审批链、驳回记录、全链路 `P-03` 审计留痕（`#79`）。
- 退款执行与幂等防护、对接 `P-04` 7 天退款与 5 日补足提醒投影、单向调用 `RQ-004` 释放房态及 `RQ-006` 终止合同（`#80`）。

### 2.2 非目标（不做）
- **不做前置触发与目标选房**：不重复实现提前退租触发（`#66`）、换房目标房间选择（`#65`）或通用审批引擎重构。
- **不反向依赖**：单向消费 `#11` 房态核心与 `#13` 合同生命周期，不反向要求 `#11` 依赖 `#18`。
- **不自建底座**：不重造 `P-01` RBAC、`P-02` 文件存储（仅存 `CHECKOUT_INSPECTION_PHOTO` `fileId`）、`P-03` 审计或 `P-04` 调度框架；不引入门店/城市/租户列；不修改冻结路径。

## 3. 角色与权限矩阵

### 3.1 主体边界与项目数据范围（对齐 `P-01`、`P-05`、`#84`）
- 内部角色：`InternalRoleCode = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER'`；外部主体：`CLIENT_READONLY`（仅只读）、`TENANT`（仅通过 `#22` 查本人退租单，访他人或写操作返 `403 AUTH_FORBIDDEN`）。
- 管理写接口走 `SharedStaffAndEntrustAuthGuard -> RbacPermissionGuard -> ProjectScopeGuard`，服务端沿 `ROOM -> BUILDING -> PROJECT` 反查 `projectId`，跨项目探测（含 `MISSING` 资源）统一返 `403 AUTH_FORBIDDEN`（禁返 `404`），零写入。

### 3.2 角色 × 退租结算操作权限矩阵（与 `P-01` §3.3 单一数据源对齐）

| 子项与操作域 | 操作码（`operationCode`） | `LEASING` 租赁负责人 | `FINANCE` 财务 | `BUSINESS_MANAGER` 业务经理 | `REGIONAL_MANAGER` 分管/区域经理 | `CLIENT_READONLY` 委托方 | `TENANT` 租客 | 依据与越权要点 |
|---|---|---|---|---|---|---|---|---|
| 退租与结算详情只读（`#77`–`#80`） | `checkout:read` | 允许 | 允许 | 允许 | 允许 | 拒绝（待确认） | 仅本人允许，余 `403` | `#78` 委托方返 `AUTH_FORBIDDEN`；跨项目 `403` |
| 退租验房与重新验房（`#77`） | `checkout:inspect` | 允许 | 拒绝 | 拒绝 | 拒绝 | 拒绝 | 拒绝 | `P-01` §3.3、`#77`；非租赁负责人 `403` |
| 退租结算试算与确认（`#78`） | `checkout:settle` | 允许 | 允许 | 待确认 | 待确认 | 拒绝 | 拒绝 | `#78`；待确认项严禁 `skip` |
| 四级审批节点 1（`#79`） | `checkout:approve:node1` | 允许 | 拒绝 | 拒绝 | 拒绝 | 拒绝 | 拒绝 | 非当前节点 `403 APPROVAL_NOT_CURRENT_NODE` |
| 四级审批节点 2（`#79`） | `checkout:approve:node2` | 拒绝 | 拒绝 | 允许 | 拒绝 | 拒绝 | 拒绝 | 同上 |
| 四级审批节点 3（`#79`） | `checkout:approve:node3` | 拒绝 | 拒绝 | 拒绝 | 允许 | 拒绝 | 拒绝 | 同上 |
| 四级审批节点 4（`#79`） | `checkout:approve:node4` | 拒绝 | 允许 | 拒绝 | 拒绝 | 拒绝 | 拒绝 | 同上 |
| 退款执行与换房余额转用（`#80`） | `checkout:refund` | 拒绝 | 允许 | 拒绝 | 拒绝 | 拒绝 | 拒绝 | `P-01` §3.3、`#80`；仅财务 |

## 4. 业务规则（金额、账期、时区、舍入、边界日期）

### 4.1 金额精度、四类扣款与结算算例（`#78`、`#27`、`#31`、`#32`）
- 全程使用 `@sgx/domain-rules/money` 的 `Decimal(14,2)`、比率 `Decimal(14,4)` 与 `ROUND_HALF_UP`，严禁浮点。
- **四类扣款**：① 欠缴房租/费用（来自 `RQ-008` 未结应收）；② 逾期违约金（按月租日 `2%` = `0.0200` `Decimal(14,4)`）；③ 清洁费（`roomArea × 5.00` 元/㎡，读取配置单价）；④ 设施损坏赔付（按入住交接单 `MoveInHandoverItem` 与设施设备清单样稿 `#31` G-024 核损，UI 标「样稿」）。
- **换房服务费恒 `0.00`（`#27`）**：开关 `exchangeServiceFeeEnabled` 默认 `false`，传入 `> 0.00` 返 `400 EXCHANGE_FEE_MUST_BE_ZERO`。
- **电费余额联动（`#16`、`#80`）**：验房最后读数同步结算电费后，剩余正余额随押金一并退还；电费余额为负时处理标「待确认」（确认前按 `0.00` 计入应退并单独挂应收）。
- **标准算例（`#18` / `#78`）**：`测试-勿用·算例房间 15-01-03`（`测试-勿用·退租单-01`）：押金 `1000.00` − 损坏赔付 `200.00` − 清洁费 `375.00`（`75.00 ㎡ × 5.00`）= 扣款合计 `575.00`；+ 电费余额 `85.50` → **应退 `510.50`**；退款截止日 = 验房 `2026-12-09` + 7 天 = **`2026-12-16`**。
- **扣款超押金**：`扣款合计 > 押金` 时，`应补金额 = 扣款合计 - 押金`（电费正余额可先冲抵或单列按 `0.00` 应退），补足截止日 = `addDaysIso(settledConfirmDate, 5)`。
- **两条独立规则澄清（`#18`、`#78`）**：规则 A「不满一月按一月算」**只用于账期计费**（`#71`）；规则 B「房间问题提前退租按天退」**只用于退款**（按剩余天数 `实收 × (D−d)/D`，`D` 为账期总天数、`d` 为已住天数；剩余 `0` 天为 `0.00`，剩余等于 `D` 为全额），互不套用。Q-08（`#32`）具体金额标「待确认」，测试只断言「按天」不按整月。租客自身原因提前退租：已交未住房租与押金均不退。
- **换房余额转用分记（`#80`）**：`测试-勿用·退租单-02`（押金 `1000.00` + 未住房租 `3600.00` = `4600.00`，服务费 `0.00`）转入新合同时，押金转用与房租转用分科目建模；余额转用 `4600.00` 记 **A 类**，实际收款 `0.00` 记 **B 类**，两类可分别统计；转用额 `>` 新合同应收则多退、`<` 则少补，一次结清。

### 4.2 时区、时钟与边界日期（`X-3-6`）
- 禁止 `new Date()` / `Date.now()`，统一注入 `ClockPort`（默认固定业务日期 `2026-12-08`，业务时区 `Asia/Shanghai` UTC+8）；数据库 `timestamptz` 存 UTC，自然日按 `Asia/Shanghai` 切分。
- 退款截止日 = `addDaysIso(inspectedDate, 7)`（验房完成日 + 7 天）；在租扣款补足提醒接入 `P-04` `#23`（`DEPOSIT_REFUND_DUE` / `DEPOSIT_REPLENISH_DUE`）。

## 5. 数据模型与状态机

### 5.1 核心数据表（Prisma + PostgreSQL，严格三级归属）
遵循 `projectId` 三级归属（无门店/城市/租户列）、金额 `@db.Decimal(14,2)`、电表读数 `@db.Decimal(14,2)`、比率 `@db.Decimal(14,4)`、并发表带 `version Int @default(0)`、附件仅存 `P-02` `fileId`：

| 模型 / 表名 | 核心字段与索引约束 | 说明 |
|---|---|---|
| `CheckoutOrder` (`checkout_orders`) | `id` (UUID PK), `checkoutNo` (UNIQUE), `projectId` (UUID), `roomId` (UUID), `contractId` (UUID UNIQUE), `triggerRecordId?` (UUID), `checkoutType` (`NORMAL \| EARLY_TENANT \| EARLY_HOUSE_ISSUE \| EXCHANGE`), `applyDate` (`Date`), `expectedDate` (`Date`), `noticeDays` (`Int`), `earlyTermination` (`Boolean`), `amountPendingConfirm` (`Boolean`), `status` (`APPLIED \| INSPECTED \| SETTLED \| IN_APPROVAL \| APPROVED \| REJECTED \| REFUNDED \| CLOSED`), `currentApprovalNode` (`Int?`, 1..4), `currentInspectionId?` (UUID), `refundDeadline?` (`Date`), `replenishDeadline?` (`Date`), `version` (`Int @default(0)`), `createdAt`, `updatedAt`; `@@index([projectId, status])` | 退租单主表；1 合同至多 1 条有效退租单；含 `version` CAS |
| `CheckoutInspection` (`checkout_inspections`) | `id` (UUID PK), `projectId` (UUID), `checkoutId` (FK), `inspectionVersion` (`Int`), `inspectedDate` (`Date`), `meterReading` (`Decimal(14,2)`), `isLatest` (`Boolean`), `reinspectReason?`, `inspectorId` (UUID), `inspectorNameMasked`, `confirmedAt` (`Timestamptz(6)`), `idempotencyKey`; `@@unique([checkoutId, inspectionVersion])`, `@@unique([checkoutId, idempotencyKey])` | `#77` 验房记录与重新验房版本表；保留历史版本，结算取 `isLatest = true` |
| `CheckoutInspectionItem` (`checkout_inspection_items`) | `id` (UUID PK), `inspectionId` (FK), `handoverItemId?` (UUID), `itemName`, `isIntact` (`Boolean`), `damageAmount` (`Decimal(14,2)`), `evidenceFileId?` (UUID UNIQUE), `remark?` | `#77` 清单逐项核对与损坏明细（`evidenceFileId` 经 `P-02` `assertAndBindFile('CHECKOUT_INSPECTION_PHOTO')`） |
| `CheckoutSettlement` (`checkout_settlements`) | `id` (UUID PK), `projectId` (UUID), `checkoutId` (UUID UNIQUE), `inspectionVersion` (`Int`), `depositAmount` (`Decimal(14,2)`), `unpaidRentFee` (`Decimal(14,2)`), `overdueFee` (`Decimal(14,2)`), `cleaningFee` (`Decimal(14,2)`), `damageFee` (`Decimal(14,2)`), `exchangeServiceFee` (`Decimal(14,2) @default(0.00)`), `deductionTotal` (`Decimal(14,2)`), `electricBalance` (`Decimal(14,2)`), `unearnedRentRefund` (`Decimal(14,2)`), `refundableAmount` (`Decimal(14,2)`), `supplementAmount` (`Decimal(14,2)`), `version` (`Int @default(0)`) | `#78` 结算快照表；DB `CHECK(exchange_service_fee = 0)`（开关未开前） |
| `CheckoutApprovalNode` (`checkout_approval_nodes`) | `id` (UUID PK), `projectId` (UUID), `checkoutId` (FK), `nodeOrder` (`Int`, 1..4), `roleCode` (`LEASING \| BUSINESS_MANAGER \| REGIONAL_MANAGER \| FINANCE`), `status` (`PENDING \| APPROVED \| REJECTED`), `actorId?` (UUID), `actorNameMasked?`, `comment?`, `actedAt?` (`Timestamptz(6)`), `version` (`Int @default(0)`); `@@unique([checkoutId, nodeOrder])` | `#79` 固定四级审批节点状态表 |
| `CheckoutApprovalLog` (`checkout_approval_logs`) | `id` (UUID PK), `projectId` (UUID), `checkoutId` (FK), `nodeOrder` (`Int`), `action` (`APPROVE \| REJECT \| RESUBMIT`), `actorId` (UUID), `actorNameMasked`, `comment`, `idempotencyKey`, `occurredAt` (`Timestamptz(6)`); `@@unique([checkoutId, idempotencyKey])` | `#79` 只追加审批与驳回留痕流水表 |
| `CheckoutRefundRecord` (`checkout_refund_records`) | `id` (UUID PK), `projectId` (UUID), `checkoutId` (UUID UNIQUE), `refundMode` (`ORIGINAL_ACCOUNT \| EXCHANGE_TRANSFER`), `refundAmount` (`Decimal(14,2)`), `transferDepositAmount` (`Decimal(14,2)`), `transferRentAmount` (`Decimal(14,2)`), `actualCollectAmount` (`Decimal(14,2)`), `originalAccountSnapshot`, `operatorId` (UUID), `operatorNameMasked`, `refundedAt` (`Timestamptz(6)`), `idempotencyKey` (UNIQUE) | `#80` 退款与换房转用记录；`checkoutId` UNIQUE + 幂等键防二次退款；A/B 类分科目落账 |

### 5.2 状态机与并发事务锁
```text
APPLIED ──(验房)──▶ INSPECTED ⇄ (重新验房, 仅审批前)
                        │
                  (生成结算并提交审批)
                        ▼
                   IN_APPROVAL (node 1→2→3→4) ──(驳回)──▶ REJECTED (回退待确认, 暂回上一节点)
                        │
                  (node 4 通过)
                        ▼
                    APPROVED ──(财务退款/换房结清)──▶ REFUNDED / CLOSED
                                                      └─ 单向触发 #11 COMPLETE_CHECKOUT (房态回 AVAILABLE) + #70 合同 TERMINATED
```
- **事务锁与 CAS**：所有写操作在单 `prisma.$transaction` 内获取 `SELECT pg_advisory_xact_lock(hashtext('checkout'), hashtext($checkoutId))`（涉及房态与合同终结时按字典序先锁 `'room'` 再锁 `'checkout'` 防死锁），校验 `expectedVersion` CAS（冲突返 `409 VERSION_CONFLICT`）与 `Idempotency-Key >= 16`，同事务写 `P-03` `AuditLogWriter.record(tx, event)`。

## 6. 接口契约

### 6.1 核心 HTTP 接口（全部复用 `http-envelope.ts`，金额十进制字符串，写接口强制 `Idempotency-Key >= 16` + `@RequireAudit`）

| 子项 | 方法与路径 | 鉴权与前置要求 | 请求体（Zod 校验） | 成功响应与关键动作 |
|---|---|---|---|---|
| `#77` | `POST /api/v1/contracts/:contractId/checkouts` | `checkout:inspect` + 幂等键 + 锁 | `{ expectedDate, checkoutType, houseIssueReason? }` | `201`: 创建退租单、计算 `noticeDays` 与提前量标记 |
| `#77` | `POST /api/v1/checkouts/:checkoutId/inspections` | `checkout:inspect` + 幂等键 + 锁与 CAS | `{ inspectedDate, meterReading, items: [{ handoverItemId?, itemName, isIntact, damageAmount, evidenceFileId?, remark? }], reinspectReason?, expectedVersion }` | `201`: 落新版本验房（审批开始后禁重验），置 `refundDeadline` |
| `#78` | `POST /api/v1/checkouts/:checkoutId/settlement` | `checkout:settle` + 幂等键 + 锁与 CAS | `{ exchangeServiceFee?, confirmedDate?, expectedVersion }` | `200`: 结算四类扣款、电费余额、应退/应补与 A/B 类转用拆账 |
| `#79` | `POST /api/v1/checkouts/:checkoutId/approvals` | `checkout:approve:node1..4` + 幂等键 + 锁与 CAS | `{ action: 'APPROVE' \| 'REJECT' \| 'RESUBMIT', comment?, expectedVersion }` | `200`: 推进四级节点或驳回留痕，node4 通过置 `APPROVED` |
| `#80` | `POST /api/v1/checkouts/:checkoutId/refund` | `checkout:refund` + 幂等键 + 锁与 CAS | `{ refundMode, originalAccountSnapshot?, targetContractId?, expectedVersion }` | `200`: 退款/换房结清、A/B 类入账、触发 `#11` 房态与 `#70` 合同终止 |
| `#77`–`#80` | `GET /api/v1/checkouts/:checkoutId` | `checkout:read`（`TENANT` 仅本人） | 无 | `200`: 退租详情、验房版本、结算明细、四级节点与脱敏主体 |

### 6.2 业务错误码清单

| HTTP | `error.code` | 触发场景与对应子项 |
|---|---|---|
| `400` | `METER_READING_REQUIRED` / `INSPECTION_INCOMPLETE` / `INSPECTION_REASON_REQUIRED` | `#77` 未抄电表 / 清单未逐项核对 / 重新验房无原因 |
| `409` | `INSPECTION_ALREADY_DONE` / `INSPECTION_LOCKED` | `#77` 重复验房 / 审批开始后重新验房 |
| `400` | `EXCHANGE_FEE_MUST_BE_ZERO` / `INVALID_AMOUNT` | `#78`/`#80` 换房服务费 `> 0.00` / 退款金额 `<= 0.00` |
| `403` / `400` | `APPROVAL_NOT_CURRENT_NODE` / `APPROVAL_REASON_REQUIRED` | `#79` 非当前节点角色操作 / 无原因驳回 |
| `409` | `APPROVAL_NOT_COMPLETED` / `APPROVAL_ALREADY_SIGNED` | `#79`/`#80` 未 `APPROVED` 发起退款 / 重复签批同节点 |
| `409` | `REFUND_ALREADY_COMPLETED` / `VERSION_CONFLICT` | `#80` 不同幂等键二次退款 / CAS 版本冲突 |

## 7. 验收标准

以下条款在固定业务时钟 `2026-12-08`（`Asia/Shanghai`）、PostgreSQL 16 真库及「测试-勿用」假数据下验证，严禁 `expect.soft`、`skip`/`todo` 或放宽断言：

- [ ] **AC-1 退租申请与验房（`#77`）**：`测试-勿用·合同 C-C`（到期 `2026-12-09`）于 `2026-12-08` 提交退租标记提前 1 天；验房读数 `12345.6`、清单 15 行、`测试-勿用·餐桌` 赔付 `200.00`；重新验房保留旧版本、审批开始后返 `409 INSPECTION_LOCKED`；仅 `LEASING` 成功，财务/业务经理返 `403`。
- [ ] **AC-2 结算算法、510.50 算例与规则独立性（`#78`）**：`测试-勿用·退租单-01` 算例得出扣款 `575.00`、应退 `510.50`、退款截止 `2026-12-16`；扣款超押金生成应补与 `+5` 天截止；「不满一月按一月算」仅用于计费、「房屋问题提前退租按天退」仅用于退款且不写死 Q-08 金额。
- [ ] **AC-3 四级审批链与驳回（`#79`）**：`LEASING → BUSINESS_MANAGER → REGIONAL_MANAGER → FINANCE` 顺序签批并留痕 `actor/time/结论/意见`；越权返 `403 APPROVAL_NOT_CURRENT_NODE`；未 `APPROVED` 退款返 `409 APPROVAL_NOT_COMPLETED`；驳回无原因返 `400 APPROVAL_REASON_REQUIRED`，有原因回退并留痕。
- [ ] **AC-4 退款执行与换房余额转用（`#80`）**：`APPROVED` 后财务退款 `510.50` 至 `测试-勿用·账户-尾号0001`，合同转 `TERMINATED`、房间回 `AVAILABLE`；同键幂等、异键二次退款返 `409 REFUND_ALREADY_COMPLETED`；`测试-勿用·退租单-02` 换房余额 `4600.00` 记 A 类、实收 `0.00` 记 B 类，押金与房租分科目，多退少补一次结清。

| 子项 | 测试层级 | 建议路径与关键用例名 |
|---|---|---|
| `#77` | 集成 | `apps/api/test/checkout/inspection.spec.ts`（`it('验房记录读数与损坏项')`）、`reinspection.spec.ts`（`it('重新验房保留旧版本')`） |
| `#78` | 单元 + 属性 | `packages/domain-rules/test/checkout-settlement.spec.ts`（`it('应退 510.50')`、`it('扣款超押金生成应补')`、`it('不满一月按一月算只用于计费')`、`it('房屋问题按天退不按整月')`） |
| `#79` | 集成 | `apps/api/test/checkout/approval-chain.spec.ts`（`it('四级顺序与越权拒绝')`、`it('未审完拒绝退款')`、`it('驳回回到上一节点并留痕')`） |
| `#80` | 集成 | `apps/api/test/checkout/refund.spec.ts`（`it('退款到原账户并终止合同')`、`it('重复退款防护')`）、`transfer-balance.spec.ts`（`it('余额转用与实际收款分开记')`） |

## 8. 待确认项

| 编号 | 待确认项 | 关联 Issue | 确认前兜底约束 |
|---|---|---|---|
| `TBD-RQ011-01` | Q-08 房间本身问题提前退租具体退款公式与金额 | `#32`/`#78` | 暂按 `实收 × (D−d)/D` 计算并标「金额待确认」，测试只断言「按天」 |
| `TBD-RQ011-02` | G-024 设施设备清单表正式清单与配完时间 | `#31`/`#78` | 暂按 `测试-勿用·家具家电清单-样稿` 开发，UI 显式标「样稿」 |
| `TBD-RQ011-03` | 电费余额为负时的处理（追缴 vs 抵扣押金） | `#78`/`#16` | 确认前按 `0.00` 计入结算并单独挂应收 |
| `TBD-RQ011-04` | 审批驳回后回退到上一节点还是直接终止 | `#79` | 暂按「回到上一节点」实现并保留配置开关 |
| `TBD-RQ011-05` | 重新验房是否需要审批、审批中是否允许重新验房 | `#77` | 审批开始后返回 `409 INSPECTION_LOCKED`，仅审批前允许重验 |
| `TBD-RQ011-06` | 各级审批角色映射、金额分级阈值与委托方/经理 `checkout:settle`/`read` 单元格 | `#79`/`#51` | 维持固定四级角色映射，不设金额跳过阈值，`PENDING` 单元格不硬编码 |
| `TBD-RQ011-07` | 退款渠道与原付款账户识别方式 | `#80` | 暂支持系统内登记的原付款账户快照 |

## 9. 影响面与回滚方案

### 9.1 影响面与单 PR 拆分计划
- **上下游影响**：消费 `RQ-004`（`#63`/`#65`/`#66`）、`RQ-006`（`#67`/`#70`）、`RQ-008`（`#71`/`#73`）、`RQ-009`（`#16`）、`P-01`–`P-04`、`X-3-6`；单向触发 `RQ-004` 房态 `COMPLETE_CHECKOUT` 与 `RQ-006` 合同 `TERMINATED`。
- **单 PR 拆分（每 PR ≤ 400 行、迁移/金额/权限/并发不混提）**：
  1. **PR-1（本 Spec，纯文档）**：仅新增 `docs/specs/RQ-011-checkout-settlement.md`。
  2. **PR-2（纯领域规则与属性测试）**：`packages/domain-rules/src/checkout-settlement.ts` 及纯单测（覆盖 `510.50` 与规则独立性）。
  3. **PR-3（纯数据库迁移）**：新增 §5.1 的 7 张增量表与唯一/检查约束。
  4. **PR-4（`#77`/`#78` 验房与结算 API + 真 PG 集成测试）**。
  5. **PR-5（`#79`/`#80` 四级审批、退款与换房余额转用 API + 真 PG 集成测试）**。
  6. **PR-6（前端真实 API 接入）**：接通退租结算与四级审批页面并同步更新前端测试选择器。

### 9.2 回滚方案
- 本 PR 为纯文档，直接 `git revert` 即可零副作用回滚。后续代码与增量迁移 PR 均收口独立路径，可逐 PR 回滚（不改冻结路径，遵守测试目录只增不减）。
