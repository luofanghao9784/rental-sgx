# RQ-005 租客登记与资格审核规格说明

> - 需求编号：`RQ-005`（M1-交付，优先级 `P0`）
> - 关联 Issue：`#12`（主交付）；决策台账：`#28`（一家庭一间 + 同住人独立表去重）、`#26`（委托方查看证件原件默认关闭）
> - 协同底座：`P-01`（`#51`/`#84` 内部认证与 RBAC）、`P-02`（`#50` 文件/附件存储）、`P-03`（`#52`/`#85` 统一审计日志）、`X-3-6`（`#53`/`#86` 测试基建）、`#82`（脱敏与 PII 加密）
> - 依据：`AGENTS.md`、《时光序新系统-交接文档》RQ-005 / §4.1 / §4.3.3 / §6.1-1 / §7.1 / §10，以及既有代码 `apps/web/src/prototype/tenant-actions.ts`、`packages/domain-rules/src/masked-placeholder.ts`、`packages/domain-rules/src/masking.ts`、`docs/原型走查脚本与验收清单.md`（流程 B）。

## 1. 背景与目标

### 1.1 背景
时光序保租房系统为独立新建系统，后端尚无租客主数据表、同住人独立表、申请材料清单模型与资格审核状态机。历史参考方案将同住人存为 JSON blob，无法对证件号建立数据库唯一索引，也不能强约束「一家庭一间」；当前 M0 原型（`/tenants`、`/tenants/new`、`/tenants/[tenantId]`、`/tenants/[tenantId]/cohabitants`）仅在前端内存 store 中演示流程 B，尚未接入真实持久化、PII 加密盲索引、文件底座与审计底座。

### 1.2 目标
1. 建立「租客主数据 + 家庭表 + 同住人独立表 + 证件号唯一注册表 + 材料绑定表 + 审核留痕表」规范化持久化模型，所有个人敏感字段采用静态加密列 + `hmacBlindIndex` 盲索引落库，严禁明文存储或对明文建唯一索引。
2. 落地租客登记材料清单（仅引用 `P-02` `fileId` 且独占防盗绑）、四条申请条件判定（含 `Asia/Shanghai` 精确年龄边界）、承租人 + 同住人全库证件号唯一去重、以及「一家庭一间」强校验。
3. 建立「待初审 → 待终审 → 已通过 / 已驳回」两级资格审核状态机，绑定 `P-01` 权限与项目级数据范围、`P-03` 同事务不可篡改审计、`Idempotency-Key >= 16` 幂等与事务锁并发防竞态，支撑下游签约（`#13`）、委托方只读（`#19`）与租客手机端（`#21`）。

## 2. 范围与非目标

### 2.1 范围内（做）
- 租客建档、编辑、列表/详情查询（统一脱敏展示）与材料清单勾选/绑定（仅存 `P-02` 的 `fileId`）。
- 四条申请条件纯函数判定引擎（年龄 ≤ 50、高新区无房、贵阳工作、一家庭一间）及 `Asia/Shanghai` 精确生日边界计算。
- 同住人独立表（`Cohabitant`）增删查与承租人 + 同住人跨表全库证件号唯一性防竞态守卫。
- 两级审核状态机（现场初审 `LEASING` → 住建终审，含驳回分支）、只追加审核留痕与 `P-03` 同事务审计接入。

### 2.2 非目标（不做）
- **不自建文件存储**：证件正反面与资格证明原件的上传、静态加密、病毒扫描、短时签名与原件访问审计全部委托 `P-02`（`#50`），本模块严禁自建文件表或保存 `objectKey` / 签名 URL / 文件二进制。
- **不自建认证与审计底座**：内部员工认证/RBAC/项目范围复用 `P-01`（`#51`），外部主体（租客/委托方）认证归 `#22`，审计日志复用 `P-03`（`#52`）。
- **不越界下游业务**：不做合同签约与备案（`#13`/`#67`）、不做续租免重审流转（`#64`）、不做委托方只读报表页（`#19`）与租客手机端（`#21`）、不做住建局外部政务接口自动对接、不做 OCR 识别。
- **严守架构与冻结路径红线**：严格遵守「项目—楼栋—房间」（`PROJECT > BUILDING > ROOM`）三级归属，严禁引入门店、城市（组织维度）或租户/公司隔离列；不修改冻结路径文件（`http-envelope.ts`、`prisma.service.ts`、`masked-placeholder.ts`、`money.ts`、`scripts/ci/**` 等）。

## 3. 角色与权限矩阵

### 3.1 与 `P-01` 对齐的主体与项目数据范围
- 内部角色严格复用 `P-01` §3.1 枚举：`InternalRoleCode = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER'`；主体类型 `ActorType = 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT' | 'SYSTEM'`。
- 所有租客、家庭、同住人、材料与审核记录均强制归属 `projectId`，沿 `P-01` §3.2 `ProjectScopeGuard` 校验：服务端从数据库反查资源真实 `projectId` 再比对 `ProjectDataScope`，跨项目读写（含探测不存在 ID）统一返回 `403 AUTH_FORBIDDEN`，严禁返回 `404` 泄露存在性，且零写入。

### 3.2 租客资格域操作权限矩阵（严格对齐 `P-01` §3.3 与 `X-3-6` §3.2 单一数据源）
以下操作码全部纳入 `P-01` §3.4 `PermissionMatrixEntry<MatrixRoleCode>` 单一数据源（`tenant:read` 为本域读接口补齐项，`tenant:write`/`tenant:initial_review`/`tenant:final_review`/`document:view_original` 与 `P-01` §3.3 保持 1:1 一致）；标「待确认」单元格在负责人签字固化前保持 `PENDING`，代码中严禁硬编码角色判断或生成 `skip`/`todo` 测试：

| 操作码（`operationCode`） | `LEASING` 租赁负责人 | `FINANCE` 财务 | `BUSINESS_MANAGER` 业务经理 | `REGIONAL_MANAGER` 分管/区域经理 | `CLIENT_READONLY` 委托方只读 | 权限边界与来源依据 |
|---|---|---|---|---|---|---|
| `tenant:read` | 允许 | 待确认 | 待确认 | 待确认 | 允许（经 `#22` 共享读） | 列表/详情仅返统一脱敏字段；跨项目 `403`（`#12`/`#19`/`#51`） |
| `tenant:write` | 允许 | 拒绝 | 待确认 | 待确认 | 拒绝 | 租客登记、资料更新、材料绑定、同住人增删（`P-01` §3.3、`#12`） |
| `tenant:initial_review` | 允许 | 拒绝 | 拒绝 | 拒绝 | 拒绝 | 现场初审仅限租赁负责人（`P-01` §3.3、`#12` AC-3） |
| `tenant:final_review` | 待确认 | 待确认 | 待确认 | 待确认 | 拒绝 | `#12` 明确待确认（原型暂用 `BUSINESS_MANAGER`），必须走 `@RequirePermission` 查矩阵，禁止写死角色 |
| `document:view_original` | 待确认 | 待确认 | 待确认 | 待确认 | 拒绝（默认） | 证件与资格证明原件独立权限，委托方受开关+逐次授权双闸控制（`#19`/`#26`/`#50`） |

### 3.3 认证通道隔离与外部主体边界（严格对齐 `P-01` §6.4 与 `P-02` §3.1/§3.4）
- **内部路由硬隔离（`InternalAuthGuard`）**：§6.1 内部管理路由仅签发并放行 `INTERNAL_STAFF`；任何 `EXTERNAL_SUBJECT`（含 `CLIENT_READONLY` 与 `TENANT`）令牌误入内部管理路由均先在认证层返回 **`401 AUTH_UNAUTHORIZED`**，不进入 RBAC 或业务逻辑。
- **外部 / 共享认证通道（归 `#22` 外部认证 Guard）**：
  - **委托方只读账号（`CLIENT_READONLY`，归 `#19`/`#22`）**：经 `#22` 共享读认证通道复用脱敏查询服务，仅可在授权项目内只读查看租客资格名单与详情（脱敏字段）；若在共享/外部通道发起任何写操作，经 RBAC 返回 **`403 AUTH_FORBIDDEN`** 且零写入。
  - **租客外部主体（`TENANT`，归 `#21`/`#22`）**：经 `#22` 外部认证通道仅可只读查询**本人**脱敏后的资格审核状态与档案摘要；跨租客读取或越权写操作返回 **`403 AUTH_FORBIDDEN`**（误入内部路由则返 `401 AUTH_UNAUTHORIZED`）。
- **证件原件查看双通道审计（对齐 `P-02` §3.4 / §6.4）**：开关 `entrustCanViewOriginalDocs` 默认 `false`。内部员工持 `document:view_original` 权限查看原件时，由 `P-02` 在返回链接/流前同步调用 `P-03` `AuditLogWriter.recordReadAccess(event)`（失败阻断返 `500 AUDIT_WRITE_FAILED`）；委托方在开关为 `true` 且持有有效逐次授权单（`FileOriginalAccessGrant`）查看原件时，由 `P-02` 在同一 `prisma.$transaction` 内加锁 CAS 消费授权单为 `CONSUMED` 并调用 `AuditLogWriter.record(tx, event)` 写入 `document:view_original` 审计日志，提交成功后才返回短时下载链接（失败整事务回滚、授权单不消费并返 `500 AUDIT_WRITE_FAILED`）。

## 4. 业务规则（金额、账期、时区、舍入、边界日期）

### 4.1 金额、账期与舍入适用性
- 本模块不直接执行租金、押金、定金、逾期违约金、清洁费或账期切分计算，不涉及 `Decimal(14,2)` / `Decimal(14,4)` / `ROUND_HALF_UP` 算术路径；同步写入 `P-03` 审计日志时 `money` 字段固定传 `null`（金额三列落库为 `null`）。
- 续租（`#64`）沿用已通过资格的租客主数据，**免重审资格**；新签合同（`#67`）仅允许选择 `stage === 'APPROVED'` 且所属家庭无在租合同的租客。

### 4.2 时区、统一时钟与年龄边界日期
- **统一时钟与时区**：模块内禁止直接调用 `new Date()` / `Date.now()`，统一注入 `X-3-6` §6.1 `ClockPort`（测试基准日 `2026-12-08`，业务时区 `Asia/Shanghai`）。所有时间戳列存 UTC `timestamptz`，展示转 `Asia/Shanghai`；出生日期（`birthDate`）与预计入住日（`expectedMoveInDate`）按 `Asia/Shanghai` 自然日（`YYYY-MM-DD`）存储并经 `parseIsoDateStrict` 校验。
- **周岁精确计算与防负周岁绕过**：按「参考日（`expectedMoveInDate`，未填取 `ClockPort.todayIso()`）与出生日期的 `(年, 月, 日)` 逐日比较」计算周岁，严禁年份直接相减或浮点除法；且强制要求 `birthDate <= referenceDate`（禁止未来出生日期产生负周岁绕过 `<= 50`）：

| 边界编号 | 测试场景（基准入住日 `2026-12-08`，`Asia/Shanghai`） | 确定性判定结果 |
|---|---|---|
| `AGE-01` | 出生日 `1991-12-08`（`测试-勿用·租客甲`，35 岁） | `computedAge = 35`，**通过** |
| `AGE-02` | 出生日 `1976-12-08`（入住日当天恰好满 `50` 岁） | `computedAge = 50 <= 50`，**通过** |
| `AGE-03` | 出生日 `1975-12-09`（入住日尚未过 51 岁生日） | `computedAge = 50 <= 50`，**通过** |
| `AGE-04` | 出生日 `1975-12-08`（入住日当天满 `51` 岁）或 `测试-勿用·租客丁`（52 岁） | `computedAge >= 51`，拒绝 `422 TENANT_AGE_EXCEEDED` |
| `AGE-05` | 出生日期为空；或非法自然日（如 `2026-02-29`）；或未来日期（`birthDate > referenceDate`，如 `2026-12-09`） | 空值拒绝 `400 BIRTH_DATE_REQUIRED`；非法或未来日期拒绝 `400 BIRTH_DATE_INVALID`（防负周岁绕过） |
| `AGE-06` | `FixedClock` 置 `2026-12-07T15:59:59Z`（上海 `12-07`）vs `16:00:00Z`（上海 `12-08`） | `TZ=UTC` 与 `TZ=Asia/Shanghai` 下周岁判定完全一致（对齐 `X-3-6` `DATE-07`） |
| `AGE-07` | `2/29` 出生者在非闰年（如 `2026`）的生日归属 | **待确认**（`TBD-RQ005-03`）；封装可替换 `leapFeb29Policy`，暂不写死硬断言 |

### 4.3 租客登记材料清单（复用 `P-02` `fileId` 且独占防盗绑）
登记与 `PATCH` 补正提交前必须完成材料清单校验；每个材料项仅绑定 `P-02` 返回的 `fileId`（UUID），绑定时强制校验：
1. `FileAsset` 满足 `projectId` 一致、`bizType` 匹配、`lifecycleStatus === 'ACTIVE'`、`scanStatus === 'CLEAN'`，且 `FileAsset.bizRefId === null || FileAsset.bizRefId === tenantId`（已被他人/他单绑定返回 `409 CONFLICT`，严禁覆盖他人 `bizRefId`；跨项目引用统一返回 `403 AUTH_FORBIDDEN`）。
2. **`fileId` 独占约束**：同一 `fileId` 在全库仅允许绑定至唯一的单个材料槽位与唯一租客（`TenantMaterial.fileId` `UNIQUE`），禁止将同一 `fileId` 同时绑至 `ID_CARD_FRONT` 与 `ID_CARD_BACK` 绕过「正反面 2 份」校验，亦禁止同项目内跨租客复用他人 `fileId`（冲突返回 `409 CONFLICT`）。

| 材料类别（`TenantMaterialType`） | 对应 `P-02` `FileBizType` | 份数 / 适用条件 | 校验规则 |
|---|---|---|---|
| `ID_CARD_FRONT` / `ID_CARD_BACK` | `TENANT_ID_ORIGINAL` | 身份证正反面共 **2** 份不同 `fileId`（必传） | 缺任一面 → `MATERIAL_INCOMPLETE`；同 `fileId` 复用 → `409 CONFLICT`；空文件 → `FILE_REQUIRED` |
| `HOUSEHOLD_COVER` / `HOUSEHOLD_SELF` | `TENANT_QUALIFICATION_DOC` | 户口本户主页 + 本人页（必传） | 缺任一页 → `MATERIAL_INCOMPLETE` |
| `EMPLOYMENT_CERT` | `TENANT_QUALIFICATION_DOC` | 在职证明（盖鲜章，必传） | 未上传或未勾选鲜章核验 → `MATERIAL_INCOMPLETE` |
| `MARRIAGE_CERT` | `TENANT_QUALIFICATION_DOC` | 婚姻状况 = `MARRIED`（已婚）必传 | 婚姻分支缺失 → `MATERIAL_INCOMPLETE` |
| `DIVORCE_CERT` | `TENANT_QUALIFICATION_DOC` | 婚姻状况 = `DIVORCED`（离异）必传 | 婚姻分支缺失 → `MATERIAL_INCOMPLETE` |
| `UNMARRIED_COMMITMENT` | `TENANT_QUALIFICATION_DOC` | 婚姻状况 = `UNMARRIED`（未婚）必传 | 婚姻分支缺失 → `MATERIAL_INCOMPLETE` |

> 说明：已婚/离异细项（如配偶材料、离婚协议附页）、同住人是否必传身份证原件及草稿暂存规则属未拍板细则，见 §8 `TBD-RQ005-05`。

### 4.4 四条申请条件与「一家庭一间」强校验
1. **年龄达标**：按 §4.2 计算周岁满足 `0 <= computedAge <= 50`，未来/非法出生日期返回 `400 BIRTH_DATE_INVALID`，超龄返回 `422 TENANT_AGE_EXCEEDED`。
2. **住房条件**：高新区无自有住房（`ownsHighTechZoneProperty === false`），否则返回 `422 PROPERTY_OWNED`。
3. **工作地条件**：在贵阳市工作（`workCity` 命中贵阳规则，注：`workCity` 仅属 `#12` 申请资格申报字段，绝非组织/数据范围维度），否则返回 `422 WORK_CITY_INVALID`。
4. **「一家庭一间」强校验**：
   - **默认作用域（拍板前明确口径）**：按 `#28` 默认以「同一户口本户主页」规范化后的 `householdBlindIndex` 占位（抽象 `HouseholdKeyResolver`，见 `TBD-RQ005-02`）；多项目跨项目口径未拍板前，默认按**同项目内（`projectId` 作用域）**校验，与 `TenantHousehold` 唯一键及 §5.2 锁键严格一致。若 `TBD-RQ005-02` 后续拍板改为全库跨项目，则查重与锁键同步升级为全局 `householdBlindIndex`，且跨项目命中时遵循 `P-01` §3.2 严禁回显对端 `projectId`、房间号或合同号。
   - **双重强校验**：① 提交登记及 `PENDING_INITIAL` 下 `PATCH` 变更家庭标识时，校验同作用域家庭是否已有其他有效申请（`stage IN ('PENDING_INITIAL', 'PENDING_FINAL', 'APPROVED')` 且排除自身）或在租合同（合同状态非 `TERMINATED`，含 `PENDING_FILING` / `ACTIVE` / `EXCHANGING`），命中返回 `409 HOUSEHOLD_ALREADY_HAS_ROOM`；② 住建终审执行「通过」前在事务锁内再次强校验同家庭是否存在在租合同或其他有效占位，命中返回 `409 HOUSEHOLD_ALREADY_HAS_ROOM` 并保持 `PENDING_FINAL` 不变。
   - **驳回不阻断**：终审结论为「不通过（`REJECT`）」时不受「一家庭一间」阻断，允许正常驳回。

### 4.5 承租人 + 同住人全库证件号唯一、脱敏与假数据红线
- **规范化与盲索引**：证件号（18 位，末位小写 `x` 统一转大写 `X`）、手机号（11 位且以 `1` 开头）与姓名落库前统一经 `normalizeContactStorageValue` 清洗，再经 `PiiCryptoPort`（对齐 `P-01` `TBD-AUTH-10` 与 `#82`）生成加密列（`*Cipher`）与确定性盲索引（`hmacBlindIndex`）。
- **全库证件号唯一与单请求去重**：单次提交先校验承租人本人与 `cohabitants[]` 之间及 `cohabitants[]` 内部无重复；落库通过统一占位索引表 `identity_card_registries` 唯一约束 + 排序 `pg_advisory_xact_lock` 保证承租人 + 同住人全库有效占位唯一。同住人不走资格审核，允许空同住人列表；非 `REJECTED` 租客（含 `APPROVED`）均可按权限维护同住人，移除同住人时同事务释放对应占位行。
- **跨项目防泄露**：证件号与同项目记录冲突时返回 `409 TENANT_ID_DUPLICATED` 或 `409 COHABITANT_ID_DUPLICATED`；若与未授权项目冲突，仍强制阻断写入，但**严禁**回显对端项目 ID、房间号或承租人标识（守 `P-01` §3.2 防存在性泄露红线）。
- **脱敏唯一入口与写回拦截**：所有响应、列表、详情与审计快照中的姓名、手机号、证件号必须经 `packages/domain-rules/src/masking.ts`（`maskName`/`maskPhone`/`maskIdCard`/`maskPerson`）输出，严禁自写掩码或从脱敏文字反推原文；所有写入接口必须先过冻结文件 `packages/domain-rules/src/masked-placeholder.ts`（`isMaskedPlaceholder`/`contactNameUpdateError`/`phoneWriteError`/`hasContactMaskMarker`），检测到脱敏占位或非法不可见字符立即拒绝（`400 MASKED_VALUE_WRITE_FORBIDDEN`）。
- **假数据红线**：测试与种子数据统一带「测试-勿用」前缀，严禁真实个人数据、密码、Token 或真实云环境 ID 进入代码、日志、数据库或 PR。

## 5. 数据模型与状态机

### 5.1 核心数据表（Prisma + PostgreSQL）
严格遵循 `apps/api/prisma/schema.prisma` 红线：仅含 `projectId` 项目归属列，绝无门店 / 城市（组织维度）/ 租户列；并发主表带 `version Int @default(0)`；无明文 PII 列与明文 PII 索引：

| 模型 / 表名 | 核心字段与索引约束 | 用途与红线 |
|---|---|---|
| `TenantHousehold` (`tenant_households`) | `id` (UUID PK), `projectId` (UUID), `householdKeyCipher`, `householdBlindIndex`, `version Int @default(0)`, `createdAt`, `updatedAt`; `@@unique([projectId, householdBlindIndex])`, `@@index([householdBlindIndex])` | 家庭主表（对齐 `#28`）；默认按同项目盲索引唯一聚合，支撑「一家庭一间」事务锁与 CAS |
| `Tenant` (`tenants`) | `id` (UUID PK), `projectId` (UUID), `householdId` (FK), `archiveLabel` (非 PII 档案标识), `nameCipher`, `nameBlindIndex`, `idCardCipher`, `idCardBlindIndex`, `phoneCipher`, `phoneBlindIndex`, `gender`, `birthDate` (`@db.Date`), `maritalStatus`, `education?`, `householdAddressCipher?`, `employerCipher?`, `workCity`, `ownsHighTechZoneProperty`, `contactAddressCipher?`, `emergencyNameCipher`, `emergencyPhoneCipher`, `emergencyRelation`, `expectedMoveInDate?` (`@db.Date`), `stage` (`TenantQualificationStage`), `version Int @default(0)`, `createdAt`, `updatedAt`; `@@index([projectId, stage])`, `@@index([householdId])` | 承租人主数据表（对齐 `X-3-6` §5.1）；供 `#13`/`#19`/`#21` 复用；敏感列全加密 |
| `Cohabitant` (`tenant_cohabitants`) | `id` (UUID PK), `projectId` (UUID), `tenantId` (FK -> `tenants.id`), `nameCipher`, `nameBlindIndex`, `idCardCipher`, `idCardBlindIndex`, `phoneCipher`, `phoneBlindIndex`, `relation`, `version Int @default(0)`, `createdAt`, `updatedAt`; `@@unique([projectId, idCardBlindIndex])`, `@@index([tenantId])` | 同住人独立表（对齐 `#28`、`X-3-6` §5.1）；严禁存 JSON blob；不走资格审核 |
| `IdentityCardRegistry` (`identity_card_registries`) | `id` (UUID PK), `idCardBlindIndex` (UNIQUE), `projectId` (UUID), `holderType` (`'TENANT' \| 'COHABITANT'`), `holderId` (UUID), `tenantId` (UUID), `createdAt`; `@@index([tenantId])` | 承租人 + 同住人**跨表全库证件号唯一**强约束注册表；移除同住人时同事务删除对应占位行 |
| `TenantMaterial` (`tenant_materials`) | `id` (UUID PK), `projectId` (UUID), `tenantId` (FK), `materialType` (`TenantMaterialType`), `fileId` (UUID **UNIQUE**, 引用 `P-02` `FileAsset.id`), `fileBizType` (`TENANT_ID_ORIGINAL \| TENANT_QUALIFICATION_DOC`), `sealVerified` (`Boolean`), `createdAt`, `updatedAt`; `@@index([tenantId, materialType])` | 材料清单与 `P-02` 绑定表；只存 `fileId` 且全局独占防同租客跨槽位复用与跨租客盗绑 |
| `TenantReviewRecord` (`tenant_review_records`) | `id` (UUID PK), `projectId` (UUID), `tenantId` (FK), `reviewStage` (`'INITIAL' \| 'FINAL'`), `conclusion` (`'PASS' \| 'REJECT'`), `opinion`, `reviewerId` (UUID), `reviewerRole` (`InternalRoleCode`), `reviewerNameMasked`, `externalRefNo?`, `reviewedAt` (`timestamptz` UTC); `@@index([tenantId, reviewedAt])` | 两级审核只追加留痕表；与 `P-03` 统一审计日志同事务双写 |

### 5.2 并发写防竞态模式（事务锁 + 唯一索引 + CAS + 幂等）
所有业务写操作均在同一 `prisma.$transaction` 内按固定加锁顺序执行，杜绝死锁与并发穿仓：
1. **幂等键前置校验**：强制校验请求头 `Idempotency-Key >= 16` 字符，并在事务内落库幂等记录；同键同载荷重放返回原结果（不重复写库与审计），同键异载荷返回 `409 CONFLICT`。
2. **证件号全库去重锁**：对本次涉及的全部 `idCardBlindIndex` 按字典序升序依次执行 `SELECT pg_advisory_xact_lock(hashtext('id_card_blind_index'), hashtext($blindIndex))`，校验并写入 `identity_card_registries`（由 DB `UNIQUE(id_card_blind_index)` 最终兜底，捕获 `P2002` 转 `409 TENANT_ID_DUPLICATED` / `COHABITANT_ID_DUPLICATED`）。
3. **「一家庭一间」防并发锁**：登记、`PATCH` 改家庭标识及终审通过时，按当前默认项目作用域执行 `SELECT pg_advisory_xact_lock(hashtext('household_blind_index'), hashtext($projectId || ':' || $householdBlindIndex))`（若 `TBD-RQ005-02` 拍板跨项目生效，则切换为全局 `hashtext($householdBlindIndex)`），校验该家庭在租合同与有效申请/已通过记录并配合 `tenant_households.version` CAS 递增，防止同家庭双并发同时通过终审。
4. **租客主表状态机 CAS**：更新资料、增删同住人、初审、终审先执行 `SELECT pg_advisory_xact_lock(hashtext('tenant_qualification'), hashtext($tenantId))` 再按 `where: { id: tenantId, version: expectedVersion }` 执行 CAS 更新（冲突返 `409 CONFLICT`），最后同事务调用 `AuditLogWriter.record(tx, event)`（失败整事务回滚）。

### 5.3 两级资格审核状态机（`TenantQualificationStage`）
```text
[登记提交(材料齐全+条件通过+证件号唯一)]
                  │
                  ▼
          PENDING_INITIAL (待初审)
           ├── 初审通过 (LEASING, tenant:initial_review) ──▶ PENDING_FINAL (待终审)
           │                                                  ├── 终审通过 (tenant:final_review + 一家庭一间复核) ──▶ APPROVED (已通过, 可签约)
           │                                                  └── 终审不通过 (tenant:final_review, 不受一家庭一间阻断) ─▶ REJECTED (已驳回)
           └── 初审不通过 (LEASING, tenant:initial_review) ─▶ REJECTED (已驳回)
```
- **严格顺序约束**：跳过初审直接终审（`PENDING_INITIAL` 调终审）、对 `PENDING_FINAL` 重复初审、对 `APPROVED` / `REJECTED` 再次提交审核，均返回 `409 REVIEW_ORDER_INVALID` 且零写入。
- **阶段编辑与全量复核边界**：仅 `PENDING_INITIAL` 允许通过 `PATCH /api/v1/tenants/:tenantId` 修改核心资料、材料清单、家庭标识或证件号；服务端在同一写事务内**必须全量重跑材料清单齐全性与 `FileAsset` 独占绑定校验、四条申请条件（含年龄边界与「一家庭一间」复核）及全库证件号唯一性校验**，任一不满足即整事务回滚，防止通过 `PATCH` 绕过准入条件。进入 `PENDING_FINAL` / `APPROVED` / `REJECTED` 后禁止修改核心资格与身份字段（返回 `409 REVIEW_ORDER_INVALID`）。`REJECTED` 是否允许补正重提见 `TBD-RQ005-04`。

## 6. 接口契约

### 6.1 核心 HTTP 接口清单（内部员工路由）
以下均为内部管理路由，默认串联 `P-01` §6.4 `InternalAuthGuard`（仅放行 `INTERNAL_STAFF`，外部令牌返 `401 AUTH_UNAUTHORIZED`）→ `RbacPermissionGuard` → `ProjectScopeGuard`；`#19` 委托方只读名单与 `#21` 租客本人资格只读由 `#22` 外部/共享认证路由复用同一脱敏查询服务并强制隔离。全部接口遵守冻结文件 `apps/api/src/common/http-envelope.ts` 统一信封，写接口强制携带 `Idempotency-Key >= 16` 字符，所有拒绝均抛出 `DomainHttpException`：

| 方法与路径 | 鉴权与前置要求 | 请求体 / 查询参数（Zod 校验） | 成功响应 `data`（脱敏输出） | 对应 `P-03` `actionCode` |
|---|---|---|---|---|
| `GET /api/v1/projects/:projectId/tenants` | `tenant:read` + 项目范围 | `stage?`、`keyword?`（仅匹配 `archiveLabel`/编号，禁按明文 PII 模糊查）、`page`、`pageSize` | `200` 分页列表（含脱敏姓名/证件/手机、`stage`、同住人数、家庭在租摘要） | — |
| `POST /api/v1/projects/:projectId/tenants` | `tenant:write` + 项目范围 + `Idempotency-Key >= 16` | 承租人信息 + 紧急联系人 + `maritalStatus` + `materials[{ materialType, fileId, sealVerified? }]` + `cohabitants[]`（可空） | `201`: 新建租客脱敏详情（`stage: 'PENDING_INITIAL'`、`version: 0`） | `tenant:register` |
| `GET /api/v1/tenants/:tenantId` | `tenant:read` + 反查 `projectId` 校验 | 无 | `200`: `TenantDetailResponse`（见 §6.2） | — |
| `PATCH /api/v1/tenants/:tenantId` | `tenant:write` + 反查 `projectId` + `Idempotency-Key >= 16` + 锁与 CAS | `PENDING_INITIAL` 下可改资料/材料清单 + `expectedVersion`（掩码拦截 + 全量重跑材料与四条件校验） | `200`: 更新后 `TenantDetailResponse` 与最新 `version` | `tenant:update` |
| `POST /api/v1/tenants/:tenantId/cohabitants` | `tenant:write` + 反查 `projectId` + `Idempotency-Key >= 16` + 锁与 CAS | `{ name, idCard, phone, relation, expectedTenantVersion }` | `201`: 新增 `CohabitantResponse` 与最新 `tenantVersion` | `cohabitant:add` |
| `DELETE /api/v1/tenants/:tenantId/cohabitants/:cohabitantId` | `tenant:write` + 反查 `projectId` + 强校验 `cohabitant.tenantId === tenantId` + `Idempotency-Key >= 16` + 锁与 CAS | Query/Body 携带 `expectedTenantVersion`（授权项目内归属不匹配返 `404 NOT_FOUND`，防误删同项目他人同住人） | `200`: `{ removed: true, cohabitantId, tenantVersion }`（同步释放证件号占位） | `cohabitant:remove` |
| `POST /api/v1/tenants/:tenantId/reviews/initial` | `tenant:initial_review` + 反查 `projectId` + `Idempotency-Key >= 16` + 锁与 CAS | `{ conclusion: 'PASS' \| 'REJECT', opinion?: string, expectedVersion: number }` | `200`: `{ tenantId, stage, reviewRecord, version }` | `tenant:initial_review` |
| `POST /api/v1/tenants/:tenantId/reviews/final` | `tenant:final_review` + 反查 `projectId` + `Idempotency-Key >= 16` + 锁与 CAS | `{ conclusion: 'PASS' \| 'REJECT', opinion?: string, externalRefNo?: string, expectedVersion: number }` | `200`: `{ tenantId, stage, reviewRecord, version }` | `tenant:final_review` |

### 6.2 跨模块接口与 TypeScript 契约（`P-02` / `P-03` / `@sgx/domain-rules`）
```ts
export type MaritalStatus = 'MARRIED' | 'DIVORCED' | 'UNMARRIED';
export type TenantQualificationStage = 'PENDING_INITIAL' | 'PENDING_FINAL' | 'APPROVED' | 'REJECTED';
export type EligibilityViolationCode =
  | 'BIRTH_DATE_REQUIRED' | 'BIRTH_DATE_INVALID' | 'TENANT_AGE_EXCEEDED'
  | 'PROPERTY_OWNED' | 'WORK_CITY_INVALID' | 'HOUSEHOLD_ALREADY_HAS_ROOM';

export interface TenantEligibilityInput {
  birthDate: string | null;            // Asia/Shanghai YYYY-MM-DD，必 <= referenceDate
  referenceDate: string;               // 预计入住日或 ClockPort.todayIso()
  ownsHighTechZoneProperty: boolean;
  workCity: string;                    // 申报工作地，非组织/范围维度
  householdHasActiveOccupancy: boolean;
}
export interface TenantEligibilityResult {
  eligible: boolean;
  computedAge: number | null;
  violations: EligibilityViolationCode[];
}
export interface PiiCryptoPort {
  encrypt(plaintext: string): string;
  decrypt(ciphertext: string): string;
  hmacBlindIndex(scope: 'id_card' | 'phone' | 'name' | 'household', normalized: string): string;
}
export interface HouseholdKeyResolver {
  normalizeHouseholdKey(rawHouseholdCoverId: string): string;
}
export interface TenantDetailResponse {
  id: string; projectId: string; archiveLabel: string; stage: TenantQualificationStage;
  masked: { name: string; idCard: string; phone: string }; // 统一经 @sgx/domain-rules/masking 生成
  emergencyContactMasked: { name: string; phone: string; relation: string };
  birthDate: string; maritalStatus: MaritalStatus; workCity: string; ownsHighTechZoneProperty: boolean;
  materials: Array<{ materialType: string; fileId: string; fileBizType: string; sealVerified: boolean }>;
  householdOccupancy: { hasActiveLease: boolean; activeContractIds: string[] };
  cohabitants: Array<{ id: string; masked: { name: string; idCard: string; phone: string }; relation: string }>;
  reviews: Array<{ reviewStage: 'INITIAL' | 'FINAL'; conclusion: 'PASS' | 'REJECT'; opinion: string; reviewerRole: string; reviewerNameMasked: string; reviewedAt: string }>;
  version: number; createdAt: string;
}
```
- **文件底座对接（`P-02` §6.4）**：前端先调 `P-02` 上传获取 `fileId`；本模块在业务写事务内调用 `FileAssetBindingService.assertAndBindFile(tx, { fileId, projectId, expectedBizType, bizRefId: tenantId })`，原子校验归属一致、`bizType` 匹配、`lifecycleStatus === 'ACTIVE'`、`scanStatus === 'CLEAN'` 且 **`FileAsset.bizRefId === null || FileAsset.bizRefId === tenantId`**（已被其他租客/单据绑定则抛 `409 CONFLICT`），并结合 `TenantMaterial.fileId` `UNIQUE` 约束防止跨槽位与跨租客复用；查看证件原件统一走 `P-02` 原件访问接口（权限 `document:view_original` + 委托方开关与逐次授权 + §3.3 审计规则）。
- **审计底座对接（`P-03` §6.1 / §6.2）**：全部 6 个写接口均标注 `@RequireAudit(actionCode)` 并登记至 `REQUIRED_AUDITED_ACTIONS`；同事务调用 `AuditLogWriter.record(tx, { actor, actionCode, resourceType: 'TENANT' | 'COHABITANT', resourceId, projectId, beforeSnapshot, afterSnapshot, money: null, requestId, idempotencyKey, outcome: 'SUCCESS' })`，快照仅传经 `@sgx/domain-rules/masking` 脱敏后的摘要（不含明文 PII 或 `*Cipher`/`*BlindIndex`），不传时间戳（由 `P-03` 内部 `ClockPort` 生成）。

### 6.3 业务错误码清单

| HTTP 状态码 | `error.code` | 触发场景 |
|---|---|---|
| `400` | `MATERIAL_INCOMPLETE` | 必传材料（身份证正反面/户口本两页/在职证明鲜章/婚姻分支）缺失；`details` 列出缺失项 |
| `400` | `FILE_REQUIRED` / `FILE_TYPE_NOT_ALLOWED` | 材料未传有效 `fileId` 或 `FileAsset.bizType` 与材料类别不匹配（复用 `P-02`） |
| `400` | `BIRTH_DATE_REQUIRED` / `BIRTH_DATE_INVALID` | 出生日期为空（`REQUIRED`）；非合法 `YYYY-MM-DD` 自然日或未来日期 `birthDate > referenceDate`（`INVALID`） |
| `400` | `MASKED_VALUE_WRITE_FORBIDDEN` | 写入姓名/手机号/证件号命中 `masked-placeholder.ts` 脱敏占位或非法不可见字符 |
| `400` | `IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_TOO_SHORT` | 写接口缺失 `Idempotency-Key` 或长度 `< 16` 字符（复用 `P-01`） |
| `401` | `AUTH_UNAUTHORIZED` / `AUTH_TOKEN_EXPIRED` / `AUTH_SESSION_REVOKED` | 未登录、失效令牌，或 `EXTERNAL_SUBJECT` 令牌误入内部 `InternalAuthGuard` 路由（复用 `P-01`） |
| `403` | `AUTH_FORBIDDEN` | 内部角色越权、跨项目探测（`EXISTING`/`MISSING` 同构，禁返 `404`）、`#22` 外部/共享路由下 `CLIENT_READONLY` 写操作或 `TENANT` 跨租客读取（复用 `P-01`） |
| `403` | `FILE_SCAN_PENDING` / `FILE_INFECTED_QUARANTINED` | 绑定的 `fileId` 尚未通过病毒扫描或已隔离（复用 `P-02`） |
| `404` | `NOT_FOUND` | 仅限已通过项目范围校验的授权项目内目标租客不存在，或删除同住人时 `cohabitant.tenantId !== tenantId` |
| `409` | `TENANT_ID_DUPLICATED` / `COHABITANT_ID_DUPLICATED` | 承租人或同住人证件号盲索引全库冲突（含与承租人本人/他人/其他同住人重复；跨项目不泄露对端详情） |
| `409` | `HOUSEHOLD_ALREADY_HAS_ROOM` | 同一家庭名下已有有效申请或在租合同，登记、`PATCH` 或终审通过被拦截 |
| `409` | `REVIEW_ORDER_INVALID` | 跳过初审直接终审、重复执行当前阶段、非 `PENDING_INITIAL` 改核心资料或对终态再次审核 |
| `409` | `CONFLICT` | `expectedVersion` CAS 并发冲突、同幂等键不同载荷、或 `fileId` 跨槽位复用 / 已被其他租客绑定 |
| `422` | `TENANT_AGE_EXCEEDED` / `PROPERTY_OWNED` / `WORK_CITY_INVALID` | 不满足年龄 ≤ 50、高新区无房、贵阳工作任一申请条件 |

## 7. 验收标准

以下条款逐条对应 `#12`、`#26`、`#28` 及红线要求，在固定业务时钟 `2026-12-08`（`Asia/Shanghai`）与真实 PostgreSQL 测试库下验证，全程使用「测试-勿用」前缀假数据：

- [ ] **AC-1 材料清单与 `P-02` 独占绑定（`#12` AC-1）**：`测试-勿用·租客乙` 缺「未婚承诺书」提交返回 `400 MATERIAL_INCOMPLETE`；身份证正反面 2 份不同 `fileId`、户口本户主页+本人页、在职证明鲜章及已婚/离异/未婚分支齐全且均为 `CLEAN` 后提交成功；同 `fileId` 重复绑正反面或跨租客盗绑返回 `409 CONFLICT`；空文件返回 `400 FILE_REQUIRED`；未扫描/隔离文件返回 `403`；财务与委托方调用返回 `403 AUTH_FORBIDDEN`（外部令牌误入内部路由返回 `401 AUTH_UNAUTHORIZED`）。
- [ ] **AC-2 申请条件、年龄边界与 `PATCH` 复核（`#12` AC-2）**：`测试-勿用·租客甲`（35 岁）通过；`测试-勿用·租客丁`（52 岁）返回 `TENANT_AGE_EXCEEDED`；入住日 `2026-12-08` 时生日 `1976-12-08`（满 50 岁）与 `1975-12-09` 通过、生日 `1975-12-08`（满 51 岁）拒绝；空生日返回 `BIRTH_DATE_REQUIRED`，未来生日（如 `2026-12-09`）返回 `BIRTH_DATE_INVALID`；高新区有房返回 `PROPERTY_OWNED`；非贵阳工作返回 `WORK_CITY_INVALID`；`PENDING_INITIAL` 下 `PATCH` 改为超龄/有房/缺材料整事务回滚；`TZ=UTC` 与 `TZ=Asia/Shanghai` 下一致；`2/29` 非闰年归属未拍板前不写硬断言。
- [ ] **AC-3 同住人独立表、归属校验与全库证件号去重（`#12` AC-3、`#28`）**：承租人 + 同住人任一组合证件号重复均拦截（`TENANT_ID_DUPLICATED` / `COHABITANT_ID_DUPLICATED`）且零落库；并发双请求同证件号由事务锁 + `identity_card_registries` 唯一索引保证至多一条成功；允许空同住人列表；同住人不进入审核流；移除同住人校验 `cohabitant.tenantId === tenantId`（不匹配返 `404` 不误删他人记录），合法移除同事务释放占位并写审计。
- [ ] **AC-4 两级审核、一家庭一间与同事务留痕（`#12` AC-3、`#28`、`P-03`）**：`PENDING_INITIAL -> PENDING_FINAL -> APPROVED / REJECTED` 严格按序流转，跳过初审直调终审返回 `409 REVIEW_ORDER_INVALID`；初审仅 `LEASING` 可执行，终审走 `#51` 矩阵校验（越权返 `403 AUTH_FORBIDDEN`）；同一家庭已有在租合同时终审「通过」返 `409 HOUSEHOLD_ALREADY_HAS_ROOM`（并发终审双请求至多一条成功），终审「不通过」正常驳回；每次写操作同事务写 `TenantReviewRecord` 与 `P-03` 审计日志，审计失败整事务回滚。
- [ ] **AC-5 脱敏、跨项目隔离、幂等与变异门槛（`#26`/`#82`/`#84`）**：列表/详情/日志中姓名、手机号、证件号仅经 `@sgx/domain-rules/masking` 脱敏，写回掩码占位返 `400 MASKED_VALUE_WRITE_FORBIDDEN`；跨项目读写与探测不存在 ID 统一返 `403 AUTH_FORBIDDEN`（禁返 `404`）且跨项目证件号冲突不泄露对端详情；`entrustCanViewOriginalDocs` 默认 `false`；全部写接口缺幂等键或 `< 16` 字符返 `400`，同键重放幂等；权限守卫模块变异分数 ≥ 80%。

| 测试层级 | 建议路径 | 核心覆盖点 |
|---|---|---|
| 单元测试 | `packages/domain-rules/test/tenant-eligibility.spec.ts` | `it('入住日满 50 岁通过、51 岁拒绝')`、`it('生日当天边界')`、未来出生日期拒绝、四条条件逐分支与跨时区一致性 |
| 契约测试 | `apps/api/test/tenant/tenant-contract.spec.ts` | Zod 入参/出参、统一信封、错误码与脱敏字段形状 |
| 真 PG 集成测试 | `apps/api/test/tenant/materials.spec.ts`、`apps/api/test/tenant/review.spec.ts` | `it('材料清单分支齐全')`、`it('两级顺序与留痕')`、`it('同住人唯一索引')`、`fileId` 独占防盗绑、`PATCH` 全量复核、同住人删除归属校验、并发锁/CAS/幂等/同事务审计回滚 |
| 权限矩阵与隔离 | 接入 `apps/api/test/auth/permission-matrix.spec.ts` | `tenant:read/write/initial_review/final_review` 参数化越权、外部令牌内部路由 `401` 与双项目 `403` 防泄露 |

## 8. 待确认项

以下未拍板口径在负责人确认前严格保持「待确认」，禁止写成业务硬断言或静默猜值：

| 编号 | 待确认项 | 关联 Issue | 确认前兜底约束 |
|---|---|---|---|
| `TBD-RQ005-01` | 住建终审对接方式（纯线下录结论 vs 住建局外部平台接口）及系统中登记终审结论的角色归属（原型暂用 `BUSINESS_MANAGER`） | `#12`/`#51` | 系统按人工录入结论建接口并预留 `externalRefNo?`；权限矩阵 `tenant:final_review` 维持 `PENDING`，严禁在代码写死角色 |
| `TBD-RQ005-02` | 「家庭」界定口径（户口本户主页 / 户号 / 户籍地址 / 签约人+配偶+子女）、家庭标识生成规则及多项目场景「一家庭一间」是否跨项目生效 | `#12`/`#28` | 按 `#28` 默认以「同一户口本户主页」盲索引在**同项目内**占位并加项目级锁，抽象 `HouseholdKeyResolver` 可替换接口 |
| `TBD-RQ005-03` | `2/29` 出生者在非闰年的生日归属；年龄锚点日（入住日 vs 申请日 vs 终审日）；承租人最低年龄下限（如 18 岁）；高新区无房与贵阳在职核验方式及特批豁免条款 | `#12` | 年龄计算按 `Asia/Shanghai` 逐日比较且拒绝 `birthDate > referenceDate`，可配置 `leapFeb29Policy` 暂不写死 `2/29` 断言 |
| `TBD-RQ005-04` | 驳回（`REJECTED`）后的重提路径（原档案补正重提 vs 新建档案重登）、重提次数上限、冷却期及证件号占位释放时机 | `#12` | 确认前 `REJECTED` 保持终态只读，不写死重提次数 |
| `TBD-RQ005-05` | 证件与申请材料必传项细分（已婚/离异附页、在职证明替代材料、同住人是否必传身份证原件）、同住人人数上限、草稿暂存补传 | `#12` | 先按 §4.3 基础分支实现，材料清单规则通过配置表驱动 |
| `TBD-RQ005-06` | 多项目场景下证件号唯一性作用域（当前默认全库唯一 vs 仅同项目唯一）及是否需要历史数据迁移导入 | `#12`/`#28` | 默认按更严格的全库唯一落地且跨项目冲突不泄露对端详情；新建库默认不迁移历史数据，需导入另立迁移 Issue |
| `TBD-RQ005-07` | 内部 4 角色查看证件原件（`document:view_original`）授权范围、委托方开关 `entrustCanViewOriginalDocs` 逐次授权审批人与时效、`fieldMaskingConfig` 三态改造 | `#19`/`#26`/`#50`/`#51` | 开关默认 `false`，委托方仅见脱敏信息；原件查看全走 `P-02`/`P-03` |
| `TBD-RQ005-08` | PII 加密列（AES-256-GCM）与盲索引（HMAC-SHA256）密钥管理方案（KMS vs 信封加密）及密钥轮换机制 | `#82`/`#51` | 抽象 `PiiCryptoPort`，与 `P-01` `TBD-AUTH-10` 统一收口 |

## 9. 影响面与回滚方案

### 9.1 影响面
- **上游依赖**：依赖 `P-01`（内部认证、RBAC 与项目范围 Guard）、`P-02`（`FileAssetBindingService` 与原件访问）、`P-03`（`AuditLogWriter` 同事务审计）、`X-3-6`（`ClockPort` 与真 PG 测试基建）及 `#82`（`PiiCryptoPort`）。
- **下游消费方**：`#13`/`#67`（合同签约仅选 `APPROVED` 且家庭无在租合同租客）、`#64`（续租免重审）、`#19`（委托方只读租客资格名单与原件开关）、`#21`/`#22`（租客手机端绑定 `Tenant` 主数据）。
- **前端切换（`apps/web`）**：当 `NEXT_PUBLIC_PROTOTYPE_MODE=false` 时，`/tenants`、`/tenants/new`、`/tenants/[tenantId]`、`/tenants/[tenantId]/cohabitants` 切换调用 §6.1 真实 API；原型阶段已有单测（`apps/web/test/prototype-tenants.spec.ts`）保持只增不减。

### 9.2 单 PR 拆分与回滚方案
严格遵守「一个 PR 只做一件事、有效改动 ≤ 400 行、权限/并发/迁移不混提」原则，按可独立回滚粒度拆分（其中含真 PostgreSQL 16 集成测试的 PR-4 与 PR-5 **显式依赖 `X-3-6` §9.1 经负责人审批的 CI PostgreSQL 16 测试环境前置 PR** 及 `P-01`/`P-02`/`P-03` 底座先行合入）：
1. **PR-1（纯文档）**：本 Spec `docs/specs/RQ-005-tenant-qualification.md`，零代码影响，`git revert` 即可回滚。
2. **PR-2（领域纯函数）**：`packages/domain-rules/src/tenant-eligibility.ts` 与 `tenant-eligibility.spec.ts`（无库纯单测，覆盖年龄 50/51、未来出生日期与四条申请条件）。
3. **PR-3（独立数据迁移）**：新增 §5.1 的 6 张增量 Prisma 表与盲索引/`fileId` 唯一约束（不改存量表，回滚代码后保留空表无副作用，清理走独立迁移 PR）。
4. **PR-4（租客登记、材料独占绑定与同住人去重 API + 真 PG 集成测试）**：承租人/同住人 CRUD、`PATCH` 全量复核、材料 `fileId` 独占校验、`identity_card_registries` 并发锁去重与脱敏写回拦截（前置依赖 `X-3-6` CI PG 16 PR）。
5. **PR-5（两级审核、一家庭一间并发锁与审计真 PG 集成测试）**：初审/终审接口、项目级 `householdBlindIndex` 事务锁、CAS 与 `P-03` 同事务审计；并接入 `#53` 权限矩阵参数化测试（前置依赖 `X-3-6` CI PG 16 PR）。
6. **PR-6（前端页面真实 API 接入）**：CloudBase 测试环境如冒烟失败，将 `NEXT_PUBLIC_PROTOTYPE_MODE` 切回 `true` 或回滚至上一云托管版本并复跑冒烟验证。
