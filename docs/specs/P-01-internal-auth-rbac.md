# P-01 内部员工认证与 RBAC 规格说明

> - 需求编号：`P-01`（前置能力：内部员工认证与 RBAC）
> - 关联 Issue：`#51`（主交付）、`#84`（X-3-4 权限与数据范围红线）、`#288`（2026-12-09 员工账号管理口径增补）
> - 协同底座：`#50`（文件存储）、`#52`（统一审计日志）、`#53`（测试基建）、`#22`（外部主体认证，独立并行）
> - 依据：`AGENTS.md`、《时光序新系统-交接文档》§4 / §8 / §10，以及既有代码契约 `apps/api/src/common/http-envelope.ts`、`apps/web/src/lib/api.ts`、`apps/web/src/lib/auth-session.ts`、`apps/web/src/components/auth-provider.tsx`、`apps/web/src/prototype/role.ts`、`packages/domain-rules/src/rule-inheritance.ts`、`packages/domain-rules/src/masked-placeholder.ts`。

## 1. 背景与目标

### 1.1 背景
M1 全部内部业务需求（`#9`–`#21`）均以「内部员工已认证且仅可执行本角色与授权项目范围内的操作」为前提。当前 M0 原型仅在前端以角色卡片和内存状态模拟身份切换（`NEXT_PUBLIC_PROTOTYPE_MODE !== 'false'`），后端 `apps/api` 尚无真实的内部员工账号、会话撤销、RBAC 权限判定与项目级数据范围隔离能力。参考仓库的 `CompanyMember` 耦合了本系统不存在的企业、门店与城市维度，不可直接复用。

### 1.2 目标
1. 建立内部员工账号模型、登录 / 刷新 / 登出与会话撤销机制，确保停用或离职后既有会话零延迟失效（`#51`）。
2. 建立与业务接口解耦的 NestJS 认证、操作权限、项目级数据范围与字段权限拦截链路，统一拒绝码与响应信封，杜绝跨项目存在性泄露（`#51`、`#84`）。
3. 固化可机读的「角色 × 操作」权限矩阵单一数据源，直接驱动 `#53` 测试基建的参数化允许 / 越权拒绝测试，实现关键操作越权验证全覆盖。
4. 补齐员工账号生命周期管理：管理员建档、员工列表与管理员重置密码，明确「仅管理员建档、忘记密码走管理员重置」口径，并交付测试环境真实账号登录（API + PostgreSQL + `测试-勿用` 种子账号 + `NEXT_PUBLIC_PROTOTYPE_MODE=false`）。

## 2. 范围与非目标

### 2.1 范围内（做）
- 内部员工账号、角色绑定、项目级数据范围授权、会话与刷新令牌撤销持久化模型（Prisma + PostgreSQL）。
- 内部认证与账号管理契约：`POST /api/v1/auth/login`、`POST /api/v1/auth/refresh`、`POST /api/v1/auth/logout`、`GET /api/v1/auth/me`、`PATCH /api/v1/staff/:staffId/status`（停用/离职即时失效）及员工建档 / 角色与项目范围配置接口。
- 员工账号管理契约：`POST /api/v1/staff`（管理员建档，姓名/手机号密文入盲索引，一次性配置角色与项目范围）、`GET /api/v1/staff`（脱敏员工列表）、`POST /api/v1/staff/:staffId/reset-password`（管理员重置密码，同事务递增 `tokenVersion` 并撤销全部 `ACTIVE` 会话）与 `staff:manage` 权限固化（`#288`）。
- 测试环境真实登录交付：`apps/api` 镜像与 CI 部署、PostgreSQL 连接、`测试-勿用` 种子账号、`NEXT_PUBLIC_PROTOTYPE_MODE=false` 切换与冒烟（`#288`）。
- 全局 Fail-Closed 认证 Guard、RBAC 操作权限 Guard、项目级数据范围 Guard、字段权限元数据装饰器。
- 单一数据源权限矩阵契约（`ALLOW` / `DENY` / `PENDING` 三态）与 `#53` 参数化 runner 对接规范。

### 2.2 范围外（不做）
- **不做自助注册与自助找回密码**：员工账号仅管理员建档（2026-12-09 拍板）；短信/邮件找回密码依赖未接入的通知通道（`TBD-NOTIFY`），本轮不做；租客/委托方自助注册归 RQ-014。
- **不新增 `ADMIN` / `PROPERTY` 角色**：员工账号管理职责由 `REGIONAL_MANAGER` 承担（2026-12-09 拍板），新增角色仍走独立 Spec 变更 PR。
- **不做员工管理之外的设置类页面**：`/settings/staff` 为最小员工与权限页；规则设置等仍保持「本轮不做」。
- **外部主体认证**：租客（RQ-014 `#21`）与委托方只读账号（RQ-012 `#19`）由 `#22` 独立外部主体表与外部认证 Guard 承载，严禁写入内部员工表；本模块仅通过 `ActorType` 与独立 JWT `aud` / 校验边界防止外部令牌混入内部受保护接口。
- **严禁引入不存在的组织维度**：本系统唯一数据范围层级为「项目—楼栋—房间」（`PROJECT > BUILDING > ROOM`），严禁引入门店（`storeId`）、城市（`cityId`）、多租户或公司（`tenantId` / `companyId`）字段及隔离逻辑。
- 不实现 `#9`–`#21` 任何业务状态机与业务页面，不重复建设 `#50` 文件底座、`#52` 审计日志底座、`#53` 测试基建。
- 不修改冻结路径文件（`apps/api/src/common/http-envelope.ts`、`apps/api/src/common/prisma.service.ts`、`apps/web/src/lib/auth-session.ts`、`packages/domain-rules/src/masked-placeholder.ts`、`scripts/ci/**`、`.github/**` 等）。

## 3. 角色与权限矩阵

### 3.1 主体类型与内部角色枚举
- **主体类型**（与 `#52` 统一审计最小字段对齐）：
  - `ActorType = 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT' | 'SYSTEM'`
  - 内部认证 Guard 仅签发并放行 `INTERNAL_STAFF`；外部主体 `CLIENT_READONLY`（委托方只读）与 `TENANT`（租客）归 `#22`，仅在 `#84` / `#53` 跨主体只读与越权隔离测试中对照引用。
- **4 类内部员工角色代码**（`InternalRoleCode`，与 `apps/web/src/prototype/role.ts` 严格一致）：
  - `LEASING`：租赁负责人
  - `FINANCE`：财务
  - `BUSINESS_MANAGER`：业务经理
  - `REGIONAL_MANAGER`：分管 / 区域经理
- 是否新增 `ADMIN`（系统管理员，见 `#23` / `#56` 提及）或 `PROPERTY`（物业负责人，见 `#17` / `#33` / `#57` / `#58` 提及）角色尚未拍板，列入 §8「待确认」。

### 3.2 项目级数据范围结构（`ProjectDataScope`）
- 严格基于「项目—楼栋—房间」三级档案（对齐 `packages/domain-rules/src/rule-inheritance.ts` 的 `ScopeTier = 'PROJECT' | 'BUILDING' | 'ROOM'`）：
  ```ts
  export type DataScopeMode = 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS';
  export interface ProjectDataScope {
    mode: DataScopeMode;
    /** mode === 'ASSIGNED_PROJECTS' 时生效；空数组表示零项目访问权 */
    projectIds: string[];
  }
  ```
- **最小权限原则**：新建内部员工默认 `mode = 'ASSIGNED_PROJECTS'` 且 `projectIds = []`，显式授予 `projectId` 后方可读写该项目及其下属楼栋与房间。
- **服务端归属反查**：对任何携带 `buildingId`、`roomId` 或下游业务单据 ID（合同 / 账单 / 退租单 / 文件）的请求，服务端必须沿 `ROOM -> BUILDING -> PROJECT` 关系链从数据库反查真实 `projectId` 再比对 `ProjectDataScope`，禁止轻信客户端传入的冗余 `projectId`；若显式传入的 `projectId` 与子资源归属不一致，一律拒绝。
- **防存在性泄露铁律（`#84`）**：跨项目读写（含探测未授权项目内不存在的资源 ID）统一返回 `403 AUTH_FORBIDDEN`，不得返回 `404`，不返回任何目标字段，不产生写入或副作用。

### 3.3 角色 × 核心操作权限矩阵（单一数据源）
- 单元格取值严格限定为 **`允许` / `拒绝` / `待确认`**（对应代码枚举 `MatrixDecision = 'ALLOW' | 'DENY' | 'PENDING'`），不得留空。
- 标「允许 / 拒绝」项均来源于需求基线与对应 M1 子 Issue（见「来源依据与越权要点」列），最终须经负责人签字固化；标「待确认」项在拍板前不得写成业务硬断言，且禁止以 `skip` / `todo` 形式进入测试。

| 操作域（`#51`） | 操作码（`operationCode`） | `LEASING` 租赁负责人 | `FINANCE` 财务 | `BUSINESS_MANAGER` 业务经理 | `REGIONAL_MANAGER` 分管/区域经理 | 来源依据与越权要点 |
|---|---|---|---|---|---|---|
| 房源与房态（`#9`/`#11`） | `room:read` | 允许 | 允许 | 待确认 | 待确认 | `#59`/`#60`/`#61`；跨项目 `403` |
| 房源与房态（`#9`/`#11`） | `room:write` | 允许 | 拒绝 | 待确认 | 待确认 | `#56`/`#57`/`#61`–`#66`；财务写 `403` |
| 租金与计价参数（`#10`） | `pricing:write` | 待确认 | 待确认 | 待确认 | 待确认 | `#10`/`#51` 未拍板 |
| 租客与资格审核（`#12`） | `tenant:write` | 允许 | 拒绝 | 待确认 | 待确认 | `#12` 登记与同住人维护 |
| 租客与资格审核（`#12`） | `tenant:initial_review` | 允许 | 拒绝 | 拒绝 | 拒绝 | `#12` 现场初审仅租赁负责人 |
| 租客与资格审核（`#12`） | `tenant:final_review` | 待确认 | 待确认 | 待确认 | 待确认 | `#12` 明确待确认（原型暂用业务经理） |
| 合同与备案（`#13`） | `contract:write` | 允许 | 拒绝 | 待确认 | 待确认 | `#67`–`#70` 签约/备案/变更 |
| 纸质件领用（`#14`） | `paper_contract:manage` | 待确认 | 待确认 | 待确认 | 待确认 | `#14`/`#51` 未拍板 |
| 账单与收款（`#15`） | `billing:generate` | 允许 | 拒绝 | 待确认 | 待确认 | `#71` 出账（财务只读） |
| 账单与收款（`#15`） | `billing:collect` | 拒绝 | 允许 | 待确认 | 待确认 | `#72`/`#74`–`#76` 财务允许、租赁拒绝，其余待确认 |
| 账单与减免（`#15`） | `billing:waive` | 待确认 | 待确认 | 拒绝 | 拒绝 | `#73` 明确待确认（交接文档 vs 原型冲突） |
| 退租验房（`#18`） | `checkout:inspect` | 允许 | 拒绝 | 拒绝 | 拒绝 | `#77` 验房仅租赁负责人 |
| 退租审批链（`#18`） | `checkout:approve:node1` | 允许 | 拒绝 | 拒绝 | 拒绝 | `#79` 节点 1（租赁负责人） |
| 退租审批链（`#18`） | `checkout:approve:node2` | 拒绝 | 拒绝 | 允许 | 拒绝 | `#79` 节点 2（业务经理） |
| 退租审批链（`#18`） | `checkout:approve:node3` | 拒绝 | 拒绝 | 拒绝 | 允许 | `#79` 节点 3（分管/区域经理） |
| 退租审批链（`#18`） | `checkout:approve:node4` | 拒绝 | 允许 | 拒绝 | 拒绝 | `#79` 节点 4（财务核对退款） |
| 退租退款与转用（`#18`） | `checkout:refund` | 拒绝 | 允许 | 拒绝 | 拒绝 | `#80` 退款执行与换房转用仅财务 |
| 报修处理（`#17`） | `repair:handle` | 允许 | 拒绝 | 待确认 | 待确认 | `#17` 处理；责任判定涉及物业（`#33` 待确认） |
| 业绩核算（`#20`） | `performance:manage` | 拒绝 | 允许 | 拒绝 | 允许 | `#20`（M2）财务/区域经理生成，租赁仅只读本人 |
| 委托方报表导出（`#19`） | `entrust:report_export` | 待确认 | 待确认 | 待确认 | 待确认 | `#19`/`#51` 内部代导权限未拍板 |
| 证件原件查看（`#19`/`#50`） | `document:view_original` | 待确认 | 待确认 | 待确认 | 待确认 | 独立权限且每次查看必写 `#52` 审计 |
| 内部员工与角色（`#51`） | `staff:manage` | 拒绝 | 拒绝 | 拒绝 | 允许 | `#51`/`#288`；2026-12-09 拍板：员工账号仅管理员建档、忘记密码走管理员重置，管理员由 `REGIONAL_MANAGER` 承担，不新增 `ADMIN` |

> 员工账号管理（`staff:manage`）说明：仅 `REGIONAL_MANAGER` 允许；员工建档、重置密码与启停用为全局账号管理动作，不挂项目数据范围（`ProjectScopeGuard` 不参与），但响应中的员工姓名/手机号仍按字段权限脱敏；租客/委托方等外部主体账号管理归 `#22` `external_subject:manage`，严禁混用。

> 跨主体约束（`#84` / `#22`）：委托方只读 `CLIENT_READONLY` 在共享读接口仅限 `VIEW` 组，对上述全部写操作码统一 `拒绝`（`403 AUTH_FORBIDDEN`）；证件原件查看另受开关 `entrustCanViewOriginalDocs`（默认 `false`）拦截。

### 3.4 权限矩阵代码契约与越权拒绝测试要点
- **单一数据源契约**（供 `#53` 参数化 runner 消费，与 `docs/specs/X-3-6-test-infrastructure.md` §6.4 严格一致）：
  ```ts
  export type InternalRoleCode = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER';
  export type ExternalSubjectRoleCode = 'CLIENT_READONLY' | 'TENANT';
  export type MatrixRoleCode = InternalRoleCode | 'CLIENT_READONLY';
  export type MatrixDecision = 'ALLOW' | 'DENY' | 'PENDING';
  export interface PermissionMatrixEntry<R extends MatrixRoleCode = InternalRoleCode> {
    operationCode: string;
    domainIssue: string;
    decisions: Record<R, MatrixDecision>;
    requiresProjectScope: boolean;
  }
  ```
- **敏感操作 6 类越权拒绝测试要点**：
  1. **认证失效**：缺 Token、伪造签名、过期 Access Token、已登出或停用/离职旧 Token → `401`（`AUTH_UNAUTHORIZED` / `AUTH_TOKEN_EXPIRED` / `AUTH_SESSION_REVOKED`），无数据返回、零写入。
  2. **角色越权**：矩阵任一 `DENY` 组合调用接口 → `403 AUTH_FORBIDDEN`（审批链非当前节点在 `#79` 细化为 `403 APPROVAL_NOT_CURRENT_NODE`），无数据返回、零写入。
  3. **跨项目越权**：授权项目 A 的员工读写项目 B 的楼栋/房间/单据，或探测不存在的跨项目 ID → 统一 `403 AUTH_FORBIDDEN`，严禁返回 `404` 泄露存在性，零写入。
  4. **字段权限越权**：姓名、手机号、证件号默认经 `packages/domain-rules/src/masking.ts` 脱敏返回，写入经 `masked-placeholder.ts` 拒绝掩码占位；禁止通过查询参数扩展或 DTO 透传绕过字段权限，禁止从脱敏文本反推原文。
  5. **跨主体隔离**：`EXTERNAL_SUBJECT` 令牌访问内部接口 → `401 AUTH_UNAUTHORIZED`；`CLIENT_READONLY` 调用任一写接口 → `403 AUTH_FORBIDDEN`。
  6. **幂等守卫**：管理写接口缺失 `Idempotency-Key` 或长度 `< 16` 字符 → `400 IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_TOO_SHORT`，零写入。

## 4. 业务规则（金额、账期、时区、舍入、边界日期）

- **金额与账期适用性**：本模块不直接执行租金、押金、定金、违约金、退款或账期分摊计算，不涉及 `Decimal(14,2)` / `Decimal(14,4)` / `ROUND_HALF_UP` 算术路径；若后续退租审批链需引入金额分级阈值，归入 §8「待确认」。
- **时区与统一时钟**：
  - 服务端所有认证与会话时间戳（`issuedAt`、`expiresAt`、`revokedAt`、`disabledAt`、`resignedAt`、`lastRefreshedAt`）一律以 **UTC** 存储于 PostgreSQL `timestamptz` 列，API 输出 ISO-8601 UTC 字符串，界面展示与审计按业务时区 **`Asia/Shanghai`**（UTC+8）转换。
  - 模块内禁止直接调用 `new Date()` / `Date.now()`，统一注入 `#53` 时钟端口 `ClockPort`，保证在固定业务时钟 **`2026-12-08`**（`Asia/Shanghai`）下完全确定可复现，不受机器时区影响。
- **边界时间与即时失效规则**：
  - **令牌到期边界**：令牌有效区间为左闭右开 `[issuedAt, expiresAt)`，`clock.now() >= expiresAt` 当秒即判定过期（`401 AUTH_TOKEN_EXPIRED`）。
  - **停用与离职即时失效**：员工状态转为 `DISABLED` 或 `RESIGNED` 时，在同一数据库事务中递增 `tokenVersion` 并批量撤销该员工全部 `ACTIVE` 会话；既有 Access Token 与 Refresh Token 零宽限立即失效（`401 AUTH_SESSION_REVOKED`）。
  - **刷新令牌单次轮换与重放撤销**：每次 `POST /api/v1/auth/refresh` 校验当前 `refreshTokenHash` 有效后轮换生成新令牌并记录 `previousTokenHash`；若已轮换的旧 Refresh Token 被重放，视为令牌泄漏，立即将所属会话置为 `REVOKED`（`revokeReason = 'REFRESH_REUSE_DETECTED'`）并返回 `401 AUTH_SESSION_REVOKED`。
- **员工初始密码与重置密码策略（`STAFF_PASSWORD_POLICY`，配置化）**：长度 12–64 字符；至少包含大写字母、小写字母、数字、符号中的 3 类；不得包含用户名或姓名字面量；密码仅以 scrypt 慢哈希存储、不入日志不入审计；同一账号重置密码后旧密码立即失效。复杂度为兜底默认值，最终由 §8 `TBD-AUTH-05` 签字固化，测试断言读取配置常量而非写死字面量。
- **首次登录强制改密（`mustChangePassword`，2026-12-09 拍板）**：管理员建档与管理员重置密码后，账号置 `mustChangePassword = true`；该员工登录后仅允许 `GET /api/v1/auth/me`、`POST /api/v1/auth/logout`、`POST /api/v1/auth/change-password`，其余受保护接口一律 `403 AUTH_PASSWORD_CHANGE_REQUIRED`。自助改密须校验当前密码（错误返回 `400 AUTH_CURRENT_PASSWORD_INVALID`），新密码满足 §4 策略且不得与当前密码相同；成功后同事务清标记、`tokenVersion + 1`、撤销全部 `ACTIVE` 会话（`revokeReason = 'PASSWORD_CHANGED'`）并签发新令牌对，旧令牌零宽限失效，同时写 `auth:password_change` 审计。测试环境一次性 seed 管理员不设该标记（仅用于验收）。
- **未确认口径保护**：一人多角色权限合并（并集 vs 交集）、Token 具体有效期、密码复杂度与登录失败锁定阈值、MFA、多端并发会话上限、M1 是否强制启用 PG RLS 等均标「待确认」（见 §8），实现必须配置化预留，不得将猜测值写成硬断言。

## 5. 数据模型与状态机

### 5.1 核心数据表（Prisma + PostgreSQL）
严格遵循 `apps/api/prisma/schema.prisma` 红线：绝无门店 / 城市 / 租户列；可并发写入主表携带 `version Int @default(0)`；个人敏感字段采用「加密列 + `hmacBlindIndex` 盲索引列」存储，禁止明文落库。

| 模型 / 表名 | 核心字段与索引约束 | 用途与红线 |
|---|---|---|
| `StaffAccount` (`staff_accounts`) | `id` (UUID PK), `username` (UNIQUE), `passwordHash`, `nameCipher`, `nameBlindIndex`, `phoneCipher`, `phoneBlindIndex` (UNIQUE), `status` (`StaffAccountStatus`, 默认 `ACTIVE`), `dataScopeMode` (`DataScopeMode`, 默认 `ASSIGNED_PROJECTS`), `tokenVersion` (`Int @default(0)`), `version` (`Int @default(0)`), `mustChangePassword` (`Boolean @default(false)`, `must_change_password`), `disabledAt?`, `resignedAt?`, `createdAt`, `updatedAt` | 内部员工主表；密码存慢哈希绝不外泄；姓名/手机号加密+盲索引；假数据带「测试-勿用」前缀 |
| `StaffRoleBinding` (`staff_role_bindings`) | `id` (UUID PK), `staffId` (FK), `roleCode` (`InternalRoleCode`), `createdAt`, `createdBy`; `@@unique([staffId, roleCode])` | 员工与 4 类内部角色绑定表，结构支持未来一人多角色 |
| `StaffProjectScope` (`staff_project_scopes`) | `id` (UUID PK), `staffId` (FK), `projectId` (UUID), `createdAt`, `createdBy`; `@@unique([staffId, projectId])`, `@@index([projectId])` | 项目级数据范围授权表，唯一业务范围维度为 `projectId` |
| `StaffSession` (`staff_sessions`) | `id` (UUID PK, 即 `sessionId`), `staffId` (FK), `refreshTokenHash` (UNIQUE), `previousTokenHash?`, `status` (`StaffSessionStatus`, 默认 `ACTIVE`), `revokeReason?`, `issuedAt`, `expiresAt`, `revokedAt?`, `lastRefreshedAt?`; `@@index([staffId, status])` | 会话与刷新令牌撤销表；仅存 Refresh Token 的 SHA-256 哈希，不存明文 |

- **本轮新增列（2026-12-09 拍板）**：`staff_accounts` 新增 `must_change_password`（`Boolean @default(false)`）；不新增 `passwordUpdatedAt`（改密时间以 `updated_at` 与 `auth:password_change` 审计为准）。测试环境种子账号与建档均使用「测试-勿用」前缀。
- **并发写事务模式**：员工状态变更、角色绑定与项目范围调整均在单事务内执行 `SELECT pg_advisory_xact_lock(hashtext('staff_account'), hashtext($staffId))` → `where: { id: staffId, version: expectedVersion }` CAS 更新 →（停用/离职时同步 `tokenVersion + 1` 且撤销全部 `ACTIVE` 会话）→ 写入 `#52` 同事务审计与幂等记录。

### 5.2 状态机定义
- **员工账号状态机（`StaffAccountStatus`）**：
  - `ACTIVE` → `DISABLED`（停用）：同事务 `tokenVersion += 1`、批量撤销 `ACTIVE` 会话（`revokeReason = 'STAFF_DISABLED'`）、记录 `disabledAt` 与审计。
  - `DISABLED` → `ACTIVE`（重新启用）：恢复登录资格，历史 `REVOKED` 会话不可复用，须重新登录。
  - `ACTIVE` / `DISABLED` → `RESIGNED`（离职，**终态不可逆**）：同事务 `tokenVersion += 1`、批量撤销 `ACTIVE` 会话（`revokeReason = 'STAFF_RESIGNED'`）、记录 `resignedAt` 与审计；对已离职账号再次流转返回 `409 CONFLICT`。
- **会话状态机（`StaffSessionStatus`）**：
  - `ACTIVE` → `ACTIVE`（刷新轮换）：更新 `refreshTokenHash`、`previousTokenHash`、`lastRefreshedAt`，**保持 `sessionId` 不变**（与 `apps/web/src/lib/auth-session.ts` 的 `setStoredTokens` 语义完全对齐）。
  - `ACTIVE` → `REVOKED`（登出 / 员工停用或离职 / 旧令牌重放检测 / 强制下线；终态不可逆）。
  - `ACTIVE` → `EXPIRED`（`clock.now() >= expiresAt`；终态不可逆）。

## 6. 接口契约

### 6.1 统一响应信封与既有前端兼容
- 全部接口复用冻结文件 `apps/api/src/common/http-envelope.ts`：成功 `{ success: true, data, meta }`，失败 `{ success: false, error: { code, message, details? }, meta }`。
- **Guard 抛错硬约束**：`InternalAuthGuard`、`RbacPermissionGuard`、`ProjectScopeGuard` 拒绝请求时**必须显式抛出 `DomainHttpException(status, errorCode, message)`**，严禁在 `canActivate()` 中 `return false` 或抛出 NestJS 内置 `UnauthorizedException` / `ForbiddenException`（否则冻结过滤器 `GlobalHttpExceptionFilter` 会将其映射为泛化码 `UNAUTHORIZED` / `FORBIDDEN`，破坏 `AUTH_UNAUTHORIZED` / `AUTH_FORBIDDEN` 契约）。
- 既有前端调用兼容约束：
  - `apps/web/src/lib/api.ts` 在业务请求收到 `401` 时自动调用 `POST /api/v1/auth/refresh`（请求体 `{ refreshToken }`，不携带 `Idempotency-Key`），要求响应包含 `data.accessToken` 与 `data.refreshToken`，并在刷新返回 HTTP **`401`** 时自动清理本地会话；故刷新被拒（过期 / 撤销 / 停用离职）必须返回 HTTP `401`。
  - `apps/web/src/components/auth-provider.tsx` 调用 `GET /api/v1/auth/me` 并消费 `AuthProfile`（`memberId`、`displayName`、`projectId`、`projectName`、`permissions`），响应体须 100% 向下兼容并扩展角色与项目范围字段。
  - `apps/web/src/lib/api.ts` 在退出时设置 `clearOnRefreshRejection = false` 并保留现场直至 `/api/v1/auth/logout` 确认撤销；为避免网络重试死循环，`/api/v1/auth/logout` 须通过 `@AllowRevokedSession()` 保持天然幂等。
  - **幂等键适用边界**：`/api/v1/auth/login`（前端 `skipAuth: true`）、`/api/v1/auth/refresh`、`/api/v1/auth/logout`、`/api/v1/auth/change-password` 四个认证端点不要求 `Idempotency-Key`（与 `apps/web/src/lib/api.ts` 现有请求格式兼容）；员工状态变更、建档、重置密码、角色与项目范围等管理写接口（`/api/v1/staff/**`）一律强制校验 `Idempotency-Key >= 16` 字符；`GET /api/v1/staff` 为只读接口，不要求幂等键。

### 6.2 核心 HTTP 接口清单

| 方法与路径 | 鉴权与前置要求 | 请求体（Zod 校验） | 成功状态码与响应 `data` |
|---|---|---|---|
| `POST /api/v1/auth/login` | `@Public()`、`@HttpCode(200)` | `{ username: string, password: string }` | `200`: `{ sessionId, accessToken, refreshToken, expiresInSeconds, mustChangePassword, profile }`（`mustChangePassword = true` 时除 `me`/`logout`/`change-password` 外接口一律 403） |
| `POST /api/v1/auth/refresh` | `@Public()`、`@HttpCode(200)`（凭 Refresh Token） | `{ refreshToken: string }` | `200`: `{ accessToken, refreshToken, expiresInSeconds }` |
| `POST /api/v1/auth/logout` | `InternalAuthGuard` + `@AllowRevokedSession()` + `@HttpCode(200)` | `{ refreshToken?: string }` | `200`: `{ revoked: true, sessionId }`（对已 `REVOKED` 同 `sid` 幂等返回 `200`） |
| `GET /api/v1/auth/me` | `InternalAuthGuard` | 无 | `200`: `AuthProfilePayload`（见下） |
| `POST /api/v1/auth/change-password` | `InternalAuthGuard` + `@HttpCode(200)`（`mustChangePassword` 期间唯一放行的写接口） | `{ currentPassword: string, newPassword: string }`（新密码满足 §4 策略且不得与当前密码相同） | `200`: `{ sessionId, accessToken, refreshToken, expiresInSeconds, mustChangePassword: false, profile }`（同事务 `tokenVersion + 1`、撤销全部 `ACTIVE` 会话 `revokeReason = 'PASSWORD_CHANGED'`、写 `auth:password_change` 审计） |
| `PATCH /api/v1/staff/:staffId/status` | `InternalAuthGuard` + `staff:manage` + `Idempotency-Key >= 16` + 锁与 CAS | `{ status: 'ACTIVE' \| 'DISABLED' \| 'RESIGNED', reason: string, expectedVersion: number }` | `200`: `{ staffId, status, revokedSessionCount, version }` |
| `POST /api/v1/staff` | `InternalAuthGuard` + `staff:manage` + `Idempotency-Key >= 16` + advisory lock 与唯一约束兜底 | `{ username, name, phone, initialPassword, roleCodes: InternalRoleCode[], dataScopeMode?: 'ALL_PROJECTS' \| 'ASSIGNED_PROJECTS', projectIds?: string[] }` | `201`: `{ staffId, username, displayName, phone, accountStatus: 'ACTIVE', roles, projectScope, version: 0 }`（姓名/手机号脱敏） |
| `GET /api/v1/staff` | `InternalAuthGuard` + `staff:manage` | query `{ page?, pageSize?, status? }`（`page >= 1`、`pageSize 1..100`，默认 20） | `200`: `{ items: StaffSummary[], total, page, pageSize }`（按 `createdAt` 倒序；姓名/手机号脱敏；绝不返回 `passwordHash`/密文/盲索引） |
| `POST /api/v1/staff/:staffId/reset-password` | `InternalAuthGuard` + `staff:manage` + `Idempotency-Key >= 16` + 锁与 CAS | `{ newPassword: string, expectedVersion: number }` | `200`: `{ staffId, version, revokedSessionCount }`（同事务 `tokenVersion + 1`、撤销全部 `ACTIVE` 会话 `revokeReason = 'PASSWORD_RESET'`、写 P-03 审计 `staff:password_reset`） |
| `PUT /api/v1/staff/:staffId/roles` / `PUT /api/v1/staff/:staffId/project-scopes` | `InternalAuthGuard` + `staff:manage` + `Idempotency-Key >= 16` + 锁与 CAS | `{ roleCodes: InternalRoleCode[], expectedVersion }` / `{ mode, projectIds, expectedVersion }` | `200`: 更新后员工脱敏摘要与最新 `version` |

- `POST /api/v1/staff` 请求体校验细则：`username` 3–32 位、小写字母开头、仅含小写字母/数字/下划线且全局唯一；`name` 2–20 字符；`phone` 11 位手机号且盲索引唯一；`initialPassword` 满足 §4 密码策略；`roleCodes` 至少 1 个且去重；`dataScopeMode = 'ALL_PROJECTS'` 时 `projectIds` 必须为空。重复 `username` / `phone` 返回 `409 CONFLICT`；`RESIGNED` 账号不允许重置密码，返回 `409 CONFLICT`；员工不存在返回 `404 NOT_FOUND`。

```ts
export interface AuthProfilePayload {
  memberId: string;           // StaffAccount.id，兼容 AuthProfile
  sessionId: string;          // StaffSession.id，对齐 auth-session.ts
  displayName: string;        // 经 @sgx/domain-rules/masking 脱敏输出
  accountStatus: 'ACTIVE';
  roles: InternalRoleCode[];
  projectId: string | null;   // 默认生效项目 ID（无授权项目时为 null）
  projectName: string | null;
  projectScope: ProjectDataScope;
  permissions: string[];      // 仅含已固化为 ALLOW 的操作码集合
  mustChangePassword: boolean;// 管理员建档/管理员重置后为 true，登录后必须先完成自助改密
}
```

### 6.3 认证与权限统一错误码

| HTTP 状态码 | `error.code` | 触发场景 | 安全与客户端约定 |
|---|---|---|---|
| `401` | `AUTH_UNAUTHORIZED` | 缺失 Bearer Token、格式/签名非法、外部主体令牌误入内部接口 | 不泄露内部原因，引导重新登录 |
| `401` | `AUTH_TOKEN_EXPIRED` | Access Token 或 Refresh Token 达到 `now >= expiresAt` | 业务接口触发前端自动刷新；刷新接口返回 `401` 清会话 |
| `401` | `AUTH_SESSION_REVOKED` | 既有 Access/Refresh Token 在已登出、旧 Refresh Token 重放撤销、或员工停用/离职后继续访问受保护接口或调用 `/refresh` | 触发 `api.ts` 自动清会话，零延迟生效（停用/离职已同步撤销全部会话） |
| `401` | `AUTH_INVALID_CREDENTIALS` | `POST /api/v1/auth/login` 账号不存在或密码错误 | 统一提示，禁止区分账号不存在与密码错 |
| `401` | `AUTH_ACCOUNT_INACTIVE` | 仅用于 `POST /api/v1/auth/login`：`DISABLED` 或 `RESIGNED` 账号尝试重新登录 | 禁止签发新令牌（已有会话刷新统一走 `AUTH_SESSION_REVOKED`） |
| `403` | `AUTH_FORBIDDEN` | 无操作权限、无字段权限、跨项目越权、或外部只读主体写操作 | **禁止返回 `404` 泄露存在性、不返回数据、零写入** |
| `403` | `AUTH_PASSWORD_CHANGE_REQUIRED` | 员工 `mustChangePassword = true` 时调用除 `/api/v1/auth/me`、`/api/v1/auth/logout`、`/api/v1/auth/change-password` 外的受保护接口 | 前端跳转 `/change-password`，不得清会话；改密前不返回业务数据 |
| `400` | `AUTH_CURRENT_PASSWORD_INVALID` | `POST /api/v1/auth/change-password` 当前密码校验失败 | 统一提示「当前密码不正确」，不泄露其他信息 |
| `403` | `APPROVAL_NOT_CURRENT_NODE` | 退租审批链非当前节点角色越权签审（`#79` 细化码） | 通过基础 RBAC 后由审批节点校验抛出 |
| `400` | `IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_TOO_SHORT` | 管理写接口缺失 `Idempotency-Key` 或长度 `< 16` 字符 | 拒绝请求，不进入写事务 |
| `400` | `VALIDATION_ERROR` | Zod 校验失败（含密码策略不满足、角色/项目范围非法） | 返回字段级 `details`，不得回显密码原文 |
| `404` | `NOT_FOUND` | `staff:manage` 保护的全局员工管理接口按 `staffId` 找不到员工 | 员工管理为全局动作，允许明确 `404`；不涉及跨项目存在性泄露 |
| `409` | `CONFLICT` | CAS `expectedVersion` 冲突，或试图逆转 `RESIGNED` 终态，或员工 `username` / `phone` 唯一约束冲突 | 不覆盖写入，提示重取最新版本 |

- **判定优先级**：`/api/v1/auth/refresh` 固定按「格式与签名合法性（`AUTH_UNAUTHORIZED`）→ 到期时间（`AUTH_TOKEN_EXPIRED`）→ 会话撤销 / 重放 / 员工停用离职（`AUTH_SESSION_REVOKED`）」顺序判定，确保同一请求错误码唯一确定。

### 6.4 JWT 载荷与 Guard 执行链契约
- **Access Token 最小载荷**：`{ sub: staffId, sid: sessionId, actorType: 'INTERNAL_STAFF', tv: tokenVersion, aud: 'sgx-internal-api', iat, exp }`。严禁将姓名、手机号、证件号等 PII 写入 JWT；角色与 `ProjectDataScope` 由服务端按当前数据库状态加载，确保范围调整即时生效。
- **全局默认 Fail-Closed**：除显式标注 `@Public()` 的公开端点（`/api/v1/health`、`/api/v1/auth/login`、`/api/v1/auth/refresh`）外，全部内部路由固定串联执行：`InternalAuthGuard`（验签、`actorType`、`aud`、`now < exp`、核验 `(sub, sid)` 归属；未标注 `@AllowRevokedSession()` 时实时校验 `status === 'ACTIVE'`、`tv === tokenVersion` 且会话非 `REVOKED`，否则抛 `401 AUTH_SESSION_REVOKED`）→ `RbacPermissionGuard`（校验 `@RequirePermission(opCode)`）→ `ProjectScopeGuard`（按 `@ProjectScopeSource(...)` 反查真实 `projectId` 并比对 `ProjectDataScope`）。
- **`@AllowRevokedSession()` 唯一例外**：仅允许标注于 `POST /api/v1/auth/logout`，在验证 JWT 签名、`actorType`、`aud`、`now < exp` 及 `(sub, sid)` 归属后放行已 `REVOKED` 会话以返回幂等 `200 { revoked: true, sessionId }`；其余全部受保护接口严禁使用该装饰器。
- 鉴权通过后注入只读 `request.actor: InternalActorContext`（`actorType`、`staffId`、`sessionId`、`roles`、`projectScope`、`permissions`），供 `#50` 文件底座、`#52` 审计日志及各业务模块直接读取。

## 7. 验收标准

以下条款逐条对应 `#51` 与 `#84`，在固定业务时钟 `2026-12-08`（`Asia/Shanghai`）及真实 PostgreSQL 测试库下验证，全程使用「测试-勿用」前缀假数据：

- [ ] **AC-1 登录、刷新、登出与未登录拒绝（`#51`）**：合法账号登录返回 `sessionId`、令牌对与 `AuthProfilePayload`；错误密码与不存在账号均返回 `401 AUTH_INVALID_CREDENTIALS`；未登录访问受保护接口返回 `401 AUTH_UNAUTHORIZED`；刷新轮换后旧 Refresh Token 重放触发整会话撤销（`401 AUTH_SESSION_REVOKED`）；重复调用 `/logout` 对同 `sid` 幂等返回 `200`，登出后原 Access/Refresh Token 访问其他受保护接口或 `/refresh` 立即返回 `401 AUTH_SESSION_REVOKED`。
- [ ] **AC-2 停用与离职即时失效（`#51`）**：`ACTIVE -> DISABLED` 或 `RESIGNED` 在同事务递增 `tokenVersion` 并撤销名下全部 `ACTIVE` 会话；原 Access/Refresh Token 下一次请求立即返回 `401 AUTH_SESSION_REVOKED`（零宽限），重新登录返回 `401 AUTH_ACCOUNT_INACTIVE`；`RESIGNED` 不可逆转回 `ACTIVE`（`409 CONFLICT`）。
- [ ] **AC-3 权限矩阵参数化测试与完整性校验（`#51`、`#84`、`#53`）**：以单一数据源矩阵驱动 `apps/api/test/auth/permission-matrix.spec.ts` → `it('角色×操作矩阵参数化')`：每个已固化 `ALLOW` 至少 1 条成功用例；每个已固化 `DENY` 至少 1 条 `403 AUTH_FORBIDDEN` 且零写入用例；矩阵完整性用例断言无空单元格且已注册内部路由全覆盖；`PENDING` 项不生成硬断言，且严禁使用 `skip` / `todo` / `expect.soft`。
- [ ] **AC-4 项目级数据范围与跨项目防泄露（`#51`、`#84`）**：`apps/api/test/auth/permission-matrix.spec.ts` → `it('跨项目 403 且不泄露')` 验证两个项目（`测试-勿用-项目-A` / `B`）：授权项目 A 的员工读写项目 B 的项目/楼栋/房间/单据，或探测不存在的跨项目 ID，统一返回 `403 AUTH_FORBIDDEN`、不返回 `404`、响应体无目标信息、零数据库写入；Schema 与代码无门店 / 城市 / 租户维度。
- [ ] **AC-5 字段权限、统一脱敏与写接口幂等（`#51`、`#82`、`#84`）**：员工姓名/手机号密文+盲索引落库，响应展示经 `@sgx/domain-rules/masking` 脱敏，掩码占位写回被 `masked-placeholder.ts` 拦截；无原件权限无法绕过字段拦截；管理写接口缺 `Idempotency-Key` 或 `< 16` 字符返回 `400`，同幂等键重放幂等，并发状态变更受 `pg_advisory_xact_lock` + version CAS 保护。
- [ ] **AC-6 外部主体隔离与变异门槛（`#84`、`AGENTS.md`）**：`EXTERNAL_SUBJECT` 令牌访问内部接口返回 `401 AUTH_UNAUTHORIZED`；`CLIENT_READONLY` 在共享读接口仅允许 `VIEW`、调用任一写接口返回 `403 AUTH_FORBIDDEN`；认证与 RBAC 核心判定模块变异测试分数 ≥ 80%。
- [ ] **AC-7 员工建档、列表与管理员重置密码（`#51`/`#288`）**：`REGIONAL_MANAGER` 可 `POST /api/v1/staff` 创建「测试-勿用」员工（指定角色与项目范围）并 `GET /api/v1/staff` 看到脱敏摘要；重复 `username`/`phone` 返回 `409 CONFLICT`，密码不满足 §4 策略返回 `400 VALIDATION_ERROR`，缺 `Idempotency-Key` 返回 `400 IDEMPOTENCY_KEY_*`；`LEASING`/`FINANCE`/`BUSINESS_MANAGER` 调用建档、列表、重置密码与状态变更统一 `403 AUTH_FORBIDDEN` 且零写入；`POST /api/v1/staff/:staffId/reset-password` 后该员工旧 Access/Refresh Token 立即 `401 AUTH_SESSION_REVOKED`、旧密码登录 `401 AUTH_INVALID_CREDENTIALS`、新密码可登录，且该动作写入 `staff:password_reset` 同事务审计；`PATCH /api/v1/staff/:staffId/status` 同样强制 `staff:manage`，`RESIGNED` 不可重置密码。
- [ ] **AC-8 首次登录强制改密与自助改密（`#400`/`#401`/`#402`）**：`REGIONAL_MANAGER` 建档或重置密码后，员工用初始/重置密码登录得到 `mustChangePassword: true`；此时 `GET /api/v1/auth/me`、`POST /api/v1/auth/logout` 可用，其余受保护接口（如 `GET /api/v1/staff`）返回 `403 AUTH_PASSWORD_CHANGE_REQUIRED`；当前密码错误返回 `400 AUTH_CURRENT_PASSWORD_INVALID`；改密成功后旧 Access/Refresh Token 立即 `401 AUTH_SESSION_REVOKED`，新令牌可用且 `mustChangePassword = false`，审计写入 `auth:password_change`；管理员重置密码后再次强制改密。

| 测试层级 | 建议路径 | 核心覆盖点 |
|---|---|---|
| 单元测试 | `apps/api/test/auth/rbac-evaluator.spec.ts` | 矩阵判定、项目范围比对、`ClockPort` 边界到期（`>= expiresAt`）、状态机合法/非法流转 |
| 真 PG 集成测试 | `apps/api/test/auth/internal-auth.integration.spec.ts` | 登录/轮换/重放撤销、登出幂等、停用/离职同事务失效、`pg_advisory_xact_lock` + CAS 并发、幂等键重放 |
| 契约测试 | `apps/api/test/auth/auth-contract.spec.ts` | Zod 入参/出参与 `AuthProfilePayload` / `api.ts` 刷新响应信封兼容性 |
| 参数化矩阵测试 | `apps/api/test/auth/permission-matrix.spec.ts` | `it('角色×操作矩阵参数化')`、`it('跨项目 403 且不泄露')`、路由与矩阵覆盖完整性（含 `staff:manage` 四角色判定） |
| 单元测试 | `apps/api/test/auth/staff-password-policy.spec.ts` | `STAFF_PASSWORD_POLICY` 长度/字符类/禁用用户名姓名/配置读取，边界 11/12/64/65 字符 |
| 真 PG 集成测试 | `apps/api/test/auth/staff-admin.integration.spec.ts` | 建档唯一冲突、脱敏列表、重置后会话撤销与新密码登录、非管理员 403 零写入、幂等重放 |
| 真 PG 集成测试 | `apps/api/test/auth/password-change.integration.spec.ts` | 强制改密期间接口收口、错误当前密码 400、改密后旧令牌 401 与新令牌可用、审计落库、管理员重置后再次强制 |
| 契约测试 | `apps/api/test/auth/staff-admin-contract.spec.ts` | 建档/列表/重置 Zod 入参与响应信封兼容 |

## 8. 待确认项

以下未拍板口径在负责人确认前保持「待确认」，不得在代码或测试中写成业务硬断言：

| 编号 | 待确认项 | 关联 Issue | 确认前兜底约束 |
|---|---|---|---|
| `TBD-AUTH-01` | `#51` 权限矩阵整表最终固化（含 §3.3 全部标「待确认」单元格，以及基于 M1 子 Issue 预填的单元格与 `#79` 审批角色映射，含 `#10` 计价、`#12` 住建终审、`#14` 纸质件、`#17` 报修责任、`#19` 委托方报表与证件原件、`#51` 员工管理、`#73` 违约金减免） | `#51`/`#12`/`#73`/`#79` | 未确认单元格保持 `PENDING`，整表存单一配置表待负责人签字固化，不得在代码硬编码角色判断 |
| `TBD-AUTH-02` | 一人多角色时的权限合并口径（并集 / 交集 / 显式拒绝优先） | `#51` | 数据模型支持多绑定，合并逻辑抽象为可替换策略，确认后补断言 |
| `TBD-AUTH-03` | 是否在 4 类内部角色外新增 `ADMIN`（系统管理员）或 `PROPERTY`（物业负责人） | `#23`/`#33`/`#56` | 2026-12-09 拍板不新增角色，员工账号管理职责由 `REGIONAL_MANAGER` 承担（`#288`）；新增角色仍走独立 Spec 变更 PR |
| `TBD-AUTH-04` | M1 是否强制启用 PostgreSQL RLS（`ENABLE + FORCE ROW LEVEL SECURITY`）及其与「无租户维度」的口径收口 | `#24`/`#84` | M1 以应用层 `ProjectScopeGuard` 强制拦截，RLS 不写成断言 |
| `TBD-AUTH-05` | Access / Refresh Token 具体有效期、密码复杂度、登录失败锁定阈值与冷却时长、是否启用 MFA | `#51` | 有效期与密码复杂度经配置注入（§4 `STAFF_PASSWORD_POLICY` 为兜底默认），测试通过 `ClockPort` 验证边界而非写死时长；登录失败锁定与 MFA 本轮不做 |
| `TBD-AUTH-06` | 单端互踢 vs 多端并发会话数上限 | `#51` | `staff_sessions` 支持多行并存，策略拍板后再挂接登录事务 |
| `TBD-AUTH-07` | 各角色默认 `dataScopeMode`（`ALL_PROJECTS` vs `ASSIGNED_PROJECTS`）及是否需要楼栋/房间级子范围 | `#51`/`#84` | 默认 `ASSIGNED_PROJECTS` 最小权限，不提前引入子级授权表 |
| `TBD-AUTH-08` | 退租审批链是否叠加金额分级阈值 | `#51`/`#18` | 按 `#79` 固定四级审批链执行，不引入未确认金额阈值 |
| `TBD-AUTH-09` | 初始管理员账号初始化与首次改密交付方式 | `#51`/`#288`/`#400` | 测试环境经一次性 seed 脚本创建「测试-勿用」前缀初始管理员（`REGIONAL_MANAGER` + `ALL_PROJECTS`），初始密码由部署 Secret 注入、严禁写入仓库/日志/PR；**2026-12-09 拍板：管理员建档与管理员重置密码后强制首次改密（`mustChangePassword`），测试环境 seed 管理员不强制**；正式环境初始管理员初始化方式仍待拍板 |
| `TBD-AUTH-10` | 员工姓名/手机号静态加密算法与密钥管理（信封加密 vs KMS） | `#82` | 抽象 `PiiCryptoPort`，与 `#82` 统一收口 |

## 9. 影响面与回滚方案

### 9.1 影响面
- **`#53` 测试基建与 `#84` 红线守卫**：消费本 Spec 的 `InternalRoleCode`、`ProjectDataScope`、`MatrixDecision` 与 `AUTH_*` 错误码，实现参数化权限矩阵 runner 与跨项目防泄露守卫测试。
- **`#50` 文件底座与 `#52` 审计日志**：统一读取 `request.actor` 执行文件下载鉴权与同事务审计留痕；员工停用/离职及权限配置写操作同步写入 `#52` 审计日志。
- **`#22` 外部认证 guard**：与本模块并行部署，以 `ActorType` 和独立 JWT `aud` / 校验链隔离，不共享员工主表。
- **`apps/web` 前端切换**：当 `NEXT_PUBLIC_PROTOTYPE_MODE=false` 时，`/login` 从原型角色卡片切换为账号密码登录表单，调用 `POST /api/v1/auth/login` 并通过 `startAuthSession` 建会话；`AuthProvider` 与 `apiRequest` 直接复用既有 `GET /api/v1/auth/me`、`POST /api/v1/auth/refresh`、`POST /api/v1/auth/logout` 链路。多标签页 Refresh Token 的 Web Locks 互斥按 `auth-session.ts` 备注另立审批 PR，本轮不改冻结文件 `auth-session.ts`。

### 9.2 实施拆分与回滚方案
- **单 PR 拆分与合并前置依赖**：严格遵循「一个 PR 只做一件事、权限与数据迁移不混在同一 PR」，拆分为可独立回滚的 4 个 PR：① 认证 4 表 Prisma 迁移 PR；② 登录 / 刷新 / 登出与停用离职即时失效 PR；③ 权限矩阵、RBAC / 项目范围 Guard 与参数化测试 PR；④ 前端真实登录接入 PR。全部 PR 均不改动冻结路径；其中含真 PostgreSQL 集成测试的 PR（② 与 ③）显式依赖 `#53` 经负责人审批的 CI PostgreSQL 16 测试环境先行合入（与 `docs/specs/X-3-6-test-infrastructure.md` §9.1 合并顺序一致）。
- **本轮增补拆分（`#288`）**：在既有 4 个 PR 之后追加：⑤ `apps/api` 员工建档 / 列表 / 管理员重置密码接口与 `staff:manage` 授权 PR；⑥ `apps/web` 登录页真实认证收口与忘记密码说明（#165）PR；⑦ `apps/web` `/settings/staff` 员工与权限页 PR；⑧ 测试环境真实登录部署 PR（API 镜像 + CloudBase PostgreSQL + `测试-勿用` 种子账号 + `NEXT_PUBLIC_PROTOTYPE_MODE=false`）。各 PR 仍不修改冻结路径；⑤ 依赖 ①–③ 与真 PG 测试环境。
- **首次改密交付拆分（`#400`，2026-12-09 拍板）**：⑨ 本 Spec 增补 PR；⑩ `apps/api` 新增 `must_change_password` 迁移、登录/`/me` 返回标记、`POST /api/v1/auth/change-password` 与强制改密期间鉴权收口 PR；⑪ `apps/web` 强制改密页、登录后跳转与顶栏「修改密码」入口 PR；⑫ `apps/web` 真实模式隐藏原型控件与首屏 hydration 收口 PR。⑩ 依赖 ⑨ 合入；⑪ 依赖 ⑩ 的接口契约；⑫ 与 ⑪ 可并行但分开回滚。
- **前端与测试环境回滚**：CloudBase 测试环境将 `NEXT_PUBLIC_PROTOTYPE_MODE` 切回 `true` 或回滚至上一云托管版本，即可立即恢复 M0 原型态，并执行冒烟校验（`/`、`/dashboard`、`/favicon.ico` 与 `X-Robots-Tag: noindex, nofollow`）。
- **后端与数据库回滚**：认证与 RBAC 模块收口在 `apps/api/src/auth/`，可通过 revert 对应 PR 卸载模块与全局 Guard；新增 4 张表均为纯增量表、不修改存量业务表，回滚代码后保留空表无副作用，确需清理时通过独立迁移 PR 执行。

### 9.3 测试环境真实登录交付与回滚
- **部署拓扑（`#288`）**：CloudBase 云托管同一环境内提供 web 与 api，拓扑由部署 PR 依据平台当前能力在「单镜像单服务（内置 PostgreSQL 16，仅测试环境）」与「双服务 `rental-sgx-api` + 外部/托管 PostgreSQL」之间选定，本 Spec 只约束验收口径：`/login` 真实账号密码可登录、`GET /api/v1/auth/me` 经 web rewrite 可达、原型模式开关可一键回滚；若采用双服务，web 需在运行期代理 `/api` 而不依赖构建期 `API_INTERNAL_URL` 求值。
- **数据与凭据**：仅允许「测试-勿用」前缀假数据；初始管理员由一次性 seed 脚本创建（账号「测试-勿用·管理员」语义，`username` 为 ASCII，密码取部署 Secret，严禁写入仓库/日志/PR）；`DATABASE_URL`、`AUTH_JWT_SECRET`、`AUTH_PII_KEY` 等敏感配置全部走平台 Secret 或 CI Secrets；单镜像方案须 `--min-num 1 --max-num 1` 且每次发布以幂等 seed 重建测试数据。
- **切换与验收**：`NEXT_PUBLIC_PROTOTYPE_MODE=false` 后 `/login` 显示账号密码表单；部署后冒烟覆盖 `/` → `/dashboard`、`/login`、`/api/v1/health`（经 web rewrite 验证 API 连通）与 `X-Robots-Tag: noindex, nofollow`，并用种子管理员完成一次真实登录与登出；继续用管理员新建的「测试-勿用」员工完成一次首次登录强制改密（`/change-password`）后再进入工作台，验证自助改密链路。
- **回滚**：将 `NEXT_PUBLIC_PROTOTYPE_MODE` 切回 `true` 并把 web 回滚到上一云托管版本即可恢复原型登录；API 服务可独立回滚上一版本；新增表均为纯增量表，回滚代码后保留空表无副作用。
