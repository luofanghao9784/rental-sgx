# P-05 外部主体表与外部认证 Guard 规格说明

> - 需求编号：`P-05`（跨需求基建：外部主体表 + 外部认证 Guard，RQ-012 + RQ-014 合并立项）
> - 关联 Issue：`#22`（主交付，P1）；协同决策：`#25`（租客线上付款免审）、`#26`（委托方查看证件原件默认关闭）、`#29`（G-022 出租率目标）、`#39`（委托方主体名称待核）
> - 所属里程碑：`M1 交付（2026-12-15）`
> - 协同底座：`#51`/`#84`（`docs/specs/P-01-internal-auth-rbac.md`）、`#50`（`docs/specs/P-02-file-storage.md`）、`#52`/`#85`（`docs/specs/P-03-audit-log.md`）、`#23`（`docs/specs/P-04-notification-scheduler.md`）、`#53`/`#86`（`docs/specs/X-3-6-test-infrastructure.md`）、`#82`（PII 脱敏与加密）
> - 被依赖：`#19`（RQ-012 委托方只读账号，M2）、`#21`（RQ-014 租客手机端，M2），并向 `#9`/`#10`/`#12`/`#50`/`#52` 提供共享认证 Guard
> - 依据：`AGENTS.md`、《时光序新系统-交接文档》§8.2 建议① / §4.2-7 / §4.2-9 / §4.3.3 / §7.1 / §10，以及既有代码契约 `apps/api/src/common/http-envelope.ts`、`apps/api/prisma/schema.prisma`、`packages/domain-rules/src/money.ts`、`packages/domain-rules/src/clock.ts`、`packages/domain-rules/src/masking.ts`、`packages/domain-rules/src/masked-placeholder.ts`。

## 1. 背景与目标

### 1.1 背景
交接文档 §8.2 建议①明确将租客手机端（`RQ-014` `#21`）与委托方只读账号（`RQ-012` `#19`）合并立项为统一外部主体认证底座。既有参考模型强绑定内部员工表（`CompanyMember` + `employmentStatus`），且委托方仅有 `counterpartyType='LANDLORD'` 字符串快照而无主数据、主体名称尚存分歧（`#39`）；若为租客端与委托方各建一套认证体系或将其混入内部员工表，会造成重复建设与越权隔离失控。

### 1.2 目标
1. 建立独立于内部员工表的 `ExternalSubjectAccount`、`ExternalSubjectProjectScope`、`ExternalSubjectSession` 与 `EntrustParty` 主数据模型，同时承载 `CLIENT_READONLY`（委托方只读）与 `TENANT`（租客）两类外部主体。
2. 建立与 `P-01` `InternalAuthGuard` 并行隔离的 `ExternalAuthGuard` 及跨主体共享认证 Guard（`SharedStaffAndEntrustAuthGuard`、`SharedPropertyReadAuthGuard`），以独立 JWT `aud` 杜绝令牌混用，并统一导出 `request.actor` 上下文。
3. 固化委托方只读与原件双闸开关（`entrustCanViewOriginalDocs` 默认 `false`，`#26`）、租客六件事自服务隔离边界与线上付款免审开关（`tenantOnlinePaymentExemptApproval` 默认 `true`，`#25`）、强幂等（`>= 16` 字符）与统一脱敏红线。

## 2. 范围与非目标

### 2.1 范围内（做）
- 外部主体账号、会话轮换/撤销、项目级授权与委托方双名称主数据（`#39`）持久化模型与管理接口。
- 外部认证登录/刷新/登出/身份自查端点与三类 Guard：`ExternalAuthGuard`、`SharedStaffAndEntrustAuthGuard`、`SharedPropertyReadAuthGuard`。
- 外部主体能力边界开关（`entrustCanViewOriginalDocs`、`tenantOnlinePaymentExemptApproval`）契约及 `#84` 跨主体越权隔离验证。

### 2.2 范围外（不做）
- **不做 `#19` 与 `#21` 完整业务前端与下游报表页面**：不实现委托方 5-sheet Excel 导出界面与租客手机端 6 个完整 UI 页面（仅定义认证、权限范围、业务开关与跨主体边界契约）。
- **不做真实第三方支付渠道、短信网关与微信开放平台直连**：认证凭据与支付通道保留适配器端口抽象，选型与风险承担方标「待确认」。
- **严禁引入不存在的组织维度**：不复用外部参考仓库的门店（`storeId`）、城市（`cityId`）、多租户/公司（`tenantId`/`companyId`）16 维范围模型；本系统唯一层级为「项目—楼栋—房间」（`PROJECT > BUILDING > ROOM`），以 `projectId`、`roomId` 与 `RQ-005` 承租人档案 `tenantProfileId` 表达范围。
- 不修改冻结路径文件：`apps/api/src/common/http-envelope.ts`、`apps/api/src/common/prisma.service.ts`、`apps/web/src/lib/auth-session.ts`、`packages/domain-rules/src/money.ts`、`packages/domain-rules/src/masked-placeholder.ts`、`scripts/ci/**`、`.github/**` 等。

## 3. 角色与权限矩阵

### 3.1 主体隔离与三类认证 Guard 边界（严格对齐 `P-01` / `P-02` / `P-03` / `RQ-002` / `RQ-005`）
100% 复用 `P-01` §3.1 枚举：`ActorType = 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT' | 'SYSTEM'`、`InternalRoleCode`（4 类内部角色）与 `ExternalSubjectRoleCode = 'CLIENT_READONLY' | 'TENANT'`。三类路由通过独立 JWT `aud` 严格隔离：

| Guard 名称 | 挂载路由范围 | 放行主体与拒绝策略（认证层 `401` vs 权限层 `403`） |
|---|---|---|
| `InternalAuthGuard`（`P-01`） | 纯内部管理路由（如 `/auth/**`、`/staff/**`、`/external-subjects/**`、`/notifications/**`） | 仅放行 `INTERNAL_STAFF`（`aud: 'sgx-internal-api'`）；任何 `EXTERNAL_SUBJECT` 令牌均返 **`401 AUTH_UNAUTHORIZED`** |
| `ExternalAuthGuard`（本 Spec） | 纯外部路由（`/api/v1/external/**`、租客端 `/api/v1/tenant-portal/**`、委托方 `/api/v1/entrust/**`） | 仅放行 `EXTERNAL_SUBJECT`（`aud: 'sgx-external-api'`）；任何 `INTERNAL_STAFF` 令牌均返 **`401 AUTH_UNAUTHORIZED`**；按 `@AllowExternalRoles(...)` 校验角色不符返 **`403 AUTH_FORBIDDEN`** |
| `SharedStaffAndEntrustAuthGuard`（本 Spec） | 员工 + 委托方共享路由（`P-02` `/files/**`、`P-03` `/audit-logs/**`、`RQ-002` 写、`RQ-003` 定价） | 验签并放行 `INTERNAL_STAFF` 与 `CLIENT_READONLY`；拒绝 `TENANT` 及失效令牌返 **`401 AUTH_UNAUTHORIZED`**；`CLIENT_READONLY` 越权或写操作由 `RbacPermissionGuard` 返 **`403 AUTH_FORBIDDEN`** |
| `SharedPropertyReadAuthGuard`（本 Spec） | 员工 + 委托方 + 租客共享只读路由（`RQ-002` 房源单间详情等） | 放行 `INTERNAL_STAFF`、`CLIENT_READONLY` 与 `TENANT`；未登录/失效返 `401`；`TENANT` 访问项目/列表/他房由范围校验返 **`403 AUTH_FORBIDDEN`** |

### 3.2 外部主体操作权限矩阵（对齐 `P-01` / `X-3-6` 单一数据源）
> 委托方只读 `CLIENT_READONLY` 遵循 `#22`「只勾 `VIEW` 组即只读」：仅允许授权项目内 4 类只读查看（入住情况、空置与出租率、脱敏租客资格名单、维修与安全），任意写操作统一 `DENY`（`403 AUTH_FORBIDDEN`）；`TENANT` 仅可操作绑定至本人 `tenantProfileId` 的 6 项业务，跨租客一律 `403 AUTH_FORBIDDEN`。

| 操作域 | 操作码（`operationCode`） | `CLIENT_READONLY` 委托方 | `TENANT` 租客 | 内部角色（`P-01`） | 作用域与越权要点 |
|---|---|---|---|---|---|
| 外部账号管理（`#22`） | `external_subject:manage` | 拒绝（`401`/`403`） | 拒绝（`401`） | 待确认（`TBD-EXT-03`） | `InternalAuthGuard` 保护；建档/停用/配范围，必写 `P-03` 审计 |
| 委托方只读视图（`#19`） | `entrust:report_read` | 允许（只读） | 拒绝（`403`） | 按 `P-01` | `requiresProjectScope: true`；入住/出租率/脱敏名单/维修安全 |
| 委托方报表导出（`#19`） | `entrust:report_export` | 待确认 | 拒绝（`403`） | 待确认（`P-01` §3.3） | 5-sheet 一键导出权限待 `#19`/`#51` 拍板，开放时必写 `P-03` 审计 |
| 证件原件查看（`#19`/`#26`/`#50`） | `document:view_original` | 拒绝（默认开关关闭） | 拒绝（`403`） | 待确认（`P-01` §3.3） | 受 `entrustCanViewOriginalDocs`（默认 `false`）+ `P-02` 逐次授权双闸控制，每次必写 `P-03` 审计 |
| 委托方任何写操作（`#19`/`#22`/`#84`） | `*:write` / `audit:*` | 拒绝（`403`） | 拒绝（`401`/`403`） | 按 `P-01` | 零写入、不泄露跨项目 `EXISTING`/`MISSING` 存在性 |
| 租客六件事（`#21`/`#22`） | `tenant_portal:self_service` | 拒绝（`403`） | 允许（仅限本人） | 不适用（走内部接口） | 交房租/充电费看余额/报修/看账单合同/申请退租/申请续租；跨租客 `403` |

### 3.3 数据范围与防存在性泄露
- **`CLIENT_READONLY` 项目范围**：复用 `P-01` `ProjectDataScope`（默认 `ASSIGNED_PROJECTS` + `projectIds: []`）；访问未授权项目或探测跨项目 `EXISTING`/`MISSING` 资源均返回同构 `403 AUTH_FORBIDDEN`（禁返 `404`）。
- **`TENANT` 主体所有权范围**：`request.actor.tenantProfileId` 强绑定 `RQ-005` `Tenant.id`；所有租客端查询与提交由服务端按 `WHERE tenant_profile_id = actor.tenantProfileId` 硬过滤，越权读写他人物业/合同/账单/报修（含存在或不存在 ID）统一返回 `403 AUTH_FORBIDDEN`。

## 4. 业务规则（金额、账期、时区、舍入、边界日期）

### 4.1 时区、统一时钟与令牌即时失效规则
- **时区与时钟**：全部会话时间（`issuedAt`、`expiresAt`、`revokedAt`、`disabledAt`、`lastRefreshedAt`）按 UTC 存 PostgreSQL `timestamptz`，展示与审计按 `Asia/Shanghai` 换算；模块内严禁裸调 `new Date()`/`Date.now()`，统一注入 `ClockPort`（固定测试日期 `2026-12-08`）。
- **到期与停用撤销边界（对齐 `P-01` §4）**：令牌有效区间 `[issuedAt, expiresAt)`，`clock.now() >= expiresAt` 当秒判过期（`401 AUTH_TOKEN_EXPIRED`）。外部账号转为 `DISABLED` 或 `REVOKED` 时，同事务递增 `tokenVersion` 并批量撤销全部 `ACTIVE` 会话，既有令牌零宽限失效（`401 AUTH_SESSION_REVOKED`）；旧 Refresh Token 重放立即撤销整条会话（`REFRESH_REUSE_DETECTED`）。

### 4.2 业务开关、双名称主体与金额/比率精度红线
- **委托方证件原件开关（`#26` 已定默认口径）**：配置开关 `entrustCanViewOriginalDocs` 默认 `false`；开关为 `false` 时列表与详情仅返经 `@sgx/domain-rules/masking` 脱敏信息，原件下载统一 `403 AUTH_FORBIDDEN`；仅当开关 `true` 且持有 `P-02` 未过期未消费 `FileOriginalAccessGrant` 时单次放行并同事务写入 `P-03` 审计。
- **租客线上付款免审开关（`#25` 已定默认口径）**：开关 `tenantOnlinePaymentExemptApproval` 默认 `true`（直接入账进账单与收款记录，绕过财务 4 级人工审核；若切为 `false` 则进入审批链，未通过前不入账）；无论开关取值如何，**强制校验 `Idempotency-Key >= 16` 字符**并同事务写入 `P-03` 审计日志（记录 `exemptApproval` 标记）；风险承担方列 `TBD-EXT-05`「待确认」。
- **金额与出租率口径（`#21`/`#29`）**：外部认证本身不进行金额计算（认证管理审计传 `money: null`）；透传支撑 `#21` 线上支付金额（`<= 0` 返 `INVALID_AMOUNT`，超应付额返 `OVERPAY_NOT_SUPPORTED` 待确认，具体 HTTP 状态码随 `RQ-008` `#72` 收口）与 `#19`/`#29` 出租率投影时，金额统一 `@sgx/domain-rules/money` `Decimal(14,2)`、比率统一 `Decimal(14,4)`、`ROUND_HALF_UP`，严禁浮点；项目 `occupancyTarget` 为空时返回 `null`（展示「待设定」），同步输出双分母口径（在租/已配完 vs 在租/总房间）并标待确认。
- **委托方双名称主数据（`#39` 已定默认口径）**：`EntrustParty` 同时持久化 `oralName`（「贵州科学城产业集团」）与 `agreementPartyName`（「贵阳高新智慧运营管理有限公司」）并默认标 `PENDING_VERIFICATION`（「主体待核」），供 `#13`/`#15`/`#19` 引用，严禁模板写死名称。

### 4.3 脱敏、假数据与幂等守卫
- 外部主体姓名、手机号、证件号在 `ExternalSubjectAccount` 中均以密文列 + `hmacBlindIndex` 落库，JWT 严禁携带任何 PII；响应展示一律经 `packages/domain-rules/src/masking.ts` 脱敏，写回经 `masked-placeholder.ts` 拦截掩码占位，严禁自写掩码或反推原文。
- 测试数据强制带「测试-勿用」前缀（如 `测试-勿用·委托方-01`、`测试-勿用·租客甲`、合成手机号 `13800000001`）。
- **幂等键边界**：`/api/v1/external/auth/login`、`/refresh`、`/logout` 兼容前端无幂等键模式；**全部外部账号管理写接口（`/external-subjects/**`、`/entrust-parties/**`）与租客六件事写接口（付款、充值、报修、退租/续租申请）一律强制 `Idempotency-Key >= 16` 字符**（缺失/不足返 `400`）。

## 5. 数据模型与状态机

### 5.1 核心数据表（Prisma + PostgreSQL）
严格遵循 `apps/api/prisma/schema.prisma` 红线：无门店/城市/多租户列；并发主表携带 `version Int @default(0)`；敏感字段仅存密文与盲索引：

| 模型 / 表名 | 核心字段与索引约束 | 用途与红线 |
|---|---|---|
| `EntrustParty` (`entrust_parties`) | `id` (UUID PK), `oralName` (Text), `agreementPartyName` (Text), `legalName?` (Text), `verificationStatus` (`'PENDING_VERIFICATION' \| 'VERIFIED'`, 默认 `'PENDING_VERIFICATION'`), `version` (`Int @default(0)`), `createdAt`, `updatedAt` | 委托方主数据表（填补 `#22`/`#39` 空白）；双名称并存标待核，供合同与结算引用 |
| `ExternalSubjectAccount` (`external_subject_accounts`) | `id` (UUID PK), `subjectType` (`ExternalSubjectRoleCode`), `username?` (`UNIQUE`), `passwordHash?`, `externalOauthBlindIndex?` (`UNIQUE`, 预留微信 OpenID/UnionID 盲索引), `displayNameCipher`, `displayNameBlindIndex`, `phoneCipher`, `phoneBlindIndex`, `tenantProfileId?` (UUID `UNIQUE`), `entrustPartyId?` (UUID FK -> `EntrustParty.id`), `status` (`ExternalAccountStatus`, 默认 `ACTIVE`), `tokenVersion` (`Int @default(0)`), `version` (`Int @default(0)`), `disabledAt?`, `revokedAt?`, `createdAt`, `updatedAt`; `@@unique([subjectType, phoneBlindIndex])`, `@@index([subjectType, status])`, `@@index([entrustPartyId])` | 统一外部主体主表；`TENANT` 强绑定唯一 `RQ-005` `tenantProfileId`，`CLIENT_READONLY` 关联 `entrustPartyId`；绝不混入 `staff_accounts` |
| `ExternalSubjectProjectScope` (`external_subject_project_scopes`) | `id` (UUID PK), `subjectId` (FK -> `ExternalSubjectAccount.id`), `projectId` (UUID), `createdAt`, `createdBy`; `@@unique([subjectId, projectId])`, `@@index([projectId])` | 外部主体（主要面向 `CLIENT_READONLY`）项目级授权表，唯一范围维度为 `projectId` |
| `ExternalSubjectSession` (`external_subject_sessions`) | `id` (UUID PK, 即 `sessionId`), `subjectId` (FK), `refreshTokenHash` (`UNIQUE`), `previousTokenHash?`, `status` (`ExternalSessionStatus`, 默认 `ACTIVE`), `revokeReason?`, `issuedAt` (`timestamptz`), `expiresAt` (`timestamptz`), `revokedAt?`, `lastRefreshedAt?`; `@@index([subjectId, status])` | 外部会话与刷新令牌单次轮换表；仅存 Refresh Token SHA-256 哈希 |

- **并发写事务模式**：外部主体建档、状态停用/注销与项目范围配置，均在单事务内执行 `SELECT pg_advisory_xact_lock(hashtext('external_subject'), hashtext($subjectId))`（`TENANT` 建档绑 `tenantProfileId` 时前置加锁 `hashtext('external_subject_tenant'), hashtext($tenantProfileId)`）→ `version` CAS 更新 →（停用/注销时同步 `tokenVersion + 1` 并撤销全部 `ACTIVE` 会话）；委托方主数据核验执行 `pg_advisory_xact_lock(hashtext('entrust_party'), hashtext($partyId))` + `version` CAS；以上全部同事务调用 `P-03` `AuditLogWriter.record(tx, event)`（`money: null`；向 `P-03` `AuditResourceType` 增补 `'EXTERNAL_SUBJECT' | 'ENTRUST_PARTY'` 并接入 `@RequireAudit` / `REQUIRED_AUDITED_ACTIONS`：`external_subject:create`、`external_subject:status_change`、`external_subject:project_scopes_update`、`entrust_party:update`）。

### 5.2 状态机定义
- **外部主体账号状态机（`ExternalAccountStatus`）**：`ACTIVE` ↔ `DISABLED`（停用时同事务 `tokenVersion += 1` + 批量撤销 `ACTIVE` 会话，零宽限失效；重新启用须重登）；`ACTIVE` / `DISABLED` → `REVOKED`（注销终态不可逆，再次流转返 `409 CONFLICT`）。
- **外部会话状态机（`ExternalSessionStatus`）**：`ACTIVE` → `ACTIVE`（刷新轮换更新 `refreshTokenHash`/`previousTokenHash`，保持 `sessionId` 不变）；`ACTIVE` → `REVOKED`（登出、停用/注销、重放检测）；`ACTIVE` → `EXPIRED`（`clock.now() >= expiresAt`）。

## 6. 接口契约

### 6.1 统一信封、JWT 载荷与 `request.actor` 对齐
- 全部接口复用冻结文件 `apps/api/src/common/http-envelope.ts`；Guard 拒绝必须显式抛出 `DomainHttpException`。
- **外部 Access Token 最小载荷**：`{ sub: subjectId, sid: sessionId, actorType: 'EXTERNAL_SUBJECT', subjectType: 'CLIENT_READONLY' | 'TENANT', tv: tokenVersion, aud: 'sgx-external-api', iat, exp }`（不含姓名/手机号/证件号 PII）。
- **统一 `request.actor`（向 `P-02`/`P-03`/`RQ-002` 导出）**：`{ actorType, actorId, sessionId, roles, projectScope, permissions, externalSubjectType?: ExternalSubjectRoleCode, tenantProfileId?: string | null, entrustPartyId?: string | null }`。

### 6.2 核心 HTTP 接口清单
| 方法与路径 | 鉴权与前置要求 | 请求参数 / 体（Zod 校验） | 成功响应 `data` |
|---|---|---|---|
| `POST /api/v1/external/auth/login` | `@Public()`、`@HttpCode(200)`（经 `ExternalCredentialVerifierPort`） | `{ credentialType, identifier, secretOrCode }` | `200`: `{ sessionId, accessToken, refreshToken, expiresInSeconds, profile }` |
| `POST /api/v1/external/auth/refresh` | `@Public()`、`@HttpCode(200)`（凭外部 Refresh Token） | `{ refreshToken: string }` | `200`: `{ accessToken, refreshToken, expiresInSeconds }` |
| `POST /api/v1/external/auth/logout` | `ExternalAuthGuard` + `@AllowRevokedSession()`（仅限此端点，校验签名/`aud`/`now < exp`/`(sub,sid)` 归属后放行已撤销会话）、`@HttpCode(200)` | `{ refreshToken?: string }` | `200`: `{ revoked: true, sessionId }`（同 `sid` 幂等） |
| `GET /api/v1/external/auth/me` | `ExternalAuthGuard` | 无 | `200`: 脱敏 `ExternalAuthProfile`（含 `subjectType`、开关状态、委托方双名称摘要或租客档案绑定摘要） |
| `POST /api/v1/external-subjects` | `InternalAuthGuard` + `external_subject:manage` + `Idempotency-Key >= 16` + 锁/CAS + `P-03` 审计 | `{ subjectType, username?, displayName, phone, tenantProfileId?, entrustPartyId?, projectIds? }` | `201`: 脱敏外部主体摘要与 `version: 0`（绑定冲突返 `409`） |
| `PATCH /api/v1/external-subjects/:subjectId/status` | `InternalAuthGuard` + `external_subject:manage` + `Idempotency-Key >= 16` + 锁/CAS + `P-03` 审计 | `{ status: 'ACTIVE' \| 'DISABLED' \| 'REVOKED', reason, expectedVersion }` | `200`: `{ subjectId, status, revokedSessionCount, version }` |
| `PUT /api/v1/external-subjects/:subjectId/project-scopes` | `InternalAuthGuard` + `external_subject:manage` + `Idempotency-Key >= 16` + 锁/CAS + `P-03` 审计 | `{ projectIds: string[], expectedVersion: number }` | `200`: 更新后范围摘要与 `version` |
| `PATCH /api/v1/entrust-parties/:partyId` | `InternalAuthGuard` + `external_subject:manage` + `Idempotency-Key >= 16` + 锁/CAS + `P-03` 审计 | `{ oralName?, agreementPartyName?, legalName?, verificationStatus?, expectedVersion }` | `200`: 更新后双名称主体摘要与 `version` |

- **错误码与判定优先级**：完全复用 `P-01` §6.3（`401 AUTH_UNAUTHORIZED` / `AUTH_TOKEN_EXPIRED` / `AUTH_SESSION_REVOKED` / `AUTH_INVALID_CREDENTIALS` / `AUTH_ACCOUNT_INACTIVE`、`403 AUTH_FORBIDDEN`、`400 IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_TOO_SHORT`、`409 CONFLICT` / `VERSION_CONFLICT`、`500 AUDIT_WRITE_FAILED`），并新增 `409 EXTERNAL_SUBJECT_BINDING_CONFLICT`（`TENANT` 重复绑定同 `tenantProfileId` 或档案未达标）；`/external/auth/refresh` 固定按「格式/签名/类型合法（`AUTH_UNAUTHORIZED`）→ 到期（`AUTH_TOKEN_EXPIRED`）→ 会话撤销/重放/账号停用注销（`AUTH_SESSION_REVOKED`）」顺序判定。

## 7. 验收标准

以下条款逐条对应 `#22`、`#25`、`#26`、`#29`、`#39`、`#84`，在固定业务时钟 `2026-12-08`（`Asia/Shanghai`）、PostgreSQL 16 测试库及「测试-勿用」前缀假数据下验证，严禁 `skip`/`todo`/`expect.soft`：

- [ ] **AC-1 统一外部主体表与双向隔离（`#22`）**：单套 `ExternalSubjectAccount` 区分承载 `CLIENT_READONLY` 与 `TENANT`，独立于 `staff_accounts`；内部令牌访问 `/api/v1/external/**` 返回 `401 AUTH_UNAUTHORIZED`；外部令牌访问 `InternalAuthGuard` 路由返回 `401 AUTH_UNAUTHORIZED`；`TENANT` 访问 `SharedStaffAndEntrustAuthGuard` 路由返回 `401 AUTH_UNAUTHORIZED`；`EntrustParty` 同时存有 `oralName` 与 `agreementPartyName` 并默认标 `PENDING_VERIFICATION`。
- [ ] **AC-2 认证生命周期、即时失效与重放撤销（`#22`）**：登录/刷新/登出（同 `sid` 幂等）行为与 `P-01` 对齐；停用/注销在同事务递增 `tokenVersion` 并撤销会话，原令牌零延迟返 `401 AUTH_SESSION_REVOKED`，重登返 `401 AUTH_ACCOUNT_INACTIVE`；旧 Refresh Token 重放触发整会话撤销；`ClockPort` 边界在 `TZ=UTC` 与 `TZ=Asia/Shanghai` 下完全一致。
- [ ] **AC-3 `CLIENT_READONLY` 只读、防存在性泄露与开关控制（`#19`/`#22`/`#26`/`#29`/`#84`）**：委托方经 `SharedStaffAndEntrustAuthGuard` / `SharedPropertyReadAuthGuard` 可读授权项目 4 项数据，调用任意写接口返回 `403 AUTH_FORBIDDEN` 且零写入；跨项目 `EXISTING`/`MISSING` 探测返回同构 `403 AUTH_FORBIDDEN`；`entrustCanViewOriginalDocs` 默认 `false` 阻断原件查看，开开关+有效逐次授权单单次放行并同事务写 `P-03` 审计；`occupancyTarget` 为空时返回 `null`（「待设定」）且输出双口径出租率。
- [ ] **AC-4 `TENANT` 六件事权限门禁与线上付款开关（`#21`/`#22`/`#25`）**：`TENANT` 仅可访问绑定至自身 `tenantProfileId` 的六件事入口与 `SharedPropertyReadAuthGuard` 本人房间，跨租客或访列表/管理视图返回 `403 AUTH_FORBIDDEN`；`tenantOnlinePaymentExemptApproval` 默认 `true` 允许直接入账前提下强制 `Idempotency-Key >= 16` 与 `P-03` 审计，切为 `false` 进入审批链；支付 `<= 0` 返 `INVALID_AMOUNT`，超应付返 `OVERPAY_NOT_SUPPORTED`。
- [ ] **AC-5 脱敏、幂等、并发锁与变异门槛（`#22`/`#82`）**：展示经 `@sgx/domain-rules/masking` 脱敏，写回掩码占位被拒；所有管理与自服务写接口缺/短 `Idempotency-Key` 返 `400` 且并发状态变更受 `pg_advisory_xact_lock` + `version` CAS + `P-03` 审计保护；认证与 Guard 模块变异测试分数 ≥ 80%。

| 测试层级 | 建议路径 | 核心覆盖点 |
|---|---|---|
| 单元测试 | `apps/api/test/external-auth/external-guard.spec.ts` | `aud` / `ActorType` 三类 Guard 隔离矩阵、开关门禁、双名称主体与 `ClockPort` 过期边界 |
| 真 PG 集成测试 | `apps/api/test/external-auth/external-auth.integration.spec.ts` | 登录/轮换/重放撤销、停用零宽限失效、锁+CAS+幂等、跨租客/跨项目 `403`、同事务 `P-03` 审计回滚 |
| 契约与矩阵测试 | `apps/api/test/external-auth/external-auth-contract.spec.ts` | Zod 契约、统一信封，并接入 `permission-matrix.spec.ts` 验证 `CLIENT_READONLY` 全写 `403` |

## 8. 待确认项

| 编号 | 待确认项 | 关联 Issue | 确认前兜底约束 |
|---|---|---|---|
| `TBD-EXT-01` | 外部主体登录凭据机制（微信授权码 OpenID/UnionID vs 手机号短信验证码 vs 账号密码） | `#22`/`#21`/`#19` | 抽象 `ExternalCredentialVerifierPort`，不提前硬编码微信或短信厂商 SDK |
| `TBD-EXT-02` | `TENANT` 账号创建时机（`RQ-005` 终审通过自动开通 vs 签约激活开通）及项目范围是否随有效合同自动派生 | `#22`/`#12`/`#21` | 通过可替换 `TenantBindingPolicy` 封装，确认前显式绑定 `RQ-005` `Tenant.id` |
| `TBD-EXT-03` | 内部何种角色拥有 `external_subject:manage` 权限（`ADMIN` vs `LEASING`/`BUSINESS_MANAGER`） | `#22`/`#51` | 对齐 `P-01` `TBD-AUTH-01`/`03` 保持矩阵 `PENDING`，不硬编码角色 |
| `TBD-EXT-04` | 外部 Access/Refresh Token 有效期、多端会话上限、验证码频率与失败锁定阈值 | `#22` | 经环境配置注入，测试通过 `ClockPort` 验证边界不写死固定天数 |
| `TBD-EXT-05` | `#25` 租客线上付款免审开关 `tenantOnlinePaymentExemptApproval` 风险承担方、是否允许超额支付及支付网关选型 | `#21`/`#25` | 开关默认 `true`、超额暂拒 `OVERPAY_NOT_SUPPORTED`，仍强制幂等键与审计 |
| `TBD-EXT-06` | `#26` `entrustCanViewOriginalDocs` 最终拍板值、逐次授权审批人及 `fieldMaskingConfig` 三态扩展细则 | `#19`/`#26`/`#50` | 开关默认 `false`、委托方默认仅看脱敏摘要，逐次授权与审计走 `P-02`/`P-03` |
| `TBD-EXT-07` | `#29` G-022 项目出租率目标数值与分母口径、以及 `#39` 委托方主体正式名称核定 | `#19`/`#29`/`#39` | `occupancyTarget` 留空展示「待设定」、双分母并行展示；双名称主数据并存标待核 |
| `TBD-EXT-08` | 外部主体 PII 加密与盲索引密钥管理（KMS vs 信封加密） | `#22`/`#82` | 复用 `P-01` `TBD-AUTH-10` 与 `#82` `PiiCryptoPort` |

## 9. 影响面与回滚方案

### 9.1 影响面与单 PR 拆分计划
严格遵守「一个 PR 只做一件事、迁移/权限/业务不混提、有效改动 ≤ 400 行」：
- **PR-1（本 Spec，纯文档）**：仅新增 `docs/specs/P-05-external-subject-auth.md`，零代码影响。
- **PR-2（数据迁移）**：仅新增 `entrust_parties`、`external_subject_accounts`、`external_subject_project_scopes`、`external_subject_sessions` 4 张增量表，不改 `staff_accounts` 或存量表。
- **PR-3（外部认证服务与三类 Guard 实现 + 真 PG 集成测试）**：显式依赖 `#53` CI PG 16 环境、`P-01` 与 `P-03` 合入，交付 `apps/api/src/external-auth/`（含 `ExternalAuthGuard`、`SharedStaffAndEntrustAuthGuard`、`SharedPropertyReadAuthGuard`）。
- **PR-4（权限矩阵与跨主体隔离测试接入）**：对接 `permission-matrix.spec.ts` 与 `P-02`/`RQ-002`/`#19`/`#21` 探针。

### 9.2 回滚方案
- **Spec 与代码回滚**：代码收口于 `docs/specs/P-05-external-subject-auth.md` 与 `apps/api/src/external-auth/`，按单 PR `git revert` 即可卸载，零影响 `P-01` 内部认证链路；测试环境按规范执行冒烟校验（`/`、`/dashboard`、`/favicon.ico` 与 `X-Robots-Tag: noindex, nofollow`）。
- **开关与数据库回滚**：运行期可将 `entrustCanViewOriginalDocs` 置为 `false` 或切换 `tenantOnlinePaymentExemptApproval` 即时止损；4 张表均为纯增量表，回滚代码后保留空表零副作用。
