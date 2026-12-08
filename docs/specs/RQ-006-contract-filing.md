# RQ-006 合同与备案规格说明

> - 需求编号：`RQ-006`（所属里程碑：`M1 交付（2026-12-15）` | 优先级：`P0`）
> - 关联 Issue：`#13`（父追踪），子项 `#67`（合同主数据与参数化签约）、`#68`（住建备案五态状态机与录入资料导出）、`#69`（公安备案状态登记）、`#70`（合同变更/解除/续租状态）；联动决策台账 `#34`、`#38`、`#39`。
> - 协同底座与上下游：`P-01`（`docs/specs/P-01-internal-auth-rbac.md`，`#51`/`#84`）、`P-02`（`docs/specs/P-02-file-storage.md`，`#50`）、`P-03`（`docs/specs/P-03-audit-log.md`，`#52`/`#85`）、`P-05`（`docs/specs/P-05-external-subject-auth.md`，`#22`/`#39`）、`X-3-6`（`docs/specs/X-3-6-test-infrastructure.md`，`#53`/`#86`）、`#81`/`#82`/`#83`、`#23`（通知调度）、`RQ-002`（`#56`/`#57`）、`RQ-003`（`#10`）、`RQ-004`（`#11`/`#62`–`#66`）、`RQ-005`（`#12`）、`RQ-008`（`#15`/`#71`/`#72`/`#76`）。
> - 依据：`AGENTS.md`、《时光序新系统-交接文档》RQ-006 / §1.1 / §1.3 / §4.1 / §4.2 / §7.2 / §10，及既有代码 `packages/domain-rules/src/{leasing-rules,overdue-fee,money,clock,masking,masked-placeholder}.ts`、`apps/web/src/prototype/contract-actions.ts`。

## 1. 背景与目标

### 1.1 背景
M0 原型仅在前端内存演示签约与简单「待录入 / 已录入」备案状态，缺少合同参数可配置化与版本留痕、委托方双名称主数据引用（`P-05` / `#39`）、住建备案五态状态机与导出、公安备案只记状态登记、以及合同生命周期合法转移守卫。同时，参考仓库存在将付款方式（账期周期）与收款渠道混淆、写死合同默认常量、及未实现非季付拦截与未录入提醒的问题，需独立建模收口。

### 1.2 目标
1. **合同主数据与数值参数化（`#67`、`#38`、`#39`）**：建立合同主数据、复用 `P-05` 委托方双名称主数据（标「主体待核」）与可配合同参数体系（默认租期 1 年、季付、提前 15 天、押金 `1000.00`、日违约金 `2%`、逾期 10 天解约、7 天退押金、不满一月按一月算），业务逻辑零硬编码常量；严格分离 `paymentMethod` 与收款渠道。
2. **住建备案五态与导出提醒（`#68`）**：落地 `待录入 → 已录入 → 终审中 → 已备案 / 终审不通过` 五态状态机、乐观锁流水、脱敏资料导出及面向 `#23` 的未录入提醒触发点。
3. **公安备案只记状态（`#69`、`#34`）**：仅系统内登记状态与变更留痕，不对接公安平台、不做自动报送。
4. **合同生命周期状态入口（`#70`）**：固化 `在租 → 已续租 / 已终止 / 已解除` 合法转移及幂等解除守卫，向 `#64`–`#66` 提供解耦状态入口。

## 2. 范围与非目标

### 2.1 范围内（做）
- 合同参数模板（`ContractParameterConfig`）与版本变更流水、关联引用 `P-05` `EntrustParty` 主数据、电子合同抽象端口（`EContractAdapterPort`，M1 线下签+系统登记）。
- 签约创建、参数快照固化、个人租（`INDIVIDUAL`）与单位整租（`ENTERPRISE`）主数据及 `#70` 生命周期状态转移。
- 住建备案五态状态机、流转流水（`ContractHousingFilingLog`）、`version` CAS 乐观锁、脱敏导出及「签约后未录入」提醒扫描视图（供 `#23` 消费）。
- 公安备案只记状态接口与留痕流水（`ContractPoliceFilingLog`）。
- 对接 `P-02`（`CONTRACT_SCAN` 合同扫描件仅存 `fileId`）与 `P-03`（同事务及导出审计）。

### 2.2 非目标（不做）
- **不做账期出账与收款核销**：合同提供 `paymentMethod` 与参数快照给 `RQ-008`（`#71`–`#76`），不在本模块执行账期拆分、收款记账、减免或违约金计算。
- **不实现公安/政务对接与具体电子合同 SDK**：明确不对接住建/公安政务平台（`#34`），不实现具体电子签平台对接（`#38`），不做纸质件领用台账（`#14` RQ-007）。
- **不反向依赖下游流程**：`#70` 提供变更/解除/续租状态转移入口，不实现 `#64`/`#65`/`#66` 页面与 `#18` 退租结算；不重复建 `P-05` 外部与委托方主表（`EntrustParty`）、`P-02` 文件存储、`P-03` 审计底座或 `#23` 通知调度基建。
- **严禁引入不存在维度与改冻结路径**：严格「项目—楼栋—房间」（`PROJECT > BUILDING > ROOM`），绝无门店/城市/租户列；不修改 `http-envelope.ts`、`prisma.service.ts`、`money.ts`、`masked-placeholder.ts`、`scripts/ci/**`、`.github/**` 等冻结路径。

## 3. 角色与权限矩阵

### 3.1 主体边界与项目数据范围（对齐 `P-01`、`P-05`、`X-3-6` 与 `#22`）
- 内部角色复用 `P-01` §3.1：`InternalRoleCode = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER'`；外部主体 `CLIENT_READONLY`（委托方只读）与 `TENANT`（租客）归 `#22`（`P-05`）；主体类型 `ActorType = 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT' | 'SYSTEM'`。
- **认证通道隔离**：管理写与导出路由挂载 `P-05` `SharedStaffAndEntrustAuthGuard`（放行 `INTERNAL_STAFF` 与 `CLIENT_READONLY` 入矩阵鉴权，拒收 `TENANT` 返 `401 AUTH_UNAUTHORIZED`）`-> RbacPermissionGuard`（`CLIENT_READONLY` 写/导出返 `403 AUTH_FORBIDDEN`）`-> ProjectScopeGuard`；共享详情查询挂载 `SharedPropertyReadAuthGuard`（`TENANT` 仅允许 `GET /api/v1/contracts/:contractId` 查询本人有效合同，访他人合同或列表返 `403 AUTH_FORBIDDEN`）。
- **服务端归属反查与防存在性泄露（`#84`）**：携带 `contractId`、`roomId`、`paramConfigId` 的请求沿 `ROOM -> BUILDING -> PROJECT` 反查真实 `projectId` 并比对 `ProjectDataScope`；跨项目读写（含探测 `EXISTING` 与 `MISSING` 目标）统一返回 `403 AUTH_FORBIDDEN`，严禁返回 `404`，零写入。

### 3.2 角色 × 合同与备案操作权限矩阵（接入 `P-01` 单一数据源）
单元格严格取 `允许`（`ALLOW`）/ `拒绝`（`DENY`）/ `待确认`（`PENDING`），与 `P-01` §3.3 `contract:write` 保持一致并纳入 `P-01` §3.4 单一数据源（`PENDING` 严禁 `skip`/`todo`）：

| 子项与操作域 | 操作码（`operationCode`） | `LEASING` 租赁负责人 | `FINANCE` 财务 | `BUSINESS_MANAGER` 业务经理 | `REGIONAL_MANAGER` 分管/区域经理 | `CLIENT_READONLY` 委托方 | `TENANT` 租客（`#22`） | 依据与越权要点 |
|---|---|---|---|---|---|---|---|---|
| 合同与备案详情只读（`#67`–`#70`） | `contract:read` | 允许 | 允许 | 待确认 | 待确认 | 允许（只读） | 仅本人合同允许，余 `403` | 跨项目 `403`；PII 统一脱敏 |
| 签约、参数配置与状态变更（`#67`/`#70`） | `contract:write` | 允许 | 拒绝 | 待确认 | 待确认 | 拒绝 | 拒绝 | `P-01` §3.3、`#67`/`#70`；财务改付款方式 `403` |
| 住建备案状态推进（`#68`） | `contract:housing_filing` | 允许 | 拒绝 | 待确认 | 待确认 | 拒绝 | 拒绝 | `#68` AC-1；财务/委托方写 `403` |
| 住建备案录入资料导出（`#68`） | `contract:housing_filing_export` | 允许 | 拒绝 | 待确认 | 待确认 | 拒绝 | 拒绝 | `#68` AC-2；导前写 `P-03` 读审计 |
| 公安备案状态登记（`#69`） | `contract:police_filing` | 允许 | 拒绝 | 待确认 | 待确认 | 拒绝 | 拒绝 | `#69` AC-1；财务/委托方写 `403` |

- **付款方式 vs 收款渠道隔离权限（`#67` AC-2）**：`LEASING` 可在签约时选择 `Contract.paymentMethod`（`FINANCE` 改付款方式返 `403 AUTH_FORBIDDEN`）；`Collection.collectionChannel` 由 `FINANCE` 在 `#72` 收款接口登记（`LEASING` 写收款渠道返 `403 AUTH_FORBIDDEN`）。
- **幂等与脱敏红线**：全部写接口强制 `Idempotency-Key >= 16` 字符；导出文件及合同详情中承租人/同住人姓名、手机号、证件号统一经 `@sgx/domain-rules/masking` 脱敏，写回经 `masked-placeholder.ts` 拦截；签约无需内部审批流（`#38`）。

## 4. 业务规则（金额、账期、时区、舍入、边界日期）

### 4.1 合同数值参数化与金额精度规则（`#67`）
- **配置驱动、禁止业务常量硬编码**：业务服务与校验引擎禁止出现 `1000`、`2%`、`15`、`7`、`10` 等硬编码业务字面量，必须从 `ContractParameterConfig`（继承顺序 `PROJECT > BUILDING > ROOM` 可选覆盖或项目级默认配置）读取。签约时将有效参数完整快照至 `Contract` 行，避免后续调参回溯改变存量合同。
- **金额与比率精度**：`depositAmount`（默认配置 `'1000.00'`）、`monthlyRent`（来自 `RQ-003` `RoomPricing`）、`earnestAmount`（默认 `'500.00'`）全程使用 `@sgx/domain-rules/money` `Decimal(14,2)` 与 `ROUND_HALF_UP`；`overdueDailyRate`（默认 `'0.0200'`）使用 `Decimal(14,4)` 与 `ROUND_HALF_UP`，严禁浮点。

| 参数字段 | 类型与默认配置值（来自配置表） | 校验与边界规则 |
|---|---|---|
| `leaseTermMonths` | 正整数（默认配置 `12`，即 1 年） | 缺失/非正整数 → `400 CONTRACT_PARAM_REQUIRED` |
| `paymentMethod` | `QUARTERLY`（季付，`cycleMonths = 3`） | 空值 → `400 PAYMENT_METHOD_REQUIRED`；非季付（月付/半年付/年付）→ `400 PAYMENT_METHOD_UNSUPPORTED`（标「待确认」） |
| `payAheadDays` | 非负整数（默认配置 `15` 天） | 缺失/`< 0` → `400 CONTRACT_PARAM_REQUIRED` |
| `depositAmount` | `Decimal(14,2)`（默认配置 `'1000.00'`） | 缺失/`< 0` → `400 CONTRACT_PARAM_REQUIRED` |
| `overdueDailyRate` | `Decimal(14,4)`（默认配置 `'0.0200'`） | 缺失/`< 0` → `400 CONTRACT_PARAM_REQUIRED` |
| `terminationOverdueDays` | 正整数（默认配置 `10` 天） | 缺失/`<= 0` → `400 CONTRACT_PARAM_REQUIRED` |
| `depositRefundDays` | 正整数（默认配置 `7` 天） | 缺失/`<= 0` → `400 CONTRACT_PARAM_REQUIRED` |
| `roundPartialMonthUp` | `Boolean`（默认配置 `true`，不满一月按一月算） | 缺失 → `400 CONTRACT_PARAM_REQUIRED` |

- **出租方与委托方主体口径（`#38`、`#39`、`P-05`）**：出租方默认 `'美寓租行家'`（支持项目配置覆盖）；委托方主数据直接关联引用 `P-05` `EntrustParty`（`entrust_parties`：同时存口述名称 `'贵州科学城产业集团'` 与协议名称 `'贵阳高新智慧运营管理有限公司'` 并标 `PENDING_VERIFICATION` /「主体待核」），合同模板引用 `entrustPartyId` 与主数据，禁止写死主体名称。

### 4.2 时区、统一时钟与备案/生命周期边界
- 全模块禁止调用 `new Date()` / `Date.now()`，统一注入 `X-3-6` `ClockPort`（固定业务时钟 `2026-12-08`，业务时区 **`Asia/Shanghai`** UTC+8）；自然日均经 `parseIsoDateStrict` 校验，时间戳存 UTC `timestamptz`、按 `Asia/Shanghai` 展示与日切。
- **住建备案五态规则（`#68`）**：状态枚举 `PENDING_ENTRY`（待录入）→ `ENTERED`（已录入，须非空 `housingFilingNo`，空返 `400 FILING_NO_REQUIRED`）→ `UNDER_FINAL_REVIEW`（终审中）→ `FILED`（已备案，终态）/ `FINAL_REVIEW_REJECTED`（终审不通过，可修正备案号退回 `ENTERED`）；任何跳态（如 `PENDING_ENTRY` 直转 `FILED`、`ENTERED` 直转 `FILED`、对 `FILED` 再流转）统一返回 `409 FILING_TRANSITION_INVALID`。签约后处于 `PENDING_ENTRY` 的在租合同进入 `#23` 未录入提醒扫描集，同一 `Asia/Shanghai` 自然日窗口至多触发 `1` 次（幂等），离开 `PENDING_ENTRY` 即自动停止提醒。
- **公安备案只记状态（`#69`、`#34`）**：初始为空（`null`），仅系统内登记状态（支持 `#69` `'REGISTERED'` 已登记及 `#34` 预留五态同构枚举），非法状态值返回 `400 POLICE_FILING_STATUS_INVALID`，重复登记当前相同状态返回 `409 POLICE_FILING_ALREADY_SET`；明确不对接公安平台、不做自动报送与提醒。
- **合同生命周期边界（`#70`）**：`ACTIVE`（在租）合法转移至 `RENEWED`（已续租，生成新合同并关联 `renewedFromContractId`）、`TERMINATED`（已终止，由换房/退租结算完成触发）、`RESCINDED`（已解除）；对 `TERMINATED` 或 `RESCINDED` 合同再次发起续租返回 `409 CONTRACT_TERMINATED`；对已 `RESCINDED` 合同重复发起解除幂等返回 `200`（不重复写变更历史）；其余非法转移返回 `409 CONTRACT_STATUS_TRANSITION_INVALID`。

## 5. 数据模型与状态机

### 5.1 核心数据表（Prisma + PostgreSQL，严格三级归属）
遵循 `apps/api/prisma/schema.prisma` 红线：含 `projectId`（绝无门店/城市/租户列）；金额 `@db.Decimal(14,2)`、比率 `@db.Decimal(14,4)`；可并发主表带 `version Int @default(0)`；`scanFileId` 引用 `P-02`；委托方主数据复用 `P-05` `EntrustParty`（`entrust_parties`）：

| 模型 / 表名 | 核心字段与索引约束 | 归属子项与说明 |
|---|---|---|
| `ContractParameterConfig` (`contract_parameter_configs`) | `id` (UUID PK), `projectId` (UUID UNIQUE), `lessorName`, `entrustPartyId` (`UUID? FK -> P-05 EntrustParty.id`), `leaseTermMonths` (`Int`), `paymentMethod`, `payAheadDays` (`Int`), `depositAmount` (`Decimal(14,2)`), `overdueDailyRate` (`Decimal(14,4)`), `terminationOverdueDays` (`Int`), `depositRefundDays` (`Int`), `roundPartialMonthUp` (`Boolean`), `earnestAmount` (`Decimal(14,2)`), `version` (`Int @default(0)`), `updatedAt` | `#67` 合同参数配置表（及只追加 `ContractParameterRevision` 版本留痕表） |
| `Contract` (`contracts`) | `id` (UUID PK), `contractNo` (UNIQUE), `projectId` (UUID), `roomId` (FK), `tenantId` (UUID FK -> 承租人 `Tenant.id`，非多租户隔离列), `entrustPartyId` (`UUID FK -> P-05 EntrustParty.id`), `leaseMode` (`INDIVIDUAL \| ENTERPRISE`), `enterpriseName?`, `lessorNameSnapshot`, `signDate` (`Date`), `startDate` (`Date`), `endDate` (`Date`), `monthlyRent` (`Decimal(14,2)`), `unitPrice` (`Decimal(14,2)?`), `leaseTermMonths` (`Int`), `paymentMethod`, `payAheadDays` (`Int`), `depositAmount` (`Decimal(14,2)`), `overdueDailyRate` (`Decimal(14,4)`), `terminationOverdueDays` (`Int`), `depositRefundDays` (`Int`), `roundPartialMonthUp` (`Boolean`), `parameterConfigVersion` (`Int`), `parentContractId?` (UUID), `status` (`ACTIVE \| RENEWED \| TERMINATED \| RESCINDED`), `housingFilingStatus` (`PENDING_ENTRY \| ENTERED \| UNDER_FINAL_REVIEW \| FILED \| FINAL_REVIEW_REJECTED`), `housingFilingNo?`, `policeFilingStatus?`, `scanFileId?` (UUID UNIQUE), `version` (`Int @default(0)`), `createdAt`, `updatedAt`; `@@index([projectId, status, housingFilingStatus])`, `@@index([roomId, status])` | `#67`–`#70` 合同主表；部分唯一索引约束同一房间至多 1 份 `ACTIVE` 合同；含 `version` 乐观锁（与 `#68` 备案共用）；`scanFileId` 经 `P-02` `assertAndBindFile('CONTRACT_SCAN')` 防盗绑；不存 `collectionChannel`（属 `#72`） |
| `ContractHousingFilingLog` (`contract_housing_filing_logs`) | `id` (UUID PK), `projectId` (UUID), `contractId` (FK), `fromStatus`, `toStatus`, `filingNoSnapshot?`, `reason?`, `actorType`, `actorId`, `actorNameMasked`, `occurredAt` (`Timestamptz(6)`); `@@index([contractId, occurredAt(Asc)])` | `#68` 住建备案只追加流转流水表 |
| `ContractPoliceFilingLog` (`contract_police_filing_logs`) | `id` (UUID PK), `projectId` (UUID), `contractId` (FK), `fromStatus?`, `toStatus`, `reason?`, `actorType`, `actorId`, `actorNameMasked`, `occurredAt` (`Timestamptz(6)`); `@@index([contractId, occurredAt(Asc)])` | `#69` 公安备案只追加留痕流水表 |
| `ContractLifecycleLog` (`contract_lifecycle_logs`) | `id` (UUID PK), `projectId` (UUID), `contractId` (FK), `action` (`CREATE \| AMEND \| RENEW \| TERMINATE \| RESCIND`), `fromStatus?`, `toStatus`, `targetContractId?`, `reason`, `idempotencyKey`, `actorType`, `actorId`, `actorNameMasked`, `occurredAt` (`Timestamptz(6)`); `@@unique([contractId, idempotencyKey])` | `#70` 合同变更/解除/续租只追加生命周期流水 |

### 5.2 住建备案与合同生命周期状态机及并发锁模式
```text
住建备案五态（#68）：
  PENDING_ENTRY ──(录入备案号)──▶ ENTERED ──▶ UNDER_FINAL_REVIEW ──▶ FILED (已备案)
                                    ▲                 │
                                    └─(修正重录)── FINAL_REVIEW_REJECTED (终审不通过)

合同生命周期（#70）：
  ACTIVE (在租) ──▶ RENEWED (已续租, 生成新合同) / TERMINATED (已终止, 换房或退租完成) / RESCINDED (已解除, 重复解除幂等)
```
- **并发事务模式**：签约创建先校验 `Room.readiness === true`（未配完返 `409 ROOM_NOT_READY`）、`Room.status === 'AVAILABLE'`、`Tenant.stage === 'APPROVED'`（未通过终审返 `409 TENANT_NOT_APPROVED`）与「一家庭一间」（复用 `RQ-005`），并在单事务内依次执行 `SELECT pg_advisory_xact_lock(hashtext('room'), hashtext($roomId))`（与 `RQ-002`/`RQ-003`/`RQ-004` 共锁）及 `SELECT pg_advisory_xact_lock(hashtext('household_blind_index'), hashtext($projectId || ':' || $householdBlindIndex))`（与 `RQ-005` §5.2 同键同格式互斥），创建合同、快照参数、按需核销留房定金、锁定 `RoomPricing` 为 `LOCKED_BY_CONTRACT`、推进房态 `AVAILABLE -> OCCUPIED` 并写入 `P-03` 审计。备案状态推进、参数修改与生命周期变更均锁定 `pg_advisory_xact_lock(hashtext('contract'), hashtext($contractId))`（或 `'contract_param'`）+ `expectedVersion` CAS（冲突返 `409 VERSION_CONFLICT`）+ 同事务写流水与 `P-03` 审计。

## 6. 接口契约

### 6.1 核心 HTTP 接口与跨模块端口
全部 HTTP 接口复用冻结 `apps/api/src/common/http-envelope.ts`（金额/比率 JSON 传十进制字符串，拒收 `number`），全部写接口强制 `Idempotency-Key >= 16` 字符并标注 `P-03` `@RequireAudit(...)`（含幂等重放豁免）：

| 子项 | 方法与路径 | 鉴权与前置要求 | 请求体 / 查询参数（Zod 校验） | 成功响应与关键动作 |
|---|---|---|---|---|
| `#67` | `GET /api/v1/projects/:projectId/contract-params` / `PUT ...` | 写：`contract:write` + 幂等键 + 锁与 CAS + `@RequireAudit('contract:param_update')`；读：`contract:read` | `PUT`: `{ lessorName, entrustPartyId?, leaseTermMonths, paymentMethod, payAheadDays, depositAmount, overdueDailyRate, terminationOverdueDays, depositRefundDays, roundPartialMonthUp, reason, expectedVersion }` | `200`: 最新参数配置与版本流水 |
| `#67` | `POST /api/v1/projects/:projectId/contracts` / `GET /api/v1/contracts/:contractId` | 写：`contract:write` + 幂等键 + 锁与 CAS + `@RequireAudit(['contract:create', 'room:status_change'])`；读：`contract:read`（`TENANT` 仅本人） | `{ roomId, tenantId, entrustPartyId?, signDate, leaseMode, enterpriseName?, paymentMethod?, earnestApplied?, scanFileId? }` | `201` / `200`: 合同详情（含参数快照、`EntrustParty` 双名称与脱敏承租人） |
| `#68` | `POST /api/v1/contracts/:contractId/housing-filing/transitions` | `contract:housing_filing` + 幂等键 + 锁与 CAS + `@RequireAudit('contract:filing_status_change')` | `{ toStatus, filingNo?, reason?, expectedVersion }` | `200`: 更新后备案状态、最新 `version` 与流转流水 |
| `#68` | `GET /api/v1/projects/:projectId/contracts/housing-filing/export` | `SharedStaffAndEntrustAuthGuard` + `contract:housing_filing_export` + `ProjectScopeGuard` + `@RequireAudit('contract:housing_filing_export')` | 查询参数：`status?`, `signDateFrom?`, `signDateTo?` | `200`: 脱敏导出流/文件摘要（返前同步 `recordReadAccess`，空数据返空模板） |
| `#69` | `PUT /api/v1/contracts/:contractId/police-filing` | `contract:police_filing` + 幂等键 + 锁与 CAS + `@RequireAudit('contract:police_filing_change')` | `{ status, reason?, expectedVersion }` | `200`: 最新公安备案状态与留痕流水（无外部调用） |
| `#70` | `POST /api/v1/contracts/:contractId/lifecycle` | `contract:write` + 幂等键 + 锁与 CAS + `@RequireAudit(['contract:amend', 'contract:renew', 'contract:terminate', 'contract:rescind'])` | `{ action: 'AMEND'\|'RENEW'\|'TERMINATE'\|'RESCIND', reason, targetContractId?, expectedVersion }` | `200`: 合法流转后合同状态（重复解除幂等返 `200`） |

- **电子合同抽象端口（`#38`）**：`EContractAdapterPort`（`createDraft` / `getSigningStatus`），M1 默认注入 `OfflineRegistrationAdapter`，不绑定第三方电子合同厂商。
- **审计清单同步约定**：所有写动作同步写 `P-03` `AuditLogWriter.record(tx, event)`（`contract:housing_filing_export` 返前调用 `recordReadAccess`；非账务变更传 `money: null`，参数配置与状态前后值完整落于 `beforeSnapshot`/`afterSnapshot`）；PR 实施时将 `contract:param_update`、`contract:housing_filing_export`、`contract:police_filing_change`、`contract:terminate`、`contract:rescind` 同步补录至 `P-03` `REQUIRED_AUDITED_ACTIONS`。

### 6.2 业务错误码清单（复用 `P-01`–`P-03` / `RQ-002` / `RQ-005` 共有码）

| HTTP | `error.code` | 触发场景与对应子项 |
|---|---|---|
| `401` / `403` | `AUTH_UNAUTHORIZED` / `AUTH_FORBIDDEN` | 未登录/失效令牌、`TENANT` 访他人合同或内部接口、`FINANCE`/`CLIENT_READONLY` 越权写或改付款方式、跨项目探测（禁返 `404`） |
| `400` | `IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_TOO_SHORT` | 写接口缺失 `Idempotency-Key` 或 `< 16` 字符 |
| `400` | `CONTRACT_PARAM_REQUIRED` / `PAYMENT_METHOD_REQUIRED` / `PAYMENT_METHOD_UNSUPPORTED` | `#67` 必填参数为空 / 付款方式为空 / 非季付周期（待确认）；收款侧渠道空返 `400 COLLECTION_CHANNEL_REQUIRED`（`#72`） |
| `400` | `FILING_NO_REQUIRED` / `POLICE_FILING_STATUS_INVALID` | `#68` 推进 `已录入` 备案号为空 / `#69` 公安备案传入非法状态值 |
| `409` | `ROOM_NOT_READY` / `TENANT_NOT_APPROVED` / `HOUSEHOLD_ALREADY_HAS_ROOM` | `#67` 签约校验房间未配完 / 租客未通过住建终审 / 同家庭已有在租合同（复用 `RQ-002`/`RQ-005`） |
| `409` | `FILING_TRANSITION_INVALID` / `POLICE_FILING_ALREADY_SET` | `#68` 住建备案跳态（如 `待录入 -> 已备案`）/ `#69` 重复登记同一公安备案状态 |
| `409` | `CONTRACT_STATUS_TRANSITION_INVALID` / `CONTRACT_TERMINATED` | `#70` 合同非法转移 / 对已解除或已终止合同再次续租 |
| `409` | `VERSION_CONFLICT` / `CONFLICT` | `#68`–`#70` 乐观锁 `expectedVersion` 冲突或同幂等键异载荷冲突 |

## 7. 验收标准

以下条款在固定业务时钟 `2026-12-08`（`Asia/Shanghai`）、PostgreSQL 16 真库及「测试-勿用」前缀假数据下验证，严禁 `expect.soft`、`skip`/`todo` 或放宽断言：

- [ ] **AC-1 合同数值参数化与收款渠道隔离（`#67`、`#38`、`#39`）**：默认合同 `C-N1` 落库全部配置默认值（1 年、季付、提前 15 天、`1000.00`、`2%/天`、10 天、7 天、不满一月按一月），代码不含硬编码业务常量且参数变更版本留痕；空参数返 `400 CONTRACT_PARAM_REQUIRED`、空付款方式返 `400 PAYMENT_METHOD_REQUIRED`、非季付返 `400 PAYMENT_METHOD_UNSUPPORTED`；付款方式与收款渠道完全独立互不影响且跨角色写互拒 `403 AUTH_FORBIDDEN`；委托方双名称均存标「主体待核」。
- [ ] **AC-2 住建备案五态状态机与乐观锁（`#68`）**：`C-N1` 依序推进 `待录入 → 已录入 → 终审中 → 已备案`（另一单据至 `终审不通过`），每步含 `actor/time/before/after` 流水与 `P-03` 审计；跳过 `已录入` 直转 `已备案` 返 `409 FILING_TRANSITION_INVALID`；空备案号返 `400 FILING_NO_REQUIRED`；并发提交旧 `version` 返 `409 VERSION_CONFLICT`；财务/委托方返 `403 AUTH_FORBIDDEN`。
- [ ] **AC-3 备案资料导出与未录入提醒（`#68`）**：导出文件含合同/房间/租客字段且 PII 均经 `@sgx/domain-rules/masking` 脱敏（并写 `P-03` 审计）；空数据集输出空模板；签约后 `待录入` 合同可触发提醒且同一 `Asia/Shanghai` 自然日窗口内幂等仅触发 `1` 次。
- [ ] **AC-4 公安备案只记状态与合同生命周期转移（`#69`/`#70`）**：公安备案登记 `已登记` 只落状态与留痕（不调用外部平台），非法值返 `400 POLICE_FILING_STATUS_INVALID`，重复同状态返 `409 POLICE_FILING_ALREADY_SET`；`#70` 验证在租转 `已续租`、`已终止`、`已解除`，非法转移返 `409 CONTRACT_STATUS_TRANSITION_INVALID`，已解除合同再续租返 `409 CONTRACT_TERMINATED`，重复解除同一合同幂等返 `200`；核心模块变异测试分数 `>= 80%`。

| 子项 | 测试层级 | 建议路径与关键用例名 |
|---|---|---|
| `#67` | 单元 | `packages/domain-rules/test/contract-parameters.spec.ts`（`it('默认参数值全部来自配置')`、`it('参数版本变更留痕')`、`it('付款方式与收款渠道互不影响')`） |
| `#68` | 集成 | `apps/api/test/contract/housing-filing.spec.ts`（`it('五态流转与流水')`、`it('乐观锁冲突')`）；`apps/api/test/contract/housing-filing-export.spec.ts`（`it('导出字段齐全且脱敏')`）；`apps/api/test/notification/filing-reminder.spec.ts`（`it('同窗口幂等')`） |
| `#69` | 集成 | `apps/api/test/contract/police-filing.spec.ts`（`it('只记状态不对接平台')`） |
| `#70` | 单元 | `packages/domain-rules/test/contract-lifecycle.spec.ts`（`it('生命周期合法转移')`） |

## 8. 待确认项

以下未拍板口径在负责人确认前保持「待确认」，严禁写成业务硬断言或以 `skip`/`todo` 进测试：

| 编号 | 待确认项 | 关联 Issue | 确认前兜底约束 |
|---|---|---|---|
| `TBD-RQ006-01` | 非季付（月付 / 半年付 / 年付）账期推进规则是否启用及生效口径 | `#13`/`#67` | 仅启用 `QUARTERLY`（季付），其余返回 `400 PAYMENT_METHOD_UNSUPPORTED`，接口预留可扩展参数 |
| `TBD-RQ006-02` | 电子合同平台选型、签署后纸质件保留领用范围与住建备案超时提醒具体天数阈值 | `#38`/`#67`/`#68` | 默认线下签 + 系统登记并抽象 `EContractAdapterPort`；超时阈值走配置注入 |
| `TBD-RQ006-03` | 住建备案录入资料正式导出模板、字段清单及是否需脱敏/原件授权切换 | `#68` | 导出内部约定字段集且全量走 `masking.ts` 脱敏，不作为对外正式交付格式 |
| `TBD-RQ006-04` | 公安备案由谁申报、实际办理方式、最终状态枚举（五态 vs 单一已登记）、是否允许清空回 `null` 及是否提醒 | `#34`/`#69` | 只记状态不对接平台、不做提醒；支持 `REGISTERED` 与五态预留，确认前不放开清空回 `null` |
| `TBD-RQ006-05` | 委托方主体名称最终拍板（贵州科学城产业集团 vs 贵阳高新智慧运营管理有限公司）及各项目出租方名称可配清单 | `#39`/`#67` | 主数据两名称并存并标「主体待核」，出租方默认 `'美寓租行家'` |
| `TBD-RQ006-06` | §3.2 `BUSINESS_MANAGER`/`REGIONAL_MANAGER` 权限矩阵单元格及特殊合同解除审批是否接入复核 | `#51`/`#70` | 矩阵未确认单元格维持 `PENDING`，不硬编码角色判断 |

## 9. 影响面与回滚方案

### 9.1 影响面与单 PR 拆分计划
- **上下游影响**：消费 `RQ-002`、`RQ-003`、`RQ-005`（签约准入）、`P-01`–`P-03`、`X-3-6`；向 `RQ-004`（`#62`–`#66`）、`RQ-008`（`#71`–`#76`）、`RQ-011`（`#77`–`#80`）、`#23`（未录入提醒）与 `#14` RQ-007 提供合同主数据与生命周期入口。
- **单 PR 拆分（每 PR ≤ 400 行、迁移/金额/权限/并发不混提）**：
  1. **PR-1（本 Spec，纯文档）**：仅新增 `docs/specs/RQ-006-contract-filing.md`。
  2. **PR-2（纯领域规则）**：`packages/domain-rules/src/{contract-parameters,contract-lifecycle,housing-filing}.ts` 及对应纯单测。
  3. **PR-3（纯数据库迁移）**：新增 §5.1 的 6 张增量表及索引约束（不改存量表）。
  4. **PR-4（`#67`/`#70` 合同主数据、参数化签约与生命周期 API + 真 PG 集成测试，依赖 CI PG 16 前置 PR）**。
  5. **PR-5（`#68`/`#69` 住建五态、导出/提醒视图与公安备案 API + 真 PG 集成测试，依赖 CI PG 16 前置 PR）**。
  6. **PR-6（前端真实 API 接入）**：`NEXT_PUBLIC_PROTOTYPE_MODE=false` 时接通 `/contracts`、`/contracts/new`、`/contracts/[contractId]` 并同步更新前端选择器测试。

### 9.2 回滚方案
- **Spec 与代码回滚**：纯文档与按 PR 拆分的领域/后端模块均独立收口，直接 `git revert` 对应 PR 即可零副作用回滚（不改冻结路径；若删除只增不减测试目录文件须获负责人 `allowlist.json` 批准）；6 张 Prisma 表均为纯增量表，回滚代码后保留空表无副作用，清理走独立迁移 PR；CloudBase 测试环境切回 `NEXT_PUBLIC_PROTOTYPE_MODE=true` 或上一云托管版本并复跑冒烟验证（`/` 跳转 `/dashboard`、`/dashboard`、`/favicon.ico` 与 `X-Robots-Tag: noindex, nofollow`）。
