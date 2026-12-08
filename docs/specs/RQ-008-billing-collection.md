# RQ-008 账单与收款规格说明

> - 需求编号：`RQ-008`（所属里程碑：`M1 交付（2026-12-15）` | 优先级：`P0`）
> - 关联 Issue：`#15`（父追踪），子项 `#71`（账期引擎与出账）、`#72`（收款/核销/幂等）、`#73`（逾期违约金计算、加行与减免）、`#74`（发票标记）、`#75`（委托方应付结算）、`#76`（单位整租汇总账单）；联动决策台账 `#25`、`#36`、`#39`。
> - 协同底座与上下游：`P-01`（`docs/specs/P-01-internal-auth-rbac.md`，`#51`/`#84`）、`P-03`（`docs/specs/P-03-audit-log.md`，`#52`/`#85`）、`P-05`（`docs/specs/P-05-external-subject-auth.md`，`#22`/`#25`/`#39`）、`X-3-6`（`docs/specs/X-3-6-test-infrastructure.md`，`#53`/`#86`）、`#81`/`#82`/`#83`、`#23`（通知调度）、`RQ-002`（`#60`）、`RQ-003`（`#10`）、`RQ-004`（`#62`）、`RQ-006`（`#67`）；被 `RQ-011`（`#78`）与 `RQ-014`（`#21`）消费。
> - 依据：`AGENTS.md`、《时光序新系统-交接文档》RQ-008 / §1.3 / §4.1 / §4.2 / §4.3.2 / §6.2 / §7.1 / §7.2 / §10，及既有代码 `packages/domain-rules/src/{leasing-rules,overdue-fee,money,clock,masking,masked-placeholder}.ts`、`apps/web/src/prototype/{rules,selectors,contract-actions}.ts`。

## 1. 背景与目标

### 1.1 背景
M0 原型仅在内存演示账期预览、单次收款与逾期加行展示，尚未落地真实事务级账单出账、核销幂等与 `version` CAS 并发控制、逾期违约金持久化加行、减免金额守卫、发票标记、基于累计移交建筑面积的委托方应付结算以及单位整租汇总账单。同时，参考仓库缺少违约金加行能力、委托方应付结算与单位整租汇总模型，且存在线上支付免审冲突（`#25`），必须按时光序工程红线统一建模。

### 1.2 目标
1. **确定性账期引擎（`#71`）**：基于 `leasing-rules.ts` 复用合同参数（`#67`），复算 `4100.00` 签约首日应收算例，严守最后一期止日、跨零点 `Asia/Shanghai` 时区与闰日待确认边界。
2. **收款核销强并发守卫（`#72`、`#25`、`#83`）**：强制 `Idempotency-Key >= 16`、`pg_advisory_xact_lock` + `version` CAS 与 `P-03` 同事务审计，支持线上支付免 4 级审核开关（`tenantOnlinePaymentExemptApproval` 默认 `true`）。
3. **逾期违约金加行与减免（`#73`）**：日率 `0.0200`（月租 `2%`）按新增明细行落账、同事务重算欠款不改旧行；减免不得超本金欠款且全量留痕。
4. **发票标记、委托方应付与单位汇总（`#74`–`#76`、`#36`）**：落地发票三字段标记、基于 `#60` 累计移交面积的 `2+4+按月` 委托方应付明细、可拆可并的单位整租汇总账单，以及停车费只记科目不自动出账（`parking_fee`）。

## 2. 范围与非目标

### 2.1 范围内（做）
- 账期引擎扩展、应收账单主表（`Bill`）与明细行（`BillLine`）出账持久化。
- 收款单（`Collection`）与核销记录、收款渠道登记（与合同 `paymentMethod` 严格解耦）、幂等存储与并发锁。
- 逾期违约金计算纯函数（`overdue-fee-calc`）、同事务加行重算、减免记录（`BillWaiver`）及只读「满 10 天可解约」标记。
- 账单发票三字段标记与现有 `InvoiceRecord` 关联。
- 委托方应付结算（`LandlordPayableSettlement` / `LandlordPayableItem`）与单位整租汇总账单（`EnterpriseSettlementSubject` / `EnterpriseConsolidatedBill` / `EnterpriseConsolidatedBillItem`）。

### 2.2 非目标（不做）
- **不做通知调度、开票对接与第三方停车对接**：催缴定时任务归 `#23`（本模块仅提供到期前 3 天/逾期每日待催数据投影），不做税务开票平台对接，不对接第三方停车系统（`#36` 明确不做自动计费）。
- **不做退租扣款与合同解约写操作**：不实现 `#18`/`#78` 退租四类扣款与退款、不做逾期满 10 天正式解约写操作（仅只读标记可解约）、不重做 `#60` 累计移交面积台账或 `#67` 合同参数配置。
- **严禁引入不存在维度与改冻结路径**：严格「项目—楼栋—房间」（`PROJECT > BUILDING > ROOM`），绝无门店/城市/多租户隔离列；不修改 `http-envelope.ts`、`prisma.service.ts`、`money.ts`、`masked-placeholder.ts`、`scripts/ci/**`、`.github/**` 等冻结路径。

## 3. 角色与权限矩阵

### 3.1 主体边界与项目数据范围（对齐 `P-01`、`P-05`、`X-3-6` 与 `#22`）
- 内部角色复用 `P-01` §3.1：`InternalRoleCode = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER'`；外部主体 `CLIENT_READONLY`（委托方只读）与 `TENANT`（租客）归 `#22`（`P-05`）；主体类型 `ActorType = 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT' | 'SYSTEM'`。
- **认证通道隔离**：管理端财务写路由挂载 `P-05` `SharedStaffAndEntrustAuthGuard`（放行 `INTERNAL_STAFF` 与 `CLIENT_READONLY`，拒收 `TENANT` 返 `401 AUTH_UNAUTHORIZED`）`-> RbacPermissionGuard`（对 `CLIENT_READONLY` 写返 `403 AUTH_FORBIDDEN`）`-> ProjectScopeGuard`；共享只读路由挂载 `SharedPropertyReadAuthGuard`（`TENANT` 仅可读取本人有效合同账单，访他人账单、委托方应付或单位汇总返 `403 AUTH_FORBIDDEN`）；租客线上付款经 `#22`/`#25` 外部租客入口复用收款核销域服务。
- **服务端归属反查与防存在性泄露（`#84`）**：携带 `billId`/`contractId`/`settlementId`/`consolidatedBillId` 的请求沿资源归属链反查真实 `projectId` 并比对 `ProjectDataScope`；跨项目读写（含探测 `EXISTING` 与 `MISSING` 目标）统一返回 `403 AUTH_FORBIDDEN`，严禁返回 `404`，零写入。

### 3.2 角色 × 账单与收款操作权限矩阵（接入 `P-01` §3.3 单一数据源）
单元格严格取 `允许`（`ALLOW`）/ `拒绝`（`DENY`）/ `待确认`（`PENDING`）；`billing:generate` / `billing:collect` / `billing:waive` 100% 对齐 `P-01` §3.3（`PENDING` 严禁硬编码角色或 `skip`/`todo`）：

| 子项与操作域 | 操作码（`operationCode`） | `LEASING` 租赁负责人 | `FINANCE` 财务 | `BUSINESS_MANAGER` 业务经理 | `REGIONAL_MANAGER` 分管/区域经理 | `CLIENT_READONLY` 委托方 | `TENANT` 租客（`#22`） | 依据与越权要点 |
|---|---|---|---|---|---|---|---|---|
| 账单与收款详情只读（`#71`–`#74`） | `billing:read` | 允许 | 允许 | 待确认 | 待确认 | 允许（只读） | 仅本人账单允许，余 `403` | 跨项目 `403`；PII 脱敏 |
| 合同账单出账生成（`#71`） | `billing:generate` | 允许 | 拒绝 | 待确认 | 待确认 | 拒绝 | 拒绝 | `P-01` §3.3、`#71`；财务只读 |
| 收款核销与违约金加行（`#72`/`#73`） | `billing:collect` | 拒绝 | 允许 | 待确认 | 待确认 | 拒绝 | 拒绝（线上付走 `#22`） | `P-01` §3.3、`#72`/`#73`；租赁写 `403` |
| 账单减免（`#73`） | `billing:waive` | 待确认 | 待确认 | 拒绝 | 拒绝 | 拒绝 | 拒绝 | `P-01` §3.3、`#73`（交接文档 vs 原型冲突待拍板） |
| 发票三字段标记（`#74`） | `billing:invoice_mark` | 拒绝 | 允许 | 待确认 | 待确认 | 拒绝 | 拒绝 | `#74` AC-1；租赁/委托方 `403` |
| 委托方应付结算（`#75`） | `landlord_payable:manage` | 只读（写 `403`） | 允许 | 待确认 | 待确认 | 只读（写 `403`） | 拒绝（`403`） | `#75` AC-1；跨项目 `403` |
| 单位整租汇总账单（`#76`） | `enterprise_bill:manage` | 只读（写 `403`） | 允许 | 待确认 | 待确认 | 拒绝（`403`） | 拒绝（`403`） | `#76` AC-1；仅财务生成/收款 |

- **幂等与脱敏红线**：全部账务写接口强制 `Idempotency-Key >= 16` 字符（缺失返 `400 IDEMPOTENCY_KEY_REQUIRED`、`< 16` 返 `400 IDEMPOTENCY_KEY_TOO_SHORT`）；账单/收款/单位明细中涉及承租人或职工姓名、手机号、证件号统一经 `@sgx/domain-rules/masking` 脱敏，写回经 `masked-placeholder.ts` 拦截。

## 4. 业务规则（金额、账期、时区、舍入、边界日期）

### 4.1 金额、比率精度与四舍五入红线（`#81`）
- 全模块禁用 `number` 原生浮点运算及 JSON `number` 金额传输，全程调用 `@sgx/domain-rules/money`（`Decimal(14,2)` 金额、比率 `Decimal(14,4)`、`ROUND_HALF_UP`），并与 `money-guard.ts` 拒绝遮蔽值占位。
- **账期算例（`#71`）**：`75.00 ㎡ × 16.00 = 1200.00`，`2026-03-10` 签约（季付，押金 `1000.00`，定金 `500.00` 抵房租）→ 生成 4 期账单（各 `3600.00`：`03-10~06-09` 应收 `03-10`、第 2 期 `06-10~09-09` 应收 `05-26`、第 3 期 `09-10~12-09` 应收 `08-26`、第 4 期 `12-10~2027-03-09` 应收 `11-25`）+ 押金单 `1000.00`；签约首日核销收款实收 `4100.00`。
- **逾期违约金与减免（`#73`）**：日违约金 = `mulMoney(mulRate(monthlyRent, '0.0200'), String(overdueDays))`（`ROUND_HALF_UP`；5 天 = `120.00`、13 天 = `312.00`、0 天 = `'0.00'`；负数天数报 `400 INVALID_OVERDUE_DAYS`）。违约金仅以 `kind = 'LATE_FEE'` **新增明细行**入账，**严禁改写已有房租/押金行金额**；已结清账单或已解约日之后不再新增违约金；舍入为 `'0.00'` 时不加行（`TBD-RQ008-04`）。减免金额 `<= 0` 返 `400 INVALID_AMOUNT`，减免 `> currentDebt`（当前未结清欠款，含租金与已加行违约金；如 `3720.00` 欠款下减免 `4000.00` 或超出 `+0.01`）返 `400 REDUCTION_EXCEEDS_PRINCIPAL`，等于当前欠款允许归零 `0.00`。
- **委托方应付结算（`#75`）**：唯一面积基数取 `RQ-002` `Project.cumulativeHandoverAreaSqm`（`32015.20 ㎡`，禁与协议面积或房间面积之和混用）：月租金 `= mulMoney('32015.20', '11.00') = '352167.20'`、月物业费 `= mulMoney('32015.20', '1.10') = '35216.72'`、月合计 `'387383.92'`；前 3 个月培育期 `0.00`；按 `2 + 4 + 按月` 节奏（第 4–5 月 `774767.84`、第 6–9 月 `1549535.68`、第 10 月起 `387383.92/月`），落到 `item` 级明细；累计面积 `0` 返回 `0.00`、负面积返 `400 HANDOVER_AREA_NEGATIVE`、福利房抵减超过应付返 `400 REDUCTION_EXCEEDS_PAYABLE`。
- **单位整租汇总账单（`#76`）**：同房间月租与个人租严格一致（如 2 间 × `1200.00` = `2400.00`，押金 `2000.00`），可按单位设周期汇总并按房间/合同/职工拆分收款，总额恒等明细之和（不等抛 `400 BILL_TOTAL_MISMATCH`）。

### 4.2 时区、统一时钟与关键日期边界
- 全模块禁止裸调 `new Date()` / `Date.now()`，统一注入 `X-3-6` `ClockPort`（固定时钟 `2026-12-08`，业务时区 **`Asia/Shanghai`** UTC+8）；自然日均经 `parseIsoDateStrict` 校验，时间戳存 UTC `timestamptz` 并按 `Asia/Shanghai` 展示与日切，确保 `TZ=UTC` 与 `TZ=Asia/Shanghai` 完全一致。

| 边界编号 | 业务场景（`Asia/Shanghai`） | 确定性判定规则与结果 |
|---|---|---|
| `BILL-01` | 签约时间跨零点与第 1 期起日（`#71`） | `2026-03-10T00:30:00+08:00` 经 `ClockPort.todayIso()` 取自然日 `'2026-03-10'`，第 1 期起日为 `2026-03-10`（绝不漂移为 `2026-03-09`） |
| `BILL-02` | 最后一期截断与非季付拒绝（`#71`） | 合同 `2026-03-10 ~ 2027-02-28` 最后一期止日 `=== '2027-02-28'`；`roundPartialMonthUp = true`（不满一月按一月）；非季付返回 `400 PAYMENT_METHOD_UNSUPPORTED`；`2024-02-29` 闰日对齐入 `TBD-RQ008-01` |
| `BILL-03` | 逾期起算与 10 天标记（`#73`） | `dueDate = '2026-12-03'`、`today = '2026-12-08'` → `overdueDays = 5`、违约金 `120.00`、欠款 `3720.00`；`dueDate` 当天为 `0` 天；满 `10` 天仅置只读 `terminable = true` |
| `BILL-04` | 收款幂等与超额拦截（`#72`） | 同幂等键（`>= 16` 字符）重放返回首次同一 `Collection` 响应且不重复入账；收款 `<= 0` 返 `400 INVALID_AMOUNT`；收款 `> outstanding` 返 `400 OVERPAY_NOT_SUPPORTED`（`TBD-RQ008-02`） |

## 5. 数据模型与状态机

### 5.1 核心数据表（Prisma + PostgreSQL，严格三级归属）
遵循 `apps/api/prisma/schema.prisma` 红线：含 `projectId`（绝无门店/城市/租户列）；金额 `@db.Decimal(14,2)`、比率 `@db.Decimal(14,4)`；可并发账务表带 `version Int @default(0)`；预留 `PARKING_FEE`（`#36`）科目仅作记录不自动出账：

| 模型 / 表名 | 核心字段与索引约束 | 归属子项与说明 |
|---|---|---|
| `Bill` (`bills`) | `id` (UUID PK), `billNo` (UNIQUE), `projectId` (UUID), `contractId` (FK), `roomId` (FK), `tenantId` (UUID FK -> 承租人 `Tenant.id`，非多租户隔离列), `billKind` (`RENT \| DEPOSIT \| OTHER`), `periodNo` (`Int`), `periodStart` (`Date`), `periodEnd` (`Date`), `dueDate` (`Date`), `monthlyRent` (`Decimal(14,2)`), `receivableAmount` (`Decimal(14,2)`), `receivedAmount` (`Decimal(14,2) @default(0.00)`), `waivedAmount` (`Decimal(14,2) @default(0.00)`), `status` (`UNPAID \| PARTIAL \| PAID \| OVERDUE`), `invoiceRequired` (`Boolean @default(false)`), `invoiceType?`, `invoiceIssued` (`Boolean @default(false)`), `invoiceRecordId?` (UUID), `terminated` (`Boolean @default(false)`), `terminatedAt?` (`Date`), `version` (`Int @default(0)`), `createdAt`, `updatedAt`; `@@unique([contractId, billKind, periodNo])`, `@@index([projectId, status, dueDate])` | `#71`–`#74` 账单主表；`version` 并发 CAS；解约后 `terminatedAt` 定格违约金 |
| `BillLine` (`bill_lines`) | `id` (UUID PK), `projectId` (UUID), `billId` (FK -> `Bill`), `lineKind` (`RENT \| DEPOSIT \| LATE_FEE \| PARKING_FEE \| OTHER`), `label`, `amount` (`Decimal(14,2)`), `accruedForDate?` (`Date`), `createdAt`; `@@index([billId, lineKind])` | `#71`/`#73`/`#36` 账单明细行；违约金独立加行不改旧行；预留 `PARKING_FEE` |
| `Collection` (`collections`) | `id` (UUID PK), `projectId` (UUID), `contractId` (FK), `billId?` (FK), `enterpriseBillId?` (UUID), `amount` (`Decimal(14,2)`), `collectionChannel` (`CORPORATE_TRANSFER \| ONLINE_PAYMENT \| COMPANY_QR`), `exemptApproval` (`Boolean @default(false)`), `idempotencyKey` (`String`), `operatorType` (`ActorType`), `operatorId` (`String`), `operatorNameMasked`, `collectedAt` (`Timestamptz(6)`); `@@unique([projectId, idempotencyKey])`, `@@index([contractId, collectedAt])` | `#72`/`#25` 收款流水表；`collectionChannel` 与合同 `paymentMethod` 独立；租客线上支付 `exemptApproval=true` |
| `BillWaiver` (`bill_waivers`) | `id` (UUID PK), `projectId` (UUID), `billId` (FK), `amount` (`Decimal(14,2)`), `reason`, `idempotencyKey`, `actorType` (`ActorType`), `actorId` (`String`), `actorNameMasked`, `waivedAt` (`Timestamptz(6)`); `@@unique([billId, idempotencyKey])` | `#73` 只追加减免留痕表；同事务写入 `P-03` 审计 |
| `LandlordPayableSettlement` / `LandlordPayableItem` | 主表：`id`, `projectId`, `entrustPartyId` (`UUID FK -> P-05 EntrustParty.id`), `phaseCode` (`CULTIVATION \| TWO_MONTH \| FOUR_MONTH \| MONTHLY`), `periodStart` (`Date`), `periodEnd` (`Date`), `effectiveFrom` (`Date`), `cumulativeAreaSqm` (`Decimal(14,2)`), `rentUnitPrice` (`Decimal(14,2)`), `propertyUnitPrice` (`Decimal(14,2)`), `totalPayable` (`Decimal(14,2)`), `version` (`Int @default(0)`); 明细表：`id`, `settlementId` (FK), `itemKind` (`RENT \| PROPERTY_FEE \| WELFARE_DEDUCTION`), `monthsCount` (`Int`), `amount` (`Decimal(14,2)`), `note?`; `@@unique([projectId, periodStart, periodEnd])` | `#75` 委托方应付结算主表与 `item` 级明细表（支持 `2+4+按月` 跨月阶段唯一防重） |
| `EnterpriseSettlementSubject` / `EnterpriseConsolidatedBill` / `EnterpriseConsolidatedBillItem` | 主体：`id`, `projectId`, `subjectName`, `billingCycle`, `version`；汇总单：`id`, `projectId`, `subjectId` (FK), `periodStart`, `periodEnd`, `dueDate`, `totalRent` (`Decimal(14,2)`), `totalDeposit` (`Decimal(14,2)`), `totalAmount` (`Decimal(14,2)`), `receivedAmount` (`Decimal(14,2)`), `version`；明细：`id`, `consolidatedBillId` (FK), `roomId`, `contractId`, `tenantId` (`UUID 承租人`), `employeeNameMasked`, `rentAmount` (`Decimal(14,2)`), `depositAmount` (`Decimal(14,2)`), `receivedAmount` (`Decimal(14,2)`) | `#76` 单位整租结算主体、汇总账单与房间/合同/职工级拆分明细表 |

### 5.2 并发事务模式与账单状态机
```text
UNPAID (未收) ──(部分收款/部分减免)──▶ PARTIAL (部分收款) ──(全部结清: received + waived == receivable)──▶ PAID (已结清)
   │                                          ▲
   └──(today > dueDate 且未结清)───────────────┴──▶ OVERDUE (已逾期, 可加行 LATE_FEE; 结清即转 PAID)
```
- **账务写并发锁铁律（`#83`）**：所有出账、收款核销、违约金加行重算、减免、发票标记、委托方应付生成与单位汇总操作，必须在单 `prisma.$transaction` 内：① 先校验权限与 `Idempotency-Key >= 16`；② 执行 `SELECT pg_advisory_xact_lock(hashtext('bill'), hashtext($billId))`（合同签约批量出账或 `4100.00` 签约合并收款按 `('contract', contractId)` 后对关联 `billIds` 字典序升序依次加 `('bill', $id)` 锁；应付/单位账单分别锁 `'landlord_payable'` / `'enterprise_bill'`）；③ 在锁内查幂等记录（同键同载荷直接重放，异载荷返 `409 CONFLICT`）；④ 校验 `expectedVersion` CAS（不匹配返 `409 VERSION_CONFLICT`）；⑤ 更新金额并 `version += 1` + 同事务调用 `P-03` `AuditLogWriter.record(tx, event)`（金额变动含正负号 `deltaAmount`），任一失败整事务回滚。

## 6. 接口契约

### 6.1 核心 HTTP 接口与跨模块端口
全部接口复用冻结 `apps/api/src/common/http-envelope.ts`（金额/面积/比率 JSON 全为十进制字符串，拒收 `number`），写接口强制 `Idempotency-Key >= 16` 字符并标注 `P-03` `@RequireAudit(...)`（幂等重放豁免）：

| 子项 | 方法与路径 | 鉴权与前置要求 | 请求体 / 查询参数（Zod 校验） | 成功响应与关键动作 |
|---|---|---|---|---|
| `#71` | `POST /api/v1/contracts/:contractId/bills/generate` / `GET /api/v1/contracts/:contractId/bills` | 写：`billing:generate` + 幂等键 + 锁与 CAS + `@RequireAudit('bill:generate')`；读：`billing:read`（`TENANT` 仅本人） | `POST`: `{ earnestTarget?, expectedContractVersion }` | `201` / `200`: 4 期账单 + 押金单（含算例 `4100.00` 分账预览） |
| `#72` | `POST /api/v1/bills/:billId/collections` / `POST /api/v1/contracts/:contractId/signing-collections` | 内部：`billing:collect`；租客线上付：走 `#22` 外部入口 + `#25` 开关；均强制 `Idempotency-Key >= 16` + 锁与 CAS + `@RequireAudit('bill:collect')` | `{ amount, collectionChannel, expectedVersion }` / 签约核销 `{ amount, collectionChannel, expectedContractVersion, expectedBillVersions }` | `201`: `Collection` + 第 1 期/押金入账结清结果（同键重放幂等） |
| `#73` | `POST /api/v1/bills/:billId/late-fee/accrue` / `POST /api/v1/bills/:billId/waivers` | 加行：`billing:collect` + `@RequireAudit('bill:late_fee_accrue')`；减免：`billing:waive` + `@RequireAudit('bill:waive')`；均锁 + CAS + 幂等键 | 加行：`{ asOfDate?, expectedVersion }`；减免：`{ amount, reason, expectedVersion }` | `200` / `201`: 新 `LATE_FEE` 行/减免记录 + 重算欠款与 `terminable` 标记 |
| `#74` | `PATCH /api/v1/bills/:billId/invoice-mark` | `billing:invoice_mark` + 幂等键 + 锁与 CAS + `@RequireAudit('bill:invoice_mark')` | `{ invoiceRequired, invoiceType?, invoiceIssued, invoiceRecordId?, expectedVersion }` | `200`: 落库三字段与关联发票（重复标记幂等） |
| `#75` | `POST /api/v1/projects/:projectId/landlord-payables` / `GET ...` | 写：`landlord_payable:manage` + 幂等键 + 锁与 CAS + `@RequireAudit('landlord_payable:generate')`；读：`billing:read` | `{ phaseCode, periodStart, periodEnd, effectiveFrom?, rentUnitPrice?, propertyUnitPrice?, welfareDeductionAmount?, expectedProjectVersion }` | `201` / `200`: 主表 + `item` 级明细（消费 `#60` 累计移交面积） |
| `#76` | `POST /api/v1/projects/:projectId/enterprise-bills` / `POST .../collections` | `enterprise_bill:manage` + 幂等键 + 锁与 CAS + `@RequireAudit(['enterprise_bill:generate', 'bill:collect'])` | `{ subjectId, periodStart, periodEnd, billingCycle, roomContractIds[] }` / 分职工收款 `{ itemId, amount, collectionChannel, expectedVersion }` | `201`: 可汇总可拆分的单位账单与分职工收款结果 |

- **审计清单同步约定**：`bill:generate`、`bill:collect`（含 `bill:late_fee_accrue`）、`bill:waive`（减免传负 `deltaAmount`）、`landlord_payable:generate`、`enterprise_bill:generate` 均传 `money: { amountBefore, amountAfter }`，`bill:invoice_mark` 传 `money: null`；PR 实施时将 `bill:late_fee_accrue`、`bill:invoice_mark`、`landlord_payable:generate`、`enterprise_bill:generate` 同步补录至 `P-03` `REQUIRED_AUDITED_ACTIONS`。

### 6.2 业务错误码清单（复用 `P-01`/`P-03`/`RQ-006` 共有码）

| HTTP | `error.code` | 触发场景与对应子项 |
|---|---|---|
| `401` / `403` | `AUTH_UNAUTHORIZED` / `AUTH_FORBIDDEN` | 未登录/失效令牌、`TENANT` 访他人账单/内部接口、角色越权、跨项目探测（禁返 `404`） |
| `400` | `IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_TOO_SHORT` | 全部账务写接口缺失 `Idempotency-Key` 或 `< 16` 字符（`#72`/`#73`/`#83`） |
| `400` | `PAYMENT_METHOD_REQUIRED` / `PAYMENT_METHOD_UNSUPPORTED` / `COLLECTION_CHANNEL_REQUIRED` | `#71` 付款方式为空或非季付（待确认）/ `#72` 收款渠道为空 |
| `400` | `INVALID_AMOUNT` / `OVERPAY_NOT_SUPPORTED` / `INVALID_OVERDUE_DAYS` | `#72`/`#73` 金额 `<= 0` / 超额收款（待确认）/ 负数逾期天数 |
| `400` | `REDUCTION_EXCEEDS_PRINCIPAL` / `REDUCTION_EXCEEDS_PAYABLE` / `HANDOVER_AREA_NEGATIVE` | `#73` 减免超当前欠款 / `#75` 福利房抵减超应付或负移交面积 |
| `400` / `409` | `INVOICE_TYPE_REQUIRED` / `INVOICE_NOT_ISSUED` | `#74` 需开票但票种为空 / 未勾选开票却标记已开 |
| `400` | `ENTERPRISE_NO_ROOMS` / `BILLING_CYCLE_REQUIRED` / `BILL_TOTAL_MISMATCH` | `#76` 单位下 0 间房 / 交租周期为空 / 汇总金额与明细之和不相等 |
| `409` | `VERSION_CONFLICT` / `CONFLICT` | `#72`–`#76` 乐观锁 `expectedVersion` 冲突或同幂等键异载荷冲突 |

## 7. 验收标准

以下条款在固定业务时钟 `2026-12-08`（`Asia/Shanghai`）、PostgreSQL 16 真库及「测试-勿用」前缀假数据下验证，严禁 `expect.soft`、`skip`/`todo` 或放宽断言：

- [ ] **AC-1 账期引擎与边界（`#71`）**：`15-01-01`（月租 `1200.00`、签约 `2026-03-10`、季付、押金 `1000.00`、定金 `500.00`）生成 4 期账单（第 1 期 `03-10~06-09` 应收 `03-10`，第 2/3/4 期应收 `05-26`/`08-26`/`11-25`）与首日实收 `4100.00`；`2027-02-28` 到期合同末期止日精确等于 `2027-02-28`；`2026-03-10T00:30+08:00` 起始日不漂移；月付返 `400 PAYMENT_METHOD_UNSUPPORTED`；闰日 `2/29` 不写入未确认硬断言。
- [ ] **AC-2 收款核销、幂等与并发（`#72`、`#25`、`#83`）**：`测试-勿用-idem-0001` 收款 `4100.00` 结清第 1 期 `3600.00`、押金 `1000.00`、定金抵 `500.00`；同幂等键并发/重放返回同一结果不重记账；缺键返 `400 IDEMPOTENCY_KEY_REQUIRED`、`< 16` 返 `400 IDEMPOTENCY_KEY_TOO_SHORT`、`<= 0` 返 `400 INVALID_AMOUNT`、超额返 `400 OVERPAY_NOT_SUPPORTED`；CAS 冲突返 `409 VERSION_CONFLICT`；租客线上付开关默认 `true` 免 4 级审且仍强制幂等键与审计。
- [ ] **AC-3 逾期违约金加行与减免（`#73`）**：`测试-勿用·账单-逾期5天`（应收 `12-03`、月租 `1200.00`、`today = 12-08`）新增 `LATE_FEE` 行 `120.00`、欠款 `3720.00` 且原行金额不变、同事务过 CAS；13 天 `312.00`、0 天 `0.00`、负天数返 `400 INVALID_OVERDUE_DAYS`；减免 `120.00` 后欠款 `3600.00` 且留痕+审计，减免 `4000.00 > 3720.00` 返 `400 REDUCTION_EXCEEDS_PRINCIPAL`，减免角色遵循 `P-01` 矩阵（`PENDING` 不写死）。
- [ ] **AC-4 发票标记、委托方应付与单位汇总（`#74`–`#76`）**：`C-B-P1` 发票标记落 `invoiceRequired/invoiceType/invoiceIssued` 并关联 `InvoiceRecord`，重复幂等、空票种返 `400 INVOICE_TYPE_REQUIRED`、未开票标已开返 `INVOICE_NOT_ISSUED`；委托方应付消费 `32015.20 ㎡` 算得月租 `352167.20` + 物业费 `35216.72` = `387383.92`、前 3 月 `0.00`、4–5 月 `774767.84`、6–9 月 `1549535.68`、10 月起 `387383.92/月` 落到 `item` 级；单位整租 2 间生成汇总 `2400.00`、押金 `2000.00` 可按职工收款且总额守恒；属性测试（含 `seed`）与核心金额/账期/权限模块变异分数 `>= 80%`。

| 子项 | 测试层级 | 建议路径与关键用例名 |
|---|---|---|
| `#71` | 单元 + 属性 | `packages/domain-rules/test/billing-periods.spec.ts`（`it('4100 算例四期日期与金额')`、`it('最后一期止日等于合同到期日')`、`it('Asia/Shanghai 跨零点不漂移')`、`it('闰日 2/29 月末对齐（待确认）')`、`it('按合同付款方式推进默认季付')`） |
| `#72` | 集成 | `apps/api/test/finance/collection-idempotency.spec.ts`（`it('同幂等键不重复入账')`、`it('缺/短幂等键被拒绝')`） |
| `#73` | 单元 + 集成 | `packages/domain-rules/test/overdue-fee.spec.ts`（`it('5 天=120.00、13 天=312.00')`）；`apps/api/test/finance/late-fee-line.spec.ts`（`it('加行不改旧行且同事务过乐观锁')`）；`apps/api/test/finance/reduction.spec.ts`（`it('减免不超过本金')`、`it('减免留痕与幂等')`） |
| `#74` | 集成 | `apps/api/test/finance/invoice-mark.spec.ts`（`it('账单标记三字段')`） |
| `#75` | 单元 + 集成 | `packages/domain-rules/test/landlord-payable.spec.ts`（`it('32015.20 ㎡ 月应付 387383.92')`、`it('2+4+按月节奏')`） |
| `#76` | 单元 + 集成 | `packages/domain-rules/test/enterprise-consolidated-bill.spec.ts`（`it('汇总可拆且总额守恒')`） |

## 8. 待确认项

以下未拍板口径在负责人确认前保持「待确认」，严禁写成业务硬断言或以 `skip`/`todo` 进测试：

| 编号 | 待确认项 | 关联 Issue | 确认前兜底约束 |
|---|---|---|---|
| `TBD-RQ008-01` | 闰日 `2/29` 签约月末对齐规则、最后一期不足整月/整季应缴金额口径、以及非季付（月/半年/年付）推进规则 | `#15`/`#71` | 仅断言末期止日 `===` 合同止日与「不满一月按一月算」开关；非季付返 `400 PAYMENT_METHOD_UNSUPPORTED` |
| `TBD-RQ008-02` | 超额收款策略（转预收余额 vs 拒绝）、幂等重放窗口时长及收款渠道是否扩展（当前仅对公转账/线上支付/公司收款码） | `#72`/`#83` | 超额一律返 `400 OVERPAY_NOT_SUPPORTED`，幂等按「同一幂等键永久同结果」实现并预留窗口配置 |
| `TBD-RQ008-03` | 租客线上支付免 4 级审核（`#25`）的风险承担方归属与线上支付渠道对账单格式 | `#25`/`#72` | 开关 `tenantOnlinePaymentExemptApproval` 默认 `true`，仍强校验幂等键与审计留痕 |
| `TBD-RQ008-04` | 减免执行角色归属（交接文档写 `LEASING` vs 原型写 `FINANCE`）、违约金舍入为 `0.00` 是否加行及逾期满 10 天解约流程细节 | `#73`/`#51` | `billing:waive` 在矩阵维持 `PENDING` 不写死角色；违约金为 `0.00` 不加行；满 10 天只读标记不写操作 |
| `TBD-RQ008-05` | 发票票种正式枚举及开票状态机（如 待开 / 已开 / 作废） | `#74` | 仅落 `invoiceRequired`/`invoiceType`/`invoiceIssued` 三字段并关联 `InvoiceRecord`，不扩展状态机 |
| `TBD-RQ008-06` | 委托方应付「付 2 个月」对应自然月（默认第 4–5 月）、与 `P-05` `EntrustParty` 主体名称核定及培育期/抵减调整权限 | `#75`/`#39` | 保留 `effectiveFrom` 参数，默认按培育期 3 月后第 4–5 月算，主体引用 `P-05` `EntrustParty` |
| `TBD-RQ008-07` | 单位整租结算主体（`EnterpriseSettlementSubject`）与参考体系 `EnterpriseContract` 档案的迁移/合并关系 | `#76` | M1 独立新建 `EnterpriseSettlementSubject`，不假设或耦合参考系统企业客户表 |
| `TBD-RQ008-08` | 停车费（`#36`）是否进入账单自动出账、收费标准及第三方停车系统接入策略 | `#36`/`#15` | 仅预留 `PARKING_FEE` 明细科目作业务记录，不自动出账、不对接第三方系统 |

## 9. 影响面与回滚方案

### 9.1 影响面与单 PR 拆分计划
- **上下游影响**：消费 `RQ-002`（`cumulativeHandoverAreaSqm`）、`RQ-003`（同价月租）、`RQ-004`（定金抵扣）、`RQ-006`（合同参数快照）、`P-01`/`P-03`/`P-05`/`X-3-6`、`#81`/`#83`；向 `#23`（催缴视图）、`RQ-011`（`#78` 账单欠款与逾期违约金结算）与 `RQ-014`（`#21` 线上支付）提供核心账务底座。
- **单 PR 拆分（每 PR ≤ 400 行、迁移/金额/权限/并发不混提）**：
  1. **PR-1（本 Spec，纯文档）**：仅新增 `docs/specs/RQ-008-billing-collection.md`。
  2. **PR-2（纯领域规则与属性测试）**：`packages/domain-rules/src/{billing-periods,overdue-fee-calc,landlord-payable,enterprise-bill}.ts` 及单测/属性测试（不改冻结 `money.ts`）。
  3. **PR-3（纯数据库迁移）**：新增 §5.1 账单、明细行、收款、减免、委托方应付及单位汇总增量表与唯一/检查约束（不改存量表）。
  4. **PR-4（`#71`/`#72` 账期出账与收款核销幂等 API + 真 PG 集成测试，依赖 CI PG 16 前置 PR）**。
  5. **PR-5（`#73`/`#74` 违约金加行、减免与发票标记 API + 真 PG 集成测试，依赖 CI PG 16 前置 PR）**。
  6. **PR-6（`#75`/`#76` 委托方应付结算与单位整租汇总账单 API + 真 PG 集成测试，依赖 CI PG 16 前置 PR）**。
  7. **PR-7（前端真实 API 接入）**：`NEXT_PUBLIC_PROTOTYPE_MODE=false` 时接通 `/bills`、`/bills/[billId]/collect`、`/finance/arrears` 并同步更新前端选择器测试。

### 9.2 回滚方案
- **Spec 与代码回滚**：纯文档与按 PR 拆分的领域/账务模块均独立收口，直接 `git revert` 对应 PR 即可零副作用回滚（不改冻结路径；若删除只增不减测试目录文件须获负责人 `allowlist.json` 批准）；新增 Prisma 表均为纯增量表，回滚代码后保留空表无副作用，清理走独立迁移 PR；CloudBase 测试环境切回 `NEXT_PUBLIC_PROTOTYPE_MODE=true` 或上一云托管版本并复跑冒烟验证（`/` 跳转 `/dashboard`、`/dashboard`、`/favicon.ico` 与 `X-Robots-Tag: noindex, nofollow`）。
