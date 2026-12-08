# P-02 文件 / 附件存储底座规格说明

> - 需求编号：`P-02`（前置能力：文件 / 附件存储底座）
> - 关联 Issue：`#50`（主交付）；协同前置：`#51`/`#84`（`docs/specs/P-01-internal-auth-rbac.md`）、`#52`/`#85`（`docs/specs/P-03-audit-log.md`）、`#53`/`#86`（`docs/specs/X-3-6-test-infrastructure.md`）；被依赖：`#9`/`#12`/`#13`/`#17`/`#18`/`#19`/`#21`/`#22`、`#26`（决策-已定）
> - 所属里程碑：`M1 交付（2026-12-15）` | 优先级：`P0`
> - 依据：`AGENTS.md`、《时光序新系统-交接文档》§4 / §8 / §10，以及既有代码契约 `apps/api/src/common/http-envelope.ts`、`apps/api/prisma/schema.prisma`、`packages/domain-rules/src/clock.ts`、`packages/domain-rules/src/masking.ts`、`packages/domain-rules/src/masked-placeholder.ts`。

## 1. 背景与目标

### 1.1 背景
`#12` 租客证件与资格材料、`#13` 合同扫描件、`#17` 报修照片、`#18`/`#77` 退租验房照片、`#19`/`#26` 委托方查看证件原件、`#9`/`#63` 房源与交接附件以及 `#21` 租客端报修附件，均依赖统一的文件上传、私有存储、短时受控下载、静态加密、保留期治理、病毒扫描隔离与审计留痕能力。当前仓库尚无文件底座；若各业务各自存储或自建文件表，会导致权限校验、证件原件管控、脱敏与审计口径分裂。

### 1.2 目标
1. 建立统一文件元数据表 `FileAsset` 与抽象存储端口 `ObjectStoragePort`，所有业务模块仅引用 `fileId`（UUID），禁止自建文件表或持有对象存储 `objectKey` / 签名 URL。
2. 将认证、RBAC、项目级数据范围、证件原件独立管控（`entrustCanViewOriginalDocs` + 逐次授权）、病毒扫描状态机（`PENDING_SCAN / CLEAN / INFECTED / QUARANTINED`）、保留期到期清理与 `#52` 审计留痕收口于同一底座层。
3. 严守工程红线：100% 复用 `P-01`、`P-03`、`X-3-6` 既有契约与统一脱敏工具，不修改任何冻结路径文件，所有未拍板项显式标「待确认」。

## 2. 范围与非目标

### 2.1 范围内（做）
- `FileAsset` 与证件原件逐次授权 `FileOriginalAccessGrant` 持久化模型（Prisma + PostgreSQL，严格归属「项目—楼栋—房间」三级）。
- 统一上传、元数据查询、短时签名 URL 签发 / 受控流下载、逻辑删除、病毒扫描状态推进与保留期到期清理契约。
- 与 `P-01`（`InternalAuthGuard`、`RbacPermissionGuard`、`ProjectScopeGuard`、`InternalRoleCode`、`ProjectDataScope`、`AUTH_*`）、`#22`（外部主体认证）、`P-03`（`AuditLogWriter` 同事务与读审计）及 `X-3-6`（`ClockPort`、数据工厂、矩阵测试）深度联动。
- 私有存储适配端口、魔数 MIME 校验、校验和核验、传输/静态加密边界与法律/审计保留锁保护。

### 2.2 非目标（不做）
- 不实现 `#9`、`#12`、`#13`、`#17`、`#18`、`#19`、`#21` 的业务页面、材料清单勾选逻辑或业务状态机。
- 不实现 OCR、证件自动识别、图片压缩裁剪流水线或电子合同平台对接（见 `#38`）。
- 不替代 `#51` 认证 RBAC、`#22` 外部主体认证、`#52` 统一审计日志与 `#53` 测试基建；不自写脱敏或掩码逻辑。
- **严禁引入不存在的组织维度**：严禁出现门店（`storeId`）、城市（`cityId`）、多租户/公司（`tenantId` / `companyId`）列或隔离逻辑。
- 不修改冻结路径文件：`apps/api/src/common/http-envelope.ts`、`apps/api/src/common/prisma.service.ts`、`packages/domain-rules/src/money.ts`、`packages/domain-rules/src/masked-placeholder.ts`、`scripts/ci/**`、`.github/**` 等。

## 3. 角色与权限矩阵

### 3.1 主体类型、业务类型与访问分级
- **主体类型**（100% 复用 `P-01` §3.1）：`ActorType = 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT' | 'SYSTEM'`。
  - 内部员工角色：`InternalRoleCode = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER'`（新增角色列入 `P-01` `TBD-AUTH-03`）。
  - 外部主体角色（归 `#22`）：`ExternalSubjectRoleCode = 'CLIENT_READONLY' | 'TENANT'`。纯内部路由挂载 `P-01` `InternalAuthGuard`（拒收一切外部令牌返 `401 AUTH_UNAUTHORIZED`）；项目文件共享路由（`/api/v1/projects/:projectId/files/**`）挂载与 `#22` 协同的双主体认证 Guard `SharedStaffAndEntrustAuthGuard`（放行 `INTERNAL_STAFF` 与 `CLIENT_READONLY`、拒收 `TENANT` 返 `401 AUTH_UNAUTHORIZED`，再由 `RbacPermissionGuard` 对 `CLIENT_READONLY` 越权/写操作返回 `403 AUTH_FORBIDDEN`）；`TENANT` 通过 `#22` 独立外部路由复用同一服务层（见 `TBD-FILE-09`）。
- **业务类型与敏感分级**（`sensitivity` 由服务端按 `bizType` 强制派生，禁止客户端覆盖或降级）：
  ```ts
  export type FileBizType =
    | 'TENANT_ID_ORIGINAL'        // #12/#19 承租人/同住人身份证件原件 -> ORIGINAL_DOCUMENT
    | 'TENANT_QUALIFICATION_DOC'  // #12/#19 户口本/在职证明/婚姻承诺书等资格材料 -> ORIGINAL_DOCUMENT
    | 'CONTRACT_SCAN'             // #13 合同扫描件与备案附件 -> GENERAL_ATTACHMENT
    | 'REPAIR_PHOTO'              // #17/#21 报修现场与完工照片 -> GENERAL_ATTACHMENT
    | 'CHECKOUT_INSPECTION_PHOTO' // #18/#77 退租验房与损坏举证照片 -> GENERAL_ATTACHMENT
    | 'PROPERTY_ATTACHMENT';      // #9/#57/#63 房源档案与交接附件 -> GENERAL_ATTACHMENT

  export type FileSensitivity = 'GENERAL_ATTACHMENT' | 'ORIGINAL_DOCUMENT';
  ```

### 3.2 项目级数据范围与防存在性泄露
- 严格遵循 `P-01` §3.2 `ProjectDataScope`（`mode: 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS'`，`projectIds: string[]`）与 RQ-002「项目—楼栋—房间」三级结构。
- **服务端归属校验**：
  - 上传携带 `roomId` 时，服务端沿 `ROOM -> BUILDING -> PROJECT` 反查真实 `projectId`；若与路径 `:projectId` 不一致或不在 `actor.projectScope` 内，统一抛出 `403 AUTH_FORBIDDEN`。
  - 访问文件接口采用项目作用域路由 `/api/v1/projects/:projectId/files/...`，先执行 `ProjectScopeGuard` 再查库：对未授权项目 B 的 `EXISTING` 与 `MISSING` `fileId` 均返回同构 `403 AUTH_FORBIDDEN`（严禁返回 `404` 泄露存在性，零写入，100% 满足 `X-3-6` §3.3 与 `#84`）。
  - 对非项目路径兜底或跨项目 `fileId` 绑定调用，若操作者为 `ASSIGNED_PROJECTS` 且目标不存在或归属他项目，一律同构返回 `403 AUTH_FORBIDDEN`。

### 3.3 角色 × 文件操作权限矩阵（接入 `P-01` 单一数据源）
单元格严格取 `允许` / `拒绝` / `待确认`（`MatrixDecision = 'ALLOW' | 'DENY' | 'PENDING'`），与 `P-01` §3.3 保持 1:1 一致；未确认项不得写成业务硬断言，亦禁止 `skip` / `todo`。

| 操作码（`operationCode`） | `LEASING` 租赁负责人 | `FINANCE` 财务 | `BUSINESS_MANAGER` 业务经理 | `REGIONAL_MANAGER` 分管/区域经理 | `CLIENT_READONLY` 委托方只读 | 说明与越权要点 |
|---|---|---|---|---|---|---|
| `file:upload` | 允许 | 待确认 | 待确认 | 待确认 | 拒绝 | 须同时校验对应 `bizType` 业务写权限与项目范围；委托方写一律 `403` |
| `file:download` | 允许 | 待确认 | 待确认 | 待确认 | 待确认 | 仅限 `GENERAL_ATTACHMENT` 且 `scanStatus='CLEAN'`；委托方开放 `bizType` 白名单待 `#19` 拍板 |
| `document:view_original` | 待确认 | 待确认 | 待确认 | 待确认 | 拒绝（默认） | 复用 `P-01` §3.3；仅限 `ORIGINAL_DOCUMENT`；委托方受开关+逐次授权双闸控制，每次必写 `#52` 审计 |
| `file:original_grant` | 待确认 | 待确认 | 待确认 | 待确认 | 拒绝 | 为委托方签发逐次原件查看授权单；审批角色见 `TBD-FILE-08` |
| `file:delete` | 待确认 | 待确认 | 待确认 | 待确认 | 拒绝 | 仅执行逻辑软删（`SOFT_DELETED`，对象按保留期暂留）；`legalHold=true` 时返 `409 FILE_RETENTION_LOCKED` |
| `file:legal_hold` | 待确认 | 待确认 | 待确认 | 待确认 | 拒绝 | 设置/解除审计与法律保留锁，全量写 `#52` 审计 |

> 租客主体（`TENANT`，归 `#21`/`#22`）：不纳入内部 4 角色矩阵；在 `#22` 外部认证 Guard 落地后仅可操作本人归属的报修照片与本人合同扫描件只读查看，严禁跨租客或访问他人文件（越权一律 `403 AUTH_FORBIDDEN`，细则见 `TBD-FILE-09`）。

### 3.4 证件原件独立管控规则（联动 `#19`、`#26`）
1. **双通道硬隔离**：`ORIGINAL_DOCUMENT`（`TENANT_ID_ORIGINAL`、`TENANT_QUALIFICATION_DOC`）禁止通过普通 `file:download` 权限读取，必须显式校验 `document:view_original` 权限。
2. **委托方默认关闭双闸（`#26` 决策-已定默认口径）**：
   - 全局/配置开关 `entrustCanViewOriginalDocs` **默认 `false`**；为 `false` 时，`CLIENT_READONLY` 访问任一 `ORIGINAL_DOCUMENT` 均返回 `403 AUTH_FORBIDDEN`，列表与详情仅展示经 `@sgx/domain-rules/masking` 脱敏后的信息。
   - 仅当 `entrustCanViewOriginalDocs === true` **且** 存在针对当前 `(fileId, granteeActorId)` 的有效未过期未消费逐次授权单（`FileOriginalAccessGrant.status === 'ACTIVE'` 且 `clock.now() < expiresAt`）时，方可签发短时下载链接；系统在同一 `prisma.$transaction` 内对该授权单加事务锁并 CAS 标记为 `CONSUMED`，同时调用 `P-03` `AuditLogWriter.record(tx, event)` 写入 `document:view_original` 审计日志，提交成功后才返回下载链接（审计或提交失败整事务回滚、授权单保持未消费并返回 `500 AUDIT_WRITE_FAILED`）。
3. **防反推红线**：严禁提供任何从脱敏姓名/手机号/证件号文本反推或定位 `fileId` 或原件内容的查询条件或接口。

## 4. 业务规则（金额、账期、时区、舍入、边界日期）

### 4.1 金额、账期、时区与统一时钟
- **金额与账期适用性**：本模块不执行租金、押金、定金、逾期费、清洁费或账期分摊计算，不涉及 `Decimal(14,2)` / `Decimal(14,4)` / `ROUND_HALF_UP` 算术路径；写入 `#52` 审计日志时 `money` 字段统一传 `null`（对齐 `P-03` 契约）。
- **时区与统一时钟（100% 复用 `X-3-6` §4.1 / §6.1）**：
  - 全部时间字段（`uploadedAt`、`scannedAt`、`retentionExpiresAt`、`deletedAt`、`purgedAt`、`expiresAt`、`consumedAt`）一律以 **UTC** 存储于 PostgreSQL `timestamptz` 列，API 输出 ISO-8601 UTC 字符串，界面展示、保留期自然日边界与审计展示按业务时区 **`Asia/Shanghai`**（UTC+8）换算。
  - 模块内严禁直接调用 `new Date()` / `Date.now()`，必须通过 `CLOCK_PORT` 注入 `ClockPort`（测试固定业务时钟 `2026-12-08`，保证 `TZ=UTC` 与 `TZ=Asia/Shanghai` 下行为完全一致）。

### 4.2 上传校验与幂等规则
- **非空与体积校验**：0 字节或缺失文件体返回 `400 FILE_REQUIRED`；超过对应 `FileBizType` 可配置单文件上限返回 `400 FILE_SIZE_EXCEEDED`（各类型具体上限列 `TBD-FILE-03`）。
- **真实类型校验（禁信扩展名）**：服务端必须基于文件头魔数（Magic Bytes）嗅探真实 MIME 类型，并与 `FileBizType` 白名单及规范化扩展名交叉校验；不匹配一律拒绝返回 `400 FILE_TYPE_NOT_ALLOWED`。
- **校验和完整性**：上传时计算并落库 `sha256`（64 位小写十六进制）；若请求携带预期校验和或直传回调摘要与实际内容不一致，拒绝入库并返回 `400 FILE_CHECKSUM_MISMATCH`。
- **强幂等守卫**：上传及全部写接口强制要求请求头 `Idempotency-Key` 长度 ≥ 16 字符（缺失返回 `400 IDEMPOTENCY_KEY_REQUIRED`，不足返回 `400 IDEMPOTENCY_KEY_TOO_SHORT`）。同一 `(projectId, uploadedByActorType, uploadedByActorId, idempotencyKey)` 携带相同 `sha256` 与归属参数重放时，返回首次创建的同一 `fileId` 与元数据，不产生重复对象和记录；相同幂等键但内容摘要或目标参数冲突时返回 `409 CONFLICT`。

### 4.3 病毒扫描、隔离与短时签名访问规则
- **默认不可下载（Fail-Closed）**：新上传文件初始 `scanStatus = 'PENDING_SCAN'`，通过病毒扫描转为 `CLEAN` 前，任何下载、签发 URL 或业务单据正式绑定一律拒绝（`403 FILE_SCAN_PENDING`）。
- **命中恶意隔离**：扫描命中威胁时置为 `INFECTED`，拒绝入库业务引用并移入隔离前缀（或锁定隔离区）转为 `QUARANTINED`（终态不可下载，访问返回 `403 FILE_INFECTED_QUARANTINED`）；引擎选型、扫描超时与重试策略列 `TBD-FILE-06`。
- **私有访问与短时链接边界**：对象存储 Bucket 禁止公开读；下载仅支持短时签名 URL 或服务端受控流。链接有效期采用左闭右开区间 `[issuedAt, expiresAt)`，`clock.now() >= expiresAt` 当秒即失效并返回 `403 FILE_URL_EXPIRED`；具体 TTL 时长列 `TBD-FILE-07`。

### 4.4 加密、保留期到期清理与禁止物理删除规则
- **传输与静态加密**：客户端 ↔ API ↔ 对象存储全程强制 TLS；静态加密通过 `ObjectStoragePort` / `FileCryptoPort` 抽象支持对象存储 SSE 或应用层信封加密 + KMS（具体方案列 `TBD-FILE-05`），密钥严禁硬编码于仓库、日志或 PR。
- **保留期计算与到期边界**：按 `FileBizType` 配置保留期（具体年限列 `TBD-FILE-04`，确认前 `retentionExpiresAt` 允许为 `null` 且不自动物理清理）；非空时 `retentionExpiresAt` 以 `ClockPort` 按 `Asia/Shanghai` 自然日边界换算 UTC 落库，有效保留区间为左闭右开 `[uploadedAt, retentionExpiresAt)`。
- **删除与保留期保护（区分逻辑软删与物理清理）**：
  - `legalHold === true`（审计 / 法律保留锁定）：阻断**全部**删除操作，无论是 `file:delete` 逻辑软删还是物理清理请求，一律返回 `409 FILE_RETENTION_LOCKED`。
  - `legalHold === false` 且在保留期内（`retentionExpiresAt === null || clock.now() < retentionExpiresAt`）：允许有权用户经 `file:delete` 执行**逻辑软删除**（`ACTIVE -> SOFT_DELETED`，停止对外下载与新绑定，底层对象与元数据按保留期暂留）；**严禁任何物理删除或物理清理**（物理清理校验命中一律返回 `409 FILE_RETENTION_LOCKED`）。
- **到期自动治理（显式判空保护）**：定时清理任务（`ActorType = 'SYSTEM'`）严格筛选 `retentionExpiresAt !== null && retentionExpiresAt <= clock.now() && legalHold === false && lifecycleStatus IN ('ACTIVE', 'SOFT_DELETED')` 的记录（防止 `null` 隐式转换误判到期），逐条加锁与 CAS 流转为 `EXPIRED_ARCHIVED` 或 `PURGED`，调用存储层归档/删除，并同事务写入 `file:delete_expired` 审计日志。

### 4.5 脱敏与日志安全红线
- **对象键与日志零 PII**：对象存储 `objectKey` 仅由服务端生成无语义路径（如 `projects/{projectId}/{bizType}/{yyyy}/{mm}/{fileId}`），禁止拼入原始文件名、姓名、手机号或证件号。
- **敏感文件名保护**：原始文件名可能包含租客姓名或证件号，严禁将 `originalFilename` 或文件内容写入应用日志、错误消息、指标或审计明文字段；元数据日志仅记录 `fileId`、`projectId`、`bizType`、`mimeType`、`sizeBytes`、`sha256`、`scanStatus`。
- **统一脱敏唯一入口**：界面展示上传人/关联人姓名、手机号、证件号必须统一经 `packages/domain-rules/src/masking.ts`（`maskName`、`maskPhone`、`maskIdCard`、`maskPerson`）产出，并经 `packages/domain-rules/src/masked-placeholder.ts` 拦截掩码写回；严禁自写掩码逻辑。

## 5. 数据模型与状态机

### 5.1 核心数据表（Prisma + PostgreSQL）
严格遵循 `apps/api/prisma/schema.prisma` 红线：无门店/城市/租户列；可并发更新表均带 `version Int @default(0)`；敏感原始文件名密文落库。

| 模型 / 表名 | 核心字段与索引约束 | 用途与红线 |
|---|---|---|
| `FileAsset` (`file_assets`) | `id` (UUID PK, 即 `fileId`), `projectId` (UUID), `roomId?` (UUID), `bizType` (`FileBizType`), `bizRefId?` (UUID), `sensitivity` (`FileSensitivity`), `originalFilenameCipher` (Text), `safeDisplayName` (Text), `storageProvider`, `objectKey` (UNIQUE), `quarantineObjectKey?`, `mimeType`, `extension`, `sizeBytes` (BigInt), `sha256` (Char 64), `encryptionMode`, `kmsKeyId?`, `scanStatus` (`FileScanStatus`, 默认 `PENDING_SCAN`), `scanEngine?`, `scannedAt?`, `scanDetailCode?`, `lifecycleStatus` (`FileLifecycleStatus`, 默认 `ACTIVE`), `retentionExpiresAt?` (`timestamptz`), `legalHold` (Boolean, 默认 `false`), `legalHoldReason?`, `uploadedByActorType` (`ActorType`), `uploadedByActorId` (`String`, 对齐 `P-03` `actorId`), `uploadedAt` (`timestamptz`), `deletedAt?`, `deletedByActorId?` (`String`), `purgedAt?`, `idempotencyKey`, `version` (`Int @default(0)`), `createdAt`, `updatedAt`; `@@unique([projectId, uploadedByActorType, uploadedByActorId, idempotencyKey])`, `@@index([projectId, bizType, lifecycleStatus])`, `@@index([projectId, roomId])`, `@@index([lifecycleStatus, legalHold, retentionExpiresAt])`, `@@index([scanStatus, uploadedAt])` | 文件主元数据表；仅按 `projectId`/`roomId?`/`bizType` 归属；原始文件名密文存、`safeDisplayName` 不含 PII；无密钥明文 |
| `FileOriginalAccessGrant` (`file_original_access_grants`) | `id` (UUID PK), `fileId` (FK -> `FileAsset.id`), `projectId` (UUID), `granteeActorType` (`ActorType`, 默认 `EXTERNAL_SUBJECT`), `granteeActorId` (`String`), `grantedByStaffId` (UUID), `reason` (Text), `status` (`OriginalGrantStatus`, 默认 `ACTIVE`), `expiresAt` (`timestamptz`), `consumedAt?`, `revokedAt?`, `version` (`Int @default(0)`), `createdAt`, `updatedAt`; `@@index([fileId, granteeActorId, status])`, `@@index([projectId, status, expiresAt])` | 委托方查看 `ORIGINAL_DOCUMENT` 逐次授权单（支撑 `#19`/`#26`）；单次消费后不可复用 |

- **并发写事务模式**：
  - `FileAsset` 状态变更（业务绑定 `bizRefId`、扫描结果写入、隔离、软删除、法律保留锁变更、到期清理）均在同一 `prisma.$transaction` 内执行 `SELECT pg_advisory_xact_lock(hashtext('file_asset'), hashtext($fileId))` → `where: { id: fileId, version: expectedVersion }` CAS 更新 → 同事务调用 `P-03` `AuditLogWriter.record(tx, event)`（业务绑定随上游业务写同事务留痕）。
  - `FileOriginalAccessGrant` 消费/撤销在同一 `prisma.$transaction` 内执行 `SELECT pg_advisory_xact_lock(hashtext('file_original_grant'), hashtext($grantId))` → `where: { id: grantId, status: 'ACTIVE', version }` CAS 更新为 `CONSUMED`/`REVOKED` → 同事务调用 `P-03` `AuditLogWriter.record(tx, event)`，防止并发双消费。

### 5.2 状态机定义
- **病毒扫描状态机（`FileScanStatus`）**：
  - `PENDING_SCAN` → `CLEAN`（扫描通过：写 `scannedAt`、`scanEngine` 与 `file:scan_result_update` 审计；开放下载与业务绑定）。
  - `PENDING_SCAN` → `INFECTED`（命中恶意：立即阻断下载与业务绑定，写 `file:scan_result_update` 审计）→ `QUARANTINED`（移入隔离前缀或隔离标记，写 `quarantineObjectKey` 与 `file:quarantine` 审计；终态不可逆、严禁恢复为 `CLEAN`）。
  - 扫描超时或引擎异常保持 `PENDING_SCAN`（Fail-Closed，不允许降级放行）。
- **文件生命周期状态机（`FileLifecycleStatus`）**：
  - `ACTIVE` → `SOFT_DELETED`（仅当 `legalHold === false` 时允许有权用户发起逻辑软删除；`legalHold === true` 返 `409 FILE_RETENTION_LOCKED`；软删后停止对外下载与新绑定，对象按保留期暂留，写 `file:delete` 审计）。
  - `ACTIVE` / `SOFT_DELETED` → `EXPIRED_ARCHIVED` 或 `PURGED`（仅当 `legalHold === false && retentionExpiresAt !== null && retentionExpiresAt <= clock.now()` 由 `SYSTEM` 清理任务触发，写 `file:delete_expired` 审计；`PURGED` 为终态不可逆）。
- **原件逐次授权状态机（`OriginalGrantStatus`）**：
  - `ACTIVE` → `CONSUMED`（签发原件下载链接同事务消费，不可二次使用）；`ACTIVE` → `EXPIRED`（`clock.now() >= expiresAt`）；`ACTIVE` → `REVOKED`（人工撤销）。

## 6. 接口契约

### 6.1 统一响应信封与端口抽象
- 全部 JSON 接口复用冻结文件 `apps/api/src/common/http-envelope.ts`（`{ success: true, data, meta }` / `{ success: false, error, meta }`）；所有鉴权与领域拒绝**必须显式抛出 `DomainHttpException(status, errorCode, message)`**，严禁返回 NestJS 默认裸异常。
- **受控流下载兼容冻结信封**：`ResponseEnvelopeInterceptor` 已对 `res.sent === true` 或 `Buffer.isBuffer(payload)` 跳过 JSON 包装，故服务端受控流下载与预签名跳转均无需修改冻结文件 `http-envelope.ts`。
- **内部端口抽象（与底层云厂商/引擎解耦）**：
  ```ts
  export interface ObjectStoragePort {
    putObject(input: { objectKey: string; body: Buffer | NodeJS.ReadableStream; contentType: string; sha256: string }): Promise<void>;
    createPresignedDownloadUrl(input: { objectKey: string; expiresAt: Date; contentDisposition: string }): Promise<string>;
    getObjectStream(objectKey: string): Promise<NodeJS.ReadableStream>;
    moveToQuarantine(sourceKey: string, quarantineKey: string): Promise<void>;
    archiveOrDeleteObject(objectKey: string, mode: 'ARCHIVE' | 'PURGE'): Promise<void>;
  }
  export interface VirusScannerPort {
    scan(input: { fileId: string; objectKey: string; sha256: string }): Promise<{ status: 'CLEAN' | 'INFECTED'; engine: string; detailCode?: string }>;
  }
  ```

### 6.2 核心 HTTP 接口清单
项目文件共享路由（`/api/v1/projects/:projectId/files/**`）固定串联与 `#22` 协同的双主体认证 Guard `SharedStaffAndEntrustAuthGuard`（放行 `INTERNAL_STAFF` 与 `CLIENT_READONLY`、拒收 `TENANT` 外部令牌返 `401 AUTH_UNAUTHORIZED`）→ `RbacPermissionGuard`（对 `CLIENT_READONLY` 全部写操作及未授权读确定性返 `403 AUTH_FORBIDDEN`）→ `ProjectScopeGuard`；纯内部管理与病毒扫描内部回调坚持 `P-01` `InternalAuthGuard`（拒收一切 `EXTERNAL_SUBJECT` 返 `401 AUTH_UNAUTHORIZED`）；`TENANT` 经 `#22` 独立外部路由复用同一服务层；短时签名受控流端点显式标注 `@Public()`。

| 方法与路径 | 鉴权与前置要求 | 请求参数 / 体（Zod 校验） | 成功状态码与响应 `data` |
|---|---|---|---|
| `POST /api/v1/projects/:projectId/files` | `SharedStaffAndEntrustAuthGuard` → `file:upload`（`CLIENT_READONLY` 返 `403`）→ `ProjectScopeGuard` + `Idempotency-Key >= 16` | `bizType`、`roomId?`、`bizRefId?`、文件体或直传初始化/确认载荷、`expectedSha256?` | `201`: `{ fileId, projectId, roomId, bizType, sensitivity, mimeType, sizeBytes: number, sha256, scanStatus: 'PENDING_SCAN', lifecycleStatus: 'ACTIVE', uploadedAt, version: 0 }`（DB `BigInt` 安全整数序列化；幂等重放返回同 `fileId`） |
| `GET /api/v1/projects/:projectId/files/:fileId` | `SharedStaffAndEntrustAuthGuard` → 粗粒度 `file:download \| document:view_original` → `ProjectScopeGuard` → 限域查库后按 `sensitivity` 精校 | 路径参数 `projectId`、`fileId` | `200`: 脱敏元数据摘要（不含 `objectKey`、不含原始敏感文件名明文） |
| `GET /api/v1/projects/:projectId/files/:fileId/download-url` | `SharedStaffAndEntrustAuthGuard` → 粗粒度 `file:download \| document:view_original` → `ProjectScopeGuard` → 限域查库后按 `sensitivity` 精校（委托方叠加密闸+逐次授权）+ 返回前同步写审计 | 路径参数 `projectId`、`fileId`；可选 `grantId?` | `200`: `{ fileId, downloadUrl, expiresAt, accessMode: 'SIGNED_URL' \| 'CONTROLLED_STREAM' }` |
| `GET /api/v1/files/stream/:signedToken` | `@Public()` + 验签 + 核验 `clock.now() < expiresAt` + 实时复核 `scanStatus === 'CLEAN'` 与 `lifecycleStatus === 'ACTIVE'`（任意异常统一返 `403`，禁返 `404`） | 签名短时令牌（不含敏感路径信息） | `200`: 二进制文件流（`Cache-Control: no-store`、`Content-Disposition: attachment`） |
| `DELETE /api/v1/projects/:projectId/files/:fileId` | `SharedStaffAndEntrustAuthGuard` → `file:delete`（`CLIENT_READONLY` 返 `403`）→ `ProjectScopeGuard` + `Idempotency-Key >= 16` + 锁与 CAS | `{ reason: string, expectedVersion: number }` | `200`: `{ fileId, lifecycleStatus: 'SOFT_DELETED', deletedAt, version }`（`legalHold=true` 返 `409 FILE_RETENTION_LOCKED`） |
| `POST /api/v1/projects/:projectId/files/:fileId/original-grants` | `SharedStaffAndEntrustAuthGuard` → `file:original_grant` → `ProjectScopeGuard` + `Idempotency-Key >= 16` | `{ granteeActorId, reason, ttlMinutes? }` | `201`: `{ grantId, fileId, status: 'ACTIVE', expiresAt }` |
| `PATCH /api/v1/projects/:projectId/files/:fileId/legal-hold` | `SharedStaffAndEntrustAuthGuard` → `file:legal_hold` → `ProjectScopeGuard` + `Idempotency-Key >= 16` + 锁与 CAS | `{ legalHold: boolean, reason: string, expectedVersion: number }` | `200`: `{ fileId, legalHold, version }` |

### 6.3 统一错误码与判定优先级
- **与 `#50` 口径衔接说明**：`#50` 验收条目简写「越权、跨项目、未登录下载返回 403，且不泄露文件是否存在」。为与已合入底座 `P-01` §6.3 / `X-3-6` §3.3 保持 1:1 契约统一，认证 API 路由对未登录/失效令牌或 `TENANT` 误入共享路由统一返回 **`401 AUTH_UNAUTHORIZED`**（`AUTH_TOKEN_EXPIRED` / `AUTH_SESSION_REVOKED`），对角色越权、跨项目（含存在与不存在 `fileId`）、委托方写操作、原件开关关闭或无逐次授权统一返回 **`403 AUTH_FORBIDDEN`**，对 `@Public()` `/stream/:signedToken` 过期/篡改/文件非 `ACTIVE`/非 `CLEAN` 统一返回 **`403`**（`FILE_URL_EXPIRED` / `AUTH_FORBIDDEN` / `FILE_SCAN_PENDING` / `FILE_INFECTED_QUARANTINED`，**绝不返回 `404`**），全面杜绝存在性泄露。

| HTTP 状态码 | `error.code` | 触发场景与安全约束 |
|---|---|---|
| `401` | `AUTH_UNAUTHORIZED` / `AUTH_TOKEN_EXPIRED` / `AUTH_SESSION_REVOKED` | 未登录、伪造令牌、`TENANT` 令牌误入共享路由或外部令牌误入 `InternalAuthGuard` 路由、令牌过期或会话已撤销（复用 `P-01`） |
| `403` | `AUTH_FORBIDDEN` | 无角色权限、跨项目读写（`EXISTING`/`MISSING` 同构）、`CLIENT_READONLY` 写操作、`entrustCanViewOriginalDocs=false`、无有效逐次授权、签名链接被篡改或 `/stream` 目标已非 `ACTIVE`；零写入、不泄露存在性 |
| `400` | `IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_TOO_SHORT` | 写接口缺失 `Idempotency-Key` 或 `< 16` 字符（复用 `P-01`） |
| `400` | `FILE_REQUIRED` / `FILE_TYPE_NOT_ALLOWED` / `FILE_SIZE_EXCEEDED` / `FILE_CHECKSUM_MISMATCH` | 空文件、魔数 MIME 非白名单或与扩展名冲突、超单文件大小上限、SHA-256 校验失败 |
| `403` | `FILE_SCAN_PENDING` / `FILE_INFECTED_QUARANTINED` | 文件尚未通过扫描或已命中病毒隔离，禁止下载与业务单据正式绑定 |
| `403` | `FILE_URL_EXPIRED` | 短时签名下载链接达到 `clock.now() >= expiresAt`（禁返 `404`） |
| `409` | `FILE_RETENTION_LOCKED` / `CONFLICT` | `legalHold=true` 拒软删与物理清理、保留期内拒物理清理；CAS `expectedVersion` 冲突、幂等键载荷冲突、`bizRefId` 已被他单占用或非法状态流转 |
| `404` | `FILE_NOT_FOUND` | **仅限已通过 `ProjectScopeGuard` 校验的授权项目内**，按 `(id = :fileId AND projectId = :projectId)` 限域查库缺失，或文件已处于 `SOFT_DELETED` / `EXPIRED_ARCHIVED` / `PURGED`（防借授权项目 A 路由探测项目 B `fileId` 产生 403/404 侧信道） |
| `500` | `AUDIT_WRITE_FAILED` | `P-03` 审计写库失败，导致业务写事务整体回滚或敏感读下载被阻断返回 |

- **下载与详情鉴权判定顺序（与 Guard 链 1:1 一致，固定不可颠倒）**：`1. SharedStaffAndEntrustAuthGuard 认证（401）` → `2. 路由级粗粒度 RbacPermissionGuard（至少持 file:download 或 document:view_original，否则 403）` → `3. ProjectScopeGuard 校验 :projectId（未授权项目下 EXISTING/MISSING 同构 403，先于查库）` → `4. 按 (id = :fileId AND projectId = :projectId) 限域查库（缺失或 SOFT_DELETED / EXPIRED_ARCHIVED / PURGED 统一返 404 FILE_NOT_FOUND）` → `5. 按实查 file.sensitivity 精校 RBAC + 委托方开关与逐次授权（不满足返 403 AUTH_FORBIDDEN）` → `6. scanStatus === 'CLEAN' 校验（403 FILE_SCAN_PENDING / FILE_INFECTED_QUARANTINED）` → `7. 同步写审计（纯读走 recordReadAccess；委托方消费逐次授权单同事务走 record(tx)；失败返 500 AUDIT_WRITE_FAILED 阻断）` → `8. 签发短时下载链接或受控流`。

### 6.4 跨模块对接契约（业务模块、`P-03` 审计、`X-3-6` 工厂）
- **业务 `fileId` 绑定断言服务（`FileAssetBindingService`）**：供 `RQ-002`、`RQ-005`、`#13`、`#17`、`#18` 在业务写事务 `tx` 内调用 `assertAndBindFile(tx, { fileId, projectId, roomId?, expectedBizType, bizRefId })`：
  1. 先执行 `SELECT pg_advisory_xact_lock(hashtext('file_asset'), hashtext($fileId))` 串行化并发绑定；
  2. 校验文件存在且 `file.projectId === projectId`（否则抛 `403 AUTH_FORBIDDEN`）；若双方均存在 `roomId` 且不一致（或文件已归属其他房间）抛 `403 AUTH_FORBIDDEN`；
  3. 校验 `file.bizType === expectedBizType`（否则 `400 FILE_TYPE_NOT_ALLOWED`）、`file.lifecycleStatus === 'ACTIVE'`（否则 `404 FILE_NOT_FOUND`）、`file.scanStatus === 'CLEAN'`（否则 `403 FILE_SCAN_PENDING` / `FILE_INFECTED_QUARANTINED`）；
  4. **防同项目跨单据盗绑**：强制校验 `file.bizRefId === null || file.bizRefId === input.bizRefId`（已被其他业务单据绑定抛 `409 CONFLICT`，对齐 `RQ-005` 独占约束）；若 `file.bizRefId === null`，以 `where: { id: fileId, version: file.version }` 执行 CAS 写入 `bizRefId` 并递增 `version`（冲突抛 `409 CONFLICT`）。
- **与 `P-03`（`#52`/`#85`）审计对齐**：
  - 1:1 复用 `P-03` §6.1 `AuditLogWriter`、`resourceType: 'FILE_ASSET'`、`resourceId: fileId`、`projectId`、`roomId?`、`money: null`，并全量接入 `P-03` §6.2 `@RequireAudit(actionCode | actionCode[])` 与 `REQUIRED_AUDITED_ACTIONS`（幂等重放命中缓存时不重复写审计）：
    - 同事务 `record(tx, event)`：涵盖 `P-03` §6.2 收录的 `file:upload`、`file:scan_result_update`、`file:quarantine`、`file:delete`、`file:delete_expired`、`file:legal_hold`、`file:original_grant`，以及委托方消费逐次授权单时的 `document:view_original`；审计失败整事务回滚。
    - 读前同步 `recordReadAccess(event)`：涵盖普通附件 `file:download` 与内部员工纯读 `document:view_original`；审计写入失败返回 `500 AUDIT_WRITE_FAILED` 阻断返回，绝不静默放行。
- **与 `X-3-6`（`#53`）测试工厂对齐**：复用 `createFileAsset(ctx, overrides)`（`X-3-6` §5.1 / §6.3），默认生成「测试-勿用」前缀安全显示名、`projectId`、合成测试文件内容与校验和、可覆写 `roomId`/`bizType`/`scanStatus`/`retentionExpiresAt`。

## 7. 验收标准

以下条款逐条对应 `#50` 全部验收项，在固定业务时钟 `2026-12-08`（`Asia/Shanghai`）及真实 PostgreSQL 16 测试库下验证，全程使用「测试-勿用」前缀假数据与合成测试文件，严禁真实个人数据：

- [ ] **AC-01 上传元数据、魔数 MIME 校验与幂等重放**：上传合法文件返回 `fileId` 并落库 `projectId`/`roomId?`/`bizType`/`sensitivity`/`mimeType`/`sizeBytes`/`sha256`/`uploadedBy`/`uploadedAt`，初始 `scanStatus = 'PENDING_SCAN'`；空文件返回 `400 FILE_REQUIRED`；伪造扩展名（如可执行文件改后缀 `.jpg`）被魔数嗅探拦截返回 `400 FILE_TYPE_NOT_ALLOWED`；超单文件上限返回 `400 FILE_SIZE_EXCEEDED`；缺失或 `< 16` 字符 `Idempotency-Key` 返回 `400`；同幂等键同内容重放返回同一 `fileId` 且不产生重复记录/对象/审计，同幂等键异内容返回 `409 CONFLICT`。
- [ ] **AC-02 病毒扫描状态机与隔离**：处于 `PENDING_SCAN` 的文件请求下载或业务绑定返回 `403 FILE_SCAN_PENDING`；扫描通过转 `CLEAN` 后允许下载与 `assertAndBindFile` 绑定（跨单据抢占重绑返 `409 CONFLICT`）；扫描命中恶意转 `INFECTED` → `QUARANTINED`（调用隔离迁移），禁止下载（`403 FILE_INFECTED_QUARANTINED`）与业务绑定，且不可逆转回 `CLEAN`（`409 CONFLICT`）。
- [ ] **AC-03 私有访问、短时签名过期与越权零泄露**：未登录及 `TENANT` 访问项目文件共享路由返回 `401 AUTH_UNAUTHORIZED`；无角色权限、`CLIENT_READONLY` 写操作、跨项目（双项目 `测试-勿用·项目-A` / `B`，分别探测 `EXISTING` 与 `MISSING` `fileId`）均返回同构 `403 AUTH_FORBIDDEN`（禁返 `404`）、零写入；授权项目 A 路由传不存在或已 `SOFT_DELETED`/`EXPIRED_ARCHIVED`/`PURGED` 或项目 B 的 `fileId` 统一返 `404 FILE_NOT_FOUND`（无 403/404 侧信道）；`@Public()` `/stream/:signedToken` 过期返 `403 FILE_URL_EXPIRED`、篡改或目标非 `ACTIVE` 返 `403 AUTH_FORBIDDEN`（禁返 `404`）；`roomId` 与 `:projectId` 不一致返回 `403 AUTH_FORBIDDEN`。
- [ ] **AC-04 证件原件独立权限与委托方开关（`#19`/`#26`）**：`TENANT_ID_ORIGINAL` 与 `TENANT_QUALIFICATION_DOC` 强制映射为 `ORIGINAL_DOCUMENT`，普通 `file:download` 无法访问（`403 AUTH_FORBIDDEN`）；经 `SharedStaffAndEntrustAuthGuard` 认证的 `CLIENT_READONLY` 在 `entrustCanViewOriginalDocs` 默认 `false` 时访问返回 `403 AUTH_FORBIDDEN`；开启开关且持有有效逐次授权单时单次放行（`200`）并同事务置 `CONSUMED` 写审计，并发/二次复用同一授权单返回 `403 AUTH_FORBIDDEN`。
- [ ] **AC-05 加密边界与保留期到期清理**：代码与配置无硬编码密钥；`legalHold = true` 时 `file:delete` 逻辑软删与物理清理均返回 `409 FILE_RETENTION_LOCKED`；`legalHold = false` 且处于保留期内（含 `retentionExpiresAt = null` 或 `clock.now() < retentionExpiresAt`）允许 `file:delete` 逻辑软删为 `SOFT_DELETED`，但任何物理清理均返 `409 FILE_RETENTION_LOCKED` 且定时任务不误清理 `retentionExpiresAt = null` 记录；`FixedClock` 推进至 `retentionExpiresAt` 当日（`Asia/Shanghai`）且无锁定时，清理任务流转为 `EXPIRED_ARCHIVED`/`PURGED` 并同事务写 `file:delete_expired` 审计。
- [ ] **AC-06 同事务与读操作审计（联动 `#52`/`#85`）**：上传、扫描结果更新、隔离、删除、法律保留锁、签发原件授权、保留期清理及委托方消费逐次授权单均在同一事务调用 `AuditLogWriter.record(tx, ...)`（`money: null`），模拟审计异常时数据库写全部回滚并返回 `500 AUDIT_WRITE_FAILED`；普通下载（`file:download`）与内部原件查看（`document:view_original`）在返回前同步调用 `AuditLogWriter.recordReadAccess`，模拟审计失败时返回 `500 AUDIT_WRITE_FAILED` 并阻断下载。
- [ ] **AC-07 脱敏与日志安全（联动 `#82`）**：日志输出与错误响应不含原始敏感文件名、明文手机号/证件号/姓名或密钥；展示元数据经 `@sgx/domain-rules/masking` 脱敏，写入拦截掩码占位，无自写掩码逻辑。
- [ ] **AC-08 权限矩阵测试与变异分数门槛**：文件操作码纳入 `P-01` 权限矩阵并由 `X-3-6` `runPermissionMatrixSuite` 驱动验证（无 `skip`/`todo`/`expect.soft`）；文件访问鉴权与状态机判定核心模块变异测试分数 ≥ 80%。

| 测试层级 | 建议路径 | 核心覆盖点 |
|---|---|---|
| 单元测试 | `apps/api/test/files/file-policy.spec.ts` | `FileBizType -> FileSensitivity` 映射、魔数 MIME 校验、状态机合法/非法流转、`ClockPort` 签名与保留期边界 |
| 真 PG 集成测试 | `apps/api/test/files/file-storage.integration.spec.ts` | 上传幂等重放、锁+CAS 并发、病毒隔离、原件开关与逐次授权消费、保留期锁定与到期清理、同事务审计回滚与读审计阻断 |
| 契约测试 | `apps/api/test/files/file-contract.spec.ts` | Zod 入参/出参、统一信封（含流下载免包装兼容）与 `FILE_*` / `AUTH_*` 错误码 |
| 权限矩阵测试 | `apps/api/test/auth/permission-matrix.spec.ts` | 接入 `file:*` 与 `document:view_original` 操作 probe，覆盖角色越权与跨项目 `EXISTING`/`MISSING` 同构 `403` |

## 8. 待确认项

以下未拍板项在负责人确认前一律保持「待确认」，严禁臆造为业务硬断言或写死阈值：

| 编号 | 待确认项 | 关联 Issue | 确认前兜底约束 |
|---|---|---|---|
| `TBD-FILE-01` | 底层私有对象存储选型（腾讯云 COS / CloudBase Storage / 自建 MinIO / 兼容 S3） | `#50` | 通过 `ObjectStoragePort` 抽象隔离，本地与 CI 集成测试采用内存/本地适配或测试容器，不写死云厂商 SDK |
| `TBD-FILE-02` | 上传传输模式（客户端预签名直传 + 回调确认 vs 服务端受控流中转） | `#50` | 接口契约兼容两种模式，均强制完成魔数嗅探、`sha256` 校验与 `PENDING_SCAN` 初始态 |
| `TBD-FILE-03` | 各 `FileBizType` 单文件大小上限、允许的 MIME 类型与魔数/扩展名白名单 | `#50`/`#12` | 通过环境/策略配置注入，测试断言校验器行为与配置驱动拒绝，不硬编码未定上限 |
| `TBD-FILE-04` | 证件材料、合同扫描件、报修照片、验房照片、房源附件各自保留年限，及到期策略（冷归档 vs 物理清理） | `#50` | 确认前 `retentionExpiresAt` 允许为 `null`（不自动物理清理），清理逻辑按配置与 `ClockPort` 可测 |
| `TBD-FILE-05` | 静态加密与密钥管理方案（对象存储 SSE-S3/SSE-KMS vs 应用层信封加密 + KMS） | `#50`/`#82` | 抽象 `FileCryptoPort`，仅存 `encryptionMode`/`kmsKeyId` 元数据，严禁密钥硬编码或入日志 |
| `TBD-FILE-06` | 病毒扫描引擎选型（如 ClamAV / 云内容安全）、同步 vs 异步触发、扫描超时阈值、重试与隔离区留存期限 | `#50` | 通过 `VirusScannerPort` 解耦，扫描完成前严格 Fail-Closed（`PENDING_SCAN` 不可下载） |
| `TBD-FILE-07` | 短时签名下载 URL 有效期（普通附件 vs 证件原件是否区分 TTL，及是否限制单次下载） | `#50`/`#19` | TTL 参数配置化，测试通过 `ClockPort` 验证 `[issuedAt, expiresAt)` 到期边界，不写死分钟数 |
| `TBD-FILE-08` | §3.3 待确认角色授权矩阵、`document:view_original` 内部角色权限、委托方逐次授权审批角色与授权单有效时长、`entrustCanViewOriginalDocs` 是否支持按项目覆盖及最终开关值 | `#50`/`#51`/`#19`/`#26` | 矩阵未确认单元格维持 `PENDING`；`entrustCanViewOriginalDocs` 默认 `false` 且逐次授权默认关闭 |
| `TBD-FILE-09` | 租客端（`TENANT`）上传报修照片与查看本人合同扫描件的外部路由、体积限制与范围细则 | `#21`/`#22`/`#50` | 外部主体通过 `#22` 独立 Guard 隔离，不混入内部路由，确认后按独立 PR 接入 |
| `TBD-FILE-10` | 未绑定任何业务单据的孤儿上传文件自动清理窗口时长 | `#50` | 未拍板前不自动物理删除未绑定记录，由配置化回收任务后续启用 |

## 9. 影响面与回滚方案

### 9.1 影响面
- **下游业务模块**：`#12`（RQ-005 租客证件与资格材料）、`#13`（RQ-006 合同扫描件）、`#17`（RQ-010 报修照片）、`#18`/`#77`（RQ-011 验房照片）、`#19`/`#26`（RQ-012 委托方原件查看）、`#9`/`#57`/`#63`（RQ-002/004 房源与交接附件）与 `#21`（RQ-014 租客端）统一仅引用 `fileId` 并调用 `FileAssetBindingService`。
- **协同底座**：直接复用 `P-01` 认证/RBAC/项目范围守卫、`P-03` `AuditLogWriter` 同事务与读审计接口、`X-3-6` `ClockPort` 与 `createFileAsset` 数据工厂；零改动所有冻结路径文件。

### 9.2 单 PR 拆分计划与回滚方案
严格遵守「一个 PR 只做一件事、权限/迁移不混在同一 PR、单 PR 有效改动 ≤ 400 行」：
- **PR-1（本 Spec，纯文档）**：仅新增 `docs/specs/P-02-file-storage.md`，零运行代码影响。
- **PR-2（数据迁移 PR）**：仅新增 `file_assets` 与 `file_original_access_grants` 两张增量表 Prisma 模型与迁移脚本，不改动既有业务表。
- **PR-3（核心策略与纯单测 PR）**：新增 `FileBizType`/`FileSensitivity` 策略、魔数 MIME 校验、状态机与端口接口及纯单测（无库依赖）。
- **PR-4（上传/下载/扫描/保留期服务与集成测试 PR）**：显式依赖 `#53` 经负责人审批的 CI PostgreSQL 16 环境 PR、`#51` RBAC 与 `#52` `AuditLogWriter` 先行合入；实现 `apps/api/src/files/` 模块、审计联动与真 PG 集成测试。
- **PR-5（权限矩阵扩展与外部只读开关测试 PR）**：将 `file:*` 与 `document:view_original` probe 接入 `permission-matrix.spec.ts`，验证跨项目与委托方开关默认关闭。
- **回滚方案**：
  - Spec 文档与各代码 PR 收口在独立路径（`docs/specs/P-02-file-storage.md`、`apps/api/src/files/`），按单 PR 粒度 `git revert` 即可无副作用回滚；测试环境按规范执行冒烟验证（`/`、`/dashboard`、`/favicon.ico` 与 `X-Robots-Tag: noindex, nofollow`）。
  - `file_assets` 与 `file_original_access_grants` 为纯增量表，回滚业务代码后保留空表不影响既有功能；若需清表须经独立迁移 PR 执行。若委托方原件功能出现风险，可立即将配置开关 `entrustCanViewOriginalDocs` 置为 `false` 瞬时止损，无需发版。
