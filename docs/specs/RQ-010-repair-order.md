# RQ-010 报修工单规格说明

> - 需求编号：`RQ-010`（所属里程碑：`M1 交付（2026-12-15）` | 优先级：`P1`）
> - 关联 Issue：`#17`（主交付：报修闭环与责任方判定）；联动决策：`#33`（物业日常范围待确认）；被依赖：`#21`（RQ-014 租客手机端报修入口）、`#19`（RQ-012 委托方维修安全只读）
> - 协同底座与上游：`P-01`（`docs/specs/P-01-internal-auth-rbac.md`，`#51`/`#84`）、`P-02`（`docs/specs/P-02-file-storage.md`，`#50`）、`P-03`（`docs/specs/P-03-audit-log.md`，`#52`/`#85`）、`P-05`（`docs/specs/P-05-external-subject-auth.md`，`#22`）、`X-3-6`（`docs/specs/X-3-6-test-infrastructure.md`，`#53`/`#86`）、`#15`/`RQ-008`（账单口径冲突参照）、`#24`（工程与安全红线）
> - 依据：`AGENTS.md`、《时光序新系统-交接文档》RQ-010 / §1.3 / §4.2 / §7.2 / §10，以及 `apps/api/prisma/schema.prisma`、`packages/domain-rules/src/{money,clock,masking,masked-placeholder}.ts`

## 1. 背景与目标

### 1.1 背景
交接文档 RQ-010 属于「三档复用：改造」模块：可复用参考工单概念及 `WorkOrderSource.WECHAT_TENANT` 枚举（为租客端预留的工单来源），需新建「责任方判定 → 维修费业务记录」能力。当前存在两处边界与冲突必须在规格层收口：① 交接文档 RQ-010 提及维修费「进租客账单」，而 RQ-008 写「只作业务记录」（`#17` 已明确暂按只作业务记录实现、是否进账单标待确认）；② `#33` 物业日常（保洁、安保门禁、公区巡检、设备维保）范围未定，不阻塞 M1 报修闭环。

### 1.2 目标
1. 建立「待受理 → 处理中 → 已完成」租客报修工单闭环与 `WorkOrderSource.WECHAT_TENANT` / 内部代录双来源模型，**工单核心不依赖 `#21` 租客端先行落地**。
2. 落地责任方判定（`租客责任` / `其他公司承担`，含 `who / when / 理由`）与 `Decimal(14,2)` 维修费业务记录，严守「仅记录、不生成租客账单行」口径，未判定责任方不得完结工单。
3. 全量复用 `P-01` RBAC 与项目范围、`P-02` `REPAIR_PHOTO` 附件底座、`P-03` 同事务审计、`P-05` 外部主体隔离与 `X-3-6` 固定业务时钟（`2026-12-08`，`Asia/Shanghai`）。

## 2. 范围与非目标

### 2.1 范围内（做）
- 报修工单主表（`WorkOrder`）与附件关联表（`WorkOrderAttachment`），含 `orderCategory` 类型扩展位（本期仅实现 `REPAIR`）。
- 报修提交（支持 `WECHAT_TENANT` 与内部代录）、受理、责任方判定、维修费业务记录（`Decimal(14,2)`）、完工闭环及全程查询。
- 报修现场照片与完工照片统一通过 `P-02` `FileAssetBindingService` 绑定 `fileId`（`bizType = 'REPAIR_PHOTO'`）。
- 并发锁（`pg_advisory_xact_lock` + `version` CAS）、写接口强幂等（`Idempotency-Key >= 16`）、`P-03` 同事务审计留痕及统一脱敏。

### 2.2 非目标（不做）
- **不做 `#21` 租客手机端入口本身**：`#17` 核心工单不依赖 `#21`（RQ-014）；`#21` 仅在 M2 提供租客手机端报修 UI 与外部入口调用本域服务。
- **不做物业日常工单（`#33`）**：保洁、安保门禁、公区巡检、设备维保全部标「待确认」（`#33`），本期默认只做租客报修闭环，仅预留模型扩展位。
- **不生成租客账单行与退租扣款**：本模块删除「维修费进租客账单」验收；「小修免费 / 大修收费」的金额阈值、责任判定细则、审批确认、账单科目与幂等窗口全部标「待确认」，拍板后另立 Issue 实现。
- **严禁引入不存在维度与改冻结路径**：严格「项目—楼栋—房间」（`PROJECT > BUILDING > ROOM`），绝无门店/城市/多租户隔离列；不修改 `http-envelope.ts`、`prisma.service.ts`、`money.ts`、`masked-placeholder.ts`、`scripts/ci/**`、`.github/**` 等冻结路径。

## 3. 角色与权限矩阵

### 3.1 主体边界与认证通道隔离（对齐 `P-01`、`P-05`、`#84`）
- 复用 `P-01` §3.1 `ActorType = 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT' | 'SYSTEM'`、`InternalRoleCode = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER'` 与 `ExternalSubjectRoleCode = 'CLIENT_READONLY' | 'TENANT'`。
- **物业负责人角色衔接**：`#17` 提及「物业负责人」，而 `P-01` §3.1 当前仅固化 4 类内部角色、`PROPERTY` 是否新增列于 `P-01` `TBD-AUTH-03`；拍板前由 `LEASING`（租赁负责人）承载 `repair:handle`（对齐 `P-01` §3.3），`PROPERTY` 角色待拍板后经独立 PR 映射接入。
- **三通道认证隔离**：
  - 内部代录写路由挂载 `P-01` `InternalAuthGuard`（拒收一切 `EXTERNAL_SUBJECT` 返 `401 AUTH_UNAUTHORIZED`）。
  - 项目工单共享查询与管理处理路由（`/api/v1/projects/:projectId/repairs/**`）挂载 `P-05` `SharedStaffAndEntrustAuthGuard`（放行 `INTERNAL_STAFF` 与 `CLIENT_READONLY`，拒收 `TENANT` 返 `401 AUTH_UNAUTHORIZED`）`-> RbacPermissionGuard -> ProjectScopeGuard`。
  - 租客端路由（`/api/v1/tenant-portal/repairs/**`，供 `#21` 对接）挂载 `P-05` `ExternalAuthGuard`（`@AllowExternalRoles('TENANT')`，拒收 `INTERNAL_STAFF` 返 `401`，拒收 `CLIENT_READONLY` 返 `403`）。
- **防存在性泄露（`#84`）**：内部员工与 `CLIENT_READONLY` 沿 `WorkOrder -> roomId -> Building -> Project` 反查归属 `projectId`，跨项目探测 `EXISTING` / `MISSING` 工单 ID 统一返回 `403 AUTH_FORBIDDEN`（禁返 `404`）；`TENANT` 强绑定 `actor.tenantProfileId`，访问他人或跨租客工单（含不存在 ID）统一返回 `403 AUTH_FORBIDDEN`。

### 3.2 角色 × 报修操作权限矩阵（接入 `P-01` §3.3 单一数据源）
单元格严格取 `允许`（`ALLOW`）/ `拒绝`（`DENY`）/ `待确认`（`PENDING`），对齐 `P-01` §3.3 `repair:handle`：

| 操作域 | 操作码（`operationCode`） | `LEASING` 租赁负责人 | `FINANCE` 财务 | `BUSINESS_MANAGER` 业务经理 | `REGIONAL_MANAGER` 分管/区域经理 | `CLIENT_READONLY` 委托方 | `TENANT` 租客（`#22`） | 依据与越权要点 |
|---|---|---|---|---|---|---|---|---|
| 工单查询（项目级） | `repair:read` | 允许 | 待确认 | 待确认 | 待确认 | 允许（只读） | 拒绝（走本人端口） | `requiresProjectScope: true`；委托方仅看本项目维修安全摘要 |
| 内部代录建单 | `repair:create_internal` | 允许 | 拒绝 | 待确认 | 待确认 | 拒绝 | 拒绝 | `InternalAuthGuard`；财务/委托方写 `403` |
| 受理与完结处理 | `repair:handle` | 允许 | 拒绝 | 待确认 | 待确认 | 拒绝 | 拒绝 | 对齐 `P-01` §3.3；财务返回 `403 AUTH_FORBIDDEN` |
| 责任方判定与记费 | `repair:judge_responsibility` | 允许 | 拒绝 | 待确认 | 待确认 | 拒绝 | 拒绝 | `#17` 验收项 2；租客只读、财务 `403` |
| 租客提交报修（`#21`） | `repair:tenant_submit` | 不适用 | 不适用 | 不适用 | 不适用 | 拒绝（`403`） | 允许（仅本人房间） | 强校验房间归属本人有效合同；跨租客 `403` |
| 租客查看本人报修 | `repair:tenant_read` | 不适用 | 不适用 | 不适用 | 不适用 | 拒绝（`403`） | 允许（仅本人） | 仅含脱敏处理人信息与本人报修详情 |

## 4. 业务规则（金额、账期、时区、舍入、边界日期）

### 4.1 报修受理、责任方判定与维修费口径
- **必填描述拦截**：提交报修时 `description` 经 trim 后为空或缺失，返回 `400 WORK_ORDER_DESC_REQUIRED`，零写入。
- **责任方判定规则**：
  - 候选枚举：`TENANT_LIABILITY`（租客责任）/ `COMPANY_LIABILITY`（其他公司承担）。
  - 判定留痕必含：`who`（`judgedByActorType`、`judgedByActorId`、经 `maskName` 脱敏的 `judgedByName`）、`when`（`judgedAt` UTC `timestamptz`）、`reason`（非空理由）及可选 `repairFeeAmount`。
  - **完结前置门禁**：`IN_PROGRESS -> COMPLETED` 前必须已存在 `responsibilityType`；未判定责任方直接请求完结，返回 `400 RESPONSIBILITY_REQUIRED`。
  - **幂等与重复判定**：同一工单携带相同 `Idempotency-Key` 重放返回首次同一结果；若已判定责任方后以不同 `Idempotency-Key` 提交**完全相同**的 `(responsibilityType, repairFeeAmount, reason)`，幂等返回当前工单快照（不重复写审计）；若在 `COMPLETED` 后改判或与已有判定不一致且携带过期 `expectedVersion`，返回 `409 CONFLICT`。
- **维修费精度与不进账单红线（修 `#17` 矛盾）**：
  - `repairFeeAmount` 全程经 `@sgx/domain-rules/money`（`toMoneyStr` / `compareMoney`）处理，精度 `Decimal(14,2)`、舍入 `ROUND_HALF_UP`，严禁浮点运算。
  - **负数拦截**：`repairFeeAmount < 0`（或格式非法）返回 `400 INVALID_AMOUNT`；`0.00` 或正数允许落库记录。
  - **绝不生成账单行**：无论是 `TENANT_LIABILITY` 还是 `COMPANY_LIABILITY`，`repairFeeAmount` **仅作工单业务记录，绝不调用 RQ-008 生成租客账单行（`Bill` / `BillLine`），也不触发 RQ-011 退租扣款**；待 `#17` 冲突拍板后再按新 Issue 立项。

### 4.2 账期、时区、统一时钟与脱敏红线
- **账期适用性**：本模块不执行租金账期切分、押金/定金抵扣或逾期违约金计算。
- **时区与统一时钟**：`submittedAt`、`acceptedAt`、`judgedAt`、`completedAt` 一律以 **UTC** 存 PostgreSQL `timestamptz`，API 输出 ISO-8601 UTC 字符串及 `Asia/Shanghai`（UTC+8）展示时间；模块内严禁裸调 `new Date()` / `Date.now()`，统一注入 `X-3-6` `ClockPort`（测试固定业务时钟 `2026-12-08`）。
- **强幂等与脱敏**：全部写接口强制校验请求头 `Idempotency-Key >= 16` 字符（缺失 `400 IDEMPOTENCY_KEY_REQUIRED`、`< 16` 返 `400 IDEMPOTENCY_KEY_TOO_SHORT`）；报修人、受理人、判定人姓名与手机号展示经 `@sgx/domain-rules/masking` 脱敏，写回经 `masked-placeholder.ts` 拦截掩码占位，测试数据统一带「测试-勿用」前缀。

## 5. 数据模型与状态机

### 5.1 核心数据表（Prisma + PostgreSQL，严格三级归属）
遵循 `apps/api/prisma/schema.prisma` 红线：仅按 `projectId` / `buildingId` / `roomId` 归属（绝无门店/城市/多租户列）；金额 `@db.Decimal(14,2)`；主表携带 `version Int @default(0)`：

| 模型 / 表名 | 核心字段与索引约束 | 用途与红线 |
|---|---|---|
| `WorkOrder` (`work_orders`) | `id` (UUID PK), `orderNo` (`UNIQUE`), `orderCategory` (`WorkOrderCategory`, 默认 `REPAIR`, 预留 `#33` 扩展), `source` (`WorkOrderSource`: `WECHAT_TENANT \| INTERNAL_STAFF`), `status` (`WorkOrderStatus`, 默认 `PENDING_ACCEPTANCE`), `projectId` (UUID), `buildingId` (UUID), `roomId` (UUID), `contractId?` (UUID), `tenantProfileId?` (UUID), `description` (Text), `responsibilityType?` (`WorkOrderResponsibility`: `TENANT_LIABILITY \| COMPANY_LIABILITY`), `responsibilityReason?` (Text), `judgedByActorType?` (`ActorType`), `judgedByActorId?` (`String`), `judgedByNameMasked?` (`String`), `judgedAt?` (`timestamptz`), `repairFeeAmount` (`Decimal? @db.Decimal(14,2)`), `assignedStaffId?` (UUID), `submittedByActorType` (`ActorType`), `submittedByActorId` (`String`), `submittedAt` (`timestamptz`), `acceptedAt?` (`timestamptz`), `completedAt?` (`timestamptz`), `completionNote?` (Text), `idempotencyKey` (`String`), `version` (`Int @default(0)`), `createdAt`, `updatedAt`; `@@unique([projectId, submittedByActorType, submittedByActorId, idempotencyKey])`, `@@index([projectId, status, submittedAt(Desc)])`, `@@index([roomId, status])`, `@@index([tenantProfileId, submittedAt(Desc)])` | 报修工单主表；预留 `orderCategory` 不实现日常工单；`repairFeeAmount` 仅作业务记录 |
| `WorkOrderAttachment` (`work_order_attachments`) | `id` (UUID PK), `workOrderId` (FK -> `WorkOrder.id`), `projectId` (UUID), `fileId` (UUID `UNIQUE`), `stage` (`'REPORT' \| 'COMPLETION'`), `createdAt`; `@@index([workOrderId, stage])` | 报修现场/完工照片关联表；仅引用 `P-02` `FileAsset.id`，禁止存储 `objectKey` |

- **并发写事务模式**：工单受理、责任方判定与完结均在同一 `prisma.$transaction` 内执行 `SELECT pg_advisory_xact_lock(hashtext('work_order'), hashtext($orderId))` → `where: { id: orderId, version: expectedVersion }` CAS 更新 → 附件绑定调用 `P-02` `FileAssetBindingService.assertAndBindFile(tx, { fileId, projectId, roomId, expectedBizType: 'REPAIR_PHOTO', bizRefId: orderId })` → 同事务调用 `P-03` `AuditLogWriter.record(tx, event)`（`resourceType: 'REPAIR'`）。

### 5.2 状态机定义（`WorkOrderStatus`）
- `PENDING_ACCEPTANCE`（待受理） → `IN_PROGRESS`（处理中）：由有 `repair:handle` 权限的内部员工受理并记录 `acceptedAt`、`assignedStaffId`。
- `IN_PROGRESS`（处理中） → `COMPLETED`（已完成，**终态不可逆**）：前置条件为 `responsibilityType !== null`（否则返 `400 RESPONSIBILITY_REQUIRED`），记录 `completedAt`、`completionNote?` 及可选完工照片绑定。
- 责任方判定允许在 `IN_PROGRESS` 状态执行；在 `PENDING_ACCEPTANCE` 直接完结或 `COMPLETED` 后重复推进状态均返回 `409 CONFLICT`。

## 6. 接口契约

### 6.1 统一响应信封与 HTTP 接口清单
全部接口复用冻结文件 `apps/api/src/common/http-envelope.ts`（`{ success, data, meta }`），鉴权与领域拒绝显式抛出 `DomainHttpException`：

| 方法与路径 | 鉴权与前置要求 | 请求参数 / 体（Zod 校验） | 成功响应 `data` |
|---|---|---|---|
| `POST /api/v1/tenant-portal/repairs` | `ExternalAuthGuard`（`TENANT`）+ `repair:tenant_submit` + `Idempotency-Key >= 16` | `{ roomId, description, photoFileIds?: string[] }` | `201`: 工单脱敏摘要（`source: 'WECHAT_TENANT'`, `status: 'PENDING_ACCEPTANCE'`, `version: 0`） |
| `GET /api/v1/tenant-portal/repairs` / `/:orderId` | `ExternalAuthGuard`（`TENANT`）+ `repair:tenant_read` | `status?`, `page`, `pageSize` / `orderId` | `200`: 仅本人报修列表/详情（跨租客返 `403`） |
| `POST /api/v1/projects/:projectId/repairs` | `InternalAuthGuard` + `repair:create_internal` + `ProjectScopeGuard` + `Idempotency-Key >= 16` | `{ roomId, description, source?: 'INTERNAL_STAFF', photoFileIds?: string[] }` | `201`: 工单脱敏摘要（支撑无 `#21` 独立验收） |
| `GET /api/v1/projects/:projectId/repairs` / `/:orderId` | `SharedStaffAndEntrustAuthGuard` + `repair:read` + `ProjectScopeGuard` | `status?`, `roomId?`, `responsibilityType?`, `page`, `pageSize` | `200`: 脱敏工单列表/详情（含 `repairFeeAmount` 字符串与 `who/when/reason`） |
| `POST /api/v1/projects/:projectId/repairs/:orderId/accept` | `SharedStaffAndEntrustAuthGuard` + `repair:handle` + `ProjectScopeGuard` + `Idempotency-Key >= 16` + 锁/CAS | `{ expectedVersion: number }` | `200`: `{ orderId, status: 'IN_PROGRESS', acceptedAt, version }` |
| `POST /api/v1/projects/:projectId/repairs/:orderId/responsibility` | `SharedStaffAndEntrustAuthGuard` + `repair:judge_responsibility` + `ProjectScopeGuard` + `Idempotency-Key >= 16` + 锁/CAS | `{ responsibilityType: 'TENANT_LIABILITY' \| 'COMPANY_LIABILITY', reason: string, repairFeeAmount?: string, expectedVersion: number }` | `200`: 含 `who / when / reason` 与 `repairFeeAmount`（不生成账单行） |
| `POST /api/v1/projects/:projectId/repairs/:orderId/complete` | `SharedStaffAndEntrustAuthGuard` + `repair:handle` + `ProjectScopeGuard` + `Idempotency-Key >= 16` + 锁/CAS | `{ completionNote?: string, photoFileIds?: string[], expectedVersion: number }` | `200`: `{ orderId, status: 'COMPLETED', completedAt, version }` |

### 6.2 统一错误码与 `P-03` 审计接入
- **错误码**：复用 `401 AUTH_UNAUTHORIZED`/`AUTH_TOKEN_EXPIRED`/`AUTH_SESSION_REVOKED`、`403 AUTH_FORBIDDEN`、`400 IDEMPOTENCY_KEY_REQUIRED`/`IDEMPOTENCY_KEY_TOO_SHORT`、`409 CONFLICT`、`403 FILE_SCAN_PENDING`/`FILE_INFECTED_QUARANTINED`（`P-02`）、`500 AUDIT_WRITE_FAILED`（`P-03`）；新增/引用业务码：`400 WORK_ORDER_DESC_REQUIRED`（描述为空）、`400 RESPONSIBILITY_REQUIRED`（未判责任方试图完结）、`400 INVALID_AMOUNT`（维修费为负或非法）、`404 WORK_ORDER_NOT_FOUND`（仅限已授权项目/本人作用域内查库缺失）。
- **`P-03` 审计**：所有写路由标注 `@RequireAudit(...)` 并登记 `REQUIRED_AUDITED_ACTIONS`：`repair:create`、`repair:accept`、`repair:judge_responsibility`、`repair:complete`（`resourceType: 'REPAIR'`；`repairFeeAmount` 非账单应收变更，审计 `money` 传 `null`，金额记录于 `afterSnapshot.repairFeeAmount`）。

## 7. 验收标准

以下条款在固定业务时钟 `2026-12-08`（`Asia/Shanghai`）、PostgreSQL 16 真库及「测试-勿用」前缀假数据（如 `测试-勿用·租客甲`、房间 `15-01-01`、`测试-勿用·报修单-01`）下验证，严禁 `skip`/`todo`/`expect.soft`：

- [ ] **AC-1 报修到完成闭环（`#17` 验收项 1）**：`apps/api/test/work-order/repair-flow.spec.ts` → `it('报修到完成闭环')` 验证：`WECHAT_TENANT` 与内部代录建单后状态依次流转 `待受理 -> 处理中 -> 已完成` 且全程可查；同 `Idempotency-Key` 重放不重复建单；无描述返 `400 WORK_ORDER_DESC_REQUIRED`；未判责任方完结返 `400 RESPONSIBILITY_REQUIRED`；财务操作返 `403 AUTH_FORBIDDEN`。
- [ ] **AC-2 责任方判定与维修费口径（`#17` 验收项 2）**：`apps/api/test/work-order/repair-responsibility.spec.ts` → `it('租客责任只记录不进账单')` 与 `it('非租客责任不生成账单行')` 验证：判定结果含 `who / when / 理由`；`租客责任` 与 `其他公司承担` 均只记录 `Decimal(14,2)` 金额字段且**零新增 `Bill` / `BillLine`**；同一工单重复判定同结果幂等；维修金额负数返 `400 INVALID_AMOUNT`；`TENANT` 只读、财务返 `403 AUTH_FORBIDDEN`。
- [ ] **AC-3 附件 `P-02` 联动与并发保护**：现场/完工照片仅绑定 `bizType = 'REPAIR_PHOTO'` 且 `scanStatus = 'CLEAN'` 的 `fileId`（`PENDING_SCAN` 返 `403 FILE_SCAN_PENDING`，跨单据盗绑返 `409 CONFLICT`）；并发受理/判定/完结受 `pg_advisory_xact_lock` + `version` CAS 保护，写接口缺/短 `Idempotency-Key` 返 `400`。
- [ ] **AC-4 权限隔离、防存在性泄露、审计与脱敏**：`CLIENT_READONLY` 仅本项目只读、写操作返 `403`；`TENANT` 仅操作本人报修、跨租客返 `403`；跨项目探测 `EXISTING`/`MISSING` 工单均返同构 `403 AUTH_FORBIDDEN`；全部写操作同事务写 `P-03` 审计（失败回滚）；展示经 `@sgx/domain-rules/masking` 脱敏。

## 8. 待确认项

| 编号 | 待确认项 | 关联 Issue | 确认前兜底约束 |
|---|---|---|---|
| `TBD-RQ010-01` | 维修费到底「进租客账单 / 退租扣款」还是「只作业务记录」，以及「小修免费 / 大修收费」的金额阈值、责任判定细则、审批确认、账单科目与幂等窗口 | `#17` / `RQ-008` | 按 `#17` 当前口径仅作 `Decimal(14,2)` 业务记录，绝不生成账单行；拍板后另立 Issue 实施 |
| `TBD-RQ010-02` | 物业日常（保洁、安保门禁、公区巡检、设备维保）是否纳入本期及工单类型扩展规则 | `#33` / `#17` | 默认只做租客报修闭环；模型预留 `orderCategory` 扩展位，不实现日常工单 |
| `TBD-RQ010-03` | 是否在内部角色新增 `PROPERTY`（物业负责人）及 `BUSINESS_MANAGER`/`REGIONAL_MANAGER` 对 `repair:*` 的权限决策 | `#17` / `#33` / `P-01` | 暂由 `LEASING` 承载 `repair:handle`，未决角色保持矩阵 `PENDING` |
| `TBD-RQ010-04` | 工单处于 `IN_PROGRESS` 时是否允许改判已提交的责任方或修正维修费记录；租客是否可撤销尚处于 `PENDING_ACCEPTANCE` 的报修单 | `#17` | 相同判定结果幂等返回，不一致或 `COMPLETED` 后改判返 `409 CONFLICT` |
| `TBD-RQ010-05` | 单张报修单允许附带照片数量上限、是否允许纯文字无图报修及完工照片是否必填 | `#17` / `#50` | 照片列表选填（`photoFileIds?: string[]`），上限通过配置注入不写死 |

## 9. 影响面与回滚方案

### 9.1 影响面与单 PR 拆分计划
严格遵守「一个 PR 只做一件事、迁移/权限/业务不混提、有效改动 ≤ 400 行」：
- **PR-1（本 Spec，纯文档）**：仅新增 `docs/specs/RQ-010-repair-order.md`，零代码影响。
- **PR-2（数据迁移）**：新增 `work_orders`、`work_order_attachments` 表及工单枚举，不改动存量业务表。
- **PR-3（工单核心域服务、状态机与单测/真 PG 集成测试）**：实现 `apps/api/src/work-order/`，不依赖 `#21` 先行落地，含 `repair-flow.spec.ts`、`repair-responsibility.spec.ts` 及 `P-02`/`P-03` 联动集成测试（依赖 `#53` CI PG 16 环境、`P-02` 与 `P-03`）。
- **PR-4（权限矩阵与外部主体入口对接）**：接入 `permission-matrix.spec.ts` 探针，并供 `#21` 租客端与 `#19` 委托方只读视图消费（依赖 `P-01` 与 `P-05`）。

### 9.2 回滚方案
- **Spec 与代码回滚**：纯文档及 `apps/api/src/work-order/` 收口模块按单 PR 粒度 `git revert` 即可卸载，零影响既有房源、合同与账单主流程；测试环境按规范执行冒烟校验（`/`、`/dashboard`、`/favicon.ico` 与 `X-Robots-Tag: noindex, nofollow`）。
- **数据库回滚**：`work_orders` 与 `work_order_attachments` 为纯增量表，回滚业务代码后保留空表零副作用；确需清表须经独立迁移 PR 执行。
