# Spec X-3-6：测试基建（固定业务时钟、测试库、数据工厂、权限矩阵参数化测试与测试纪律守卫）

- **Spec 编号**：`X-3-6`（覆盖 `#53` 测试基建底座 + `#86` 测试纪律与完整性守卫）
- **所属里程碑**：`M1 交付（2026-12-15）` | **优先级**：`P0`（`#53`）/ `P1`（`#86`）
- **前置与跨模块对齐**：前置 `#1` 工程基建；权限契约严格对齐 `#51`/`#84`（`docs/specs/P-01-internal-auth-rbac.md`）；数据工厂对齐 `#50` 文件存储与 `#52` 统一审计日志；供 `#9`～`#21` 全部业务需求（尤其 `#12`、`#18`、`#19`、`#21`）验收测试复用。
- **评审状态**：评审稿（未拍板口径统一标「待确认」，严禁写成断言或进入实现）。

## 1. 背景与目标

### 1.1 背景
时光序保租房系统的账期切分（每 3 个月一期、第 2 期起提前 15 天交）、逾期违约金（按月租日 2% 计收、满 10 天可解约）、押金退款（验房完 7 天内）、附件保留期与会话过期，均强依赖确定的「业务今天」与业务时区。当前仓库已有 Vitest 与无库健康检查（`apps/api/test/health.spec.ts`），但缺少统一业务时钟、PostgreSQL 16 真库测试隔离、确定性数据工厂与权限矩阵参数化测试工具，导致业务用例易受机器时钟/时区漂移影响，且无法在真实事务中验证 `pg_advisory_xact_lock`、`version` CAS、幂等键与跨项目越权零写入。

### 1.2 目标
1. **固定业务时钟**：提供统一时钟端口 `ClockPort` 与可冻结/推进的 `FixedClock`，默认业务日期 `2026-12-08`、时区 `Asia/Shanghai`，保证本地与 CI 任意宿主机时区下结果一致。
2. **真库隔离基建**：基于 PostgreSQL 16（按需 Redis 7）提供测试环境门禁、自动迁移、worker 隔离、用例间彻底清理与失败最小脱敏快照，支撑真实并发锁与事务回滚验证。
3. **确定性数据工厂**：按「项目—楼栋—房间」三级档案提供 12 类实体的确定性工厂，金额全程 `Decimal`，文本统一「测试-勿用」前缀，可直接驱动账期、逾期、退租与审计用例。
4. **权限矩阵参数化测试**：以 `#51` 权限矩阵为单一数据源运行「角色 × 操作 × 跨项目」参数化测试，校验 `403` 零写入与新增操作漏测拦截。
5. **测试纪律闭环**：固化 `#86` 测试纪律、测试目录只增不减与冻结路径守卫，衔接 `AGENTS.md` 自动化测试基线（单元 / 集成 / 契约 / 属性 / 80% 变异分数门槛）。

## 2. 范围与非目标

### 2.1 范围内（做）
- **`#53` 测试基建底座**：
  - 统一业务时钟端口 `ClockPort`、测试固定时钟 `FixedClock` 与关键日期边界公共用例集。
  - 测试数据库初始化、安全 URL 守卫、自动迁移、worker 隔离、用例间清理与失败最小脱敏快照。
  - 覆盖项目、楼栋、房间、内部员工与数据范围、租客、同住人、合同、账单、收款、审批、文件、审计的数据工厂。
  - 权限矩阵参数化测试 runner、跨项目隔离断言工具与矩阵完整性漏测校验。
  - 账期/金额/逾期属性测试脚手架（守恒、单调、幂等、可逆，固定并记录可复现 `seed`）。
- **`#86` 测试纪律与完整性守卫（引用 `#53`，不重复建设）**：
  - 固化并维护既有的 `scripts/ci/guard-test-integrity.mjs`、`scripts/ci/guard-protected-files.mjs`、`scripts/test-integrity/check.mjs` 拦截能力与豁免审批规则。
  - 落实测试目录只增不减、禁止静默放水与禁止自改测试完整性检查。

### 2.2 非目标（不做）
- 不实现任何业务功能接口、前端页面、内部认证与 RBAC 底座（`#51`）、外部主体认证（`#22`）、文件存储服务（`#50`）或审计日志服务（`#52`）。
- 不引入门店、城市、租户/多公司等本系统不存在的数据维度；不假定多租户 RLS 隔离（RLS 在 M1 是否启用属 `#51`/`#84`「待确认」）。
- 不连接生产库，不提交真实个人数据、真实密码/Token 或云环境 ID。
- 不降低现有测试断言强度，不修改冻结路径绕过检查，不自行打 `test-change-approved` 标签。

## 3. 角色与权限矩阵

### 3.1 测试基建自身权限边界
- 测试基建辅助模块仅用于测试进程，严禁被生产业务启动路径加载；测试库重置/删表能力必须经安全 URL 守卫拦截生产库连接。
- `scripts/ci/allowlist.json` 豁免审批与 `test-change-approved` 标签仅限仓库负责人（`luofanghao9784`）操作；CI 自动执行 `guard-test-integrity`、`guard-protected-files` 与 `Test integrity` 独立检查，开发者无权绕过。

### 3.2 与 `#51` / `#84` 严格对齐的共享权限契约
测试基建的权限矩阵 runner 与 `#51`（`docs/specs/P-01-internal-auth-rbac.md`）共享以下精确定义，不得另起一套枚举或错误码：
- **内部角色代码**：`InternalRoleCode = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER'`（租赁负责人 / 财务 / 业务经理 / 分管或区域经理）；是否扩展 `ADMIN` / `PROPERTY` 标「待确认」。
- **主体类型与外部角色**：`ActorType = 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT' | 'SYSTEM'`（对齐 `#52`）。外部主体角色 `'CLIENT_READONLY' | 'TENANT'` 归 `#22`；其中 `'CLIENT_READONLY'` 在 `#84` 跨主体只读/隔离验收中纳入矩阵扩展角色（`MatrixRoleCode = InternalRoleCode | 'CLIENT_READONLY'`）。
- **内部账号状态**：`StaffAccountStatus = 'ACTIVE' | 'DISABLED' | 'RESIGNED'`。
- **项目级数据范围**（严格「项目—楼栋—房间」三级）：`DataScopeMode = 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS'`，`ProjectDataScope = { mode: DataScopeMode; projectIds: string[] }`（默认最小权限 `ASSIGNED_PROJECTS` + `[]`；楼栋/房间及下游资源由服务端解析归属 `projectId` 校验）。
- **权限矩阵单一数据源**：单元格决策 `MatrixDecision = 'ALLOW' | 'DENY' | 'PENDING'`（对应「允许 / 拒绝 / 待确认」，禁止留空）；操作码格式 `<module>:<action>`（如 `room:write`、`tenant:initial_review`、`billing:collect`、`checkout:inspect`、`checkout:approve:node1..4`、`checkout:refund`、`staff:manage`）。

### 3.3 参数化测试覆盖矩阵与断言规则
所有拒绝响应均走现有 `DomainHttpException` 统一信封（不修改冻结文件 `apps/api/src/common/http-envelope.ts`）：

| 测试场景 | 输入条件 | 预期 HTTP 与业务错误码 | 必须附加断言 |
|---|---|---|---|
| 矩阵 `ALLOW` | 角色对该操作决策为 `ALLOW` 且在授权 `projectId` 内 | 操作预期成功状态（非 `401`/`403`） | 响应符合统一信封；敏感字段符合字段权限与脱敏口径 |
| 矩阵 `DENY` | 角色对该操作决策为 `DENY`（含 `CLIENT_READONLY` 写操作） | `403 AUTH_FORBIDDEN`（审批节点越权为 `403 APPROVAL_NOT_CURRENT_NODE`） | `success: false`、不泄露资源存在性、写状态快照零变化 |
| 矩阵 `PENDING` | 负责人尚未拍板的单元格 | 不生成业务通过/拒绝硬断言 | **严禁**输出 `it.skip`/`it.todo`/`it.skipIf`；仅校验结构非空与操作登记完整 |
| 跨项目越权（`#84`） | 仅授权 Project A 的主体读写 Project B 存在/不存在资源 | `403 AUTH_FORBIDDEN` | 对 `EXISTING` 与 `MISSING` 目标均返回同构 `403`（禁返 `404`）、不泄露存在性、零写入 |
| 认证/会话失效基线 | 未登录、Token 过期、登出/停用/离职旧 Token 重放或刷新、停用/离职登录、错密 | `401 AUTH_UNAUTHORIZED` / `AUTH_TOKEN_EXPIRED` / `AUTH_SESSION_REVOKED` / `AUTH_ACCOUNT_INACTIVE` / `AUTH_INVALID_CREDENTIALS` | `success: false`、零写入；停用/离职后重新登录返回 `401 AUTH_ACCOUNT_INACTIVE`，既有 Access/Refresh Token 重放或刷新统一返回 `401 AUTH_SESSION_REVOKED` |
| 写接口幂等键守卫 | 业务与管理写接口（除 `/auth/login`、`/refresh`、`/logout`）缺失 `Idempotency-Key` 或 `< 16` | `400 IDEMPOTENCY_KEY_REQUIRED` / `400 IDEMPOTENCY_KEY_TOO_SHORT` | 拒绝写入，状态快照不变 |
| 新增操作漏测检测 | 业务操作清单新增操作码但矩阵或 probe 缺失 | `assertPermissionMatrixIntegrity` 抛出断言失败 | CI 直接红灯，阻断合并 |

## 4. 业务规则（金额、账期、时区、舍入、边界日期）

### 4.1 固定业务时钟与业务时区
- **基准配置**：默认测试业务日期固定为 `2026-12-08`，业务时区固定为 `Asia/Shanghai`（固定 UTC+8，无夏令时）；默认瞬时点为 `2026-12-08T00:00:00+08:00`（UTC `2026-12-07T16:00:00.000Z`）。
- **时区口径**：所有业务日历日（签约日、账期首末日、应收日、逾期天数、7 天退款截止日）严格按 `Asia/Shanghai` 自然日计算；数据库 `timestamptz` 按 UTC 存储。测试在 `TZ=UTC` 与 `TZ=Asia/Shanghai` 下运行结果必须完全一致。
- **时钟纪律**：业务模块获取当前业务日期/时间必须通过 `ClockPort` 注入；测试断言与工厂默认日期禁止直接以 `new Date()` / `Date.now()` 充当业务日期。`FixedClock` 每次 `afterEach` 自动 `reset()` 回 `2026-12-08`，避免推进时间污染后续用例。

### 4.2 金额、精度与舍入规则
- 测试工厂、边界用例与属性测试全程调用 `@sgx/domain-rules` 的 `Decimal.js` 工具（`toDecimal`、`toMoneyStr`、`toRateStr`、`addMoney`、`subMoney`、`mulMoney`、`mulRate`），严禁浮点运算。
- 金额统一 `Decimal(14,2)`、比率统一 `Decimal(14,4)`、统一 `ROUND_HALF_UP`（公共单测显式覆盖舍入边界，如 `toMoneyStr('1.005') === '1.01'`、`toRateStr('0.02005') === '0.0201'`）。
- 工厂与公共用例默认参数直接复用 `@sgx/domain-rules` 常量：押金 `'1000.00'`、定金 `'500.00'`（默认 `earnestTarget: 'RENT'`，可覆写 `'DEPOSIT'`）、每期 `3` 个月、提前 `15` 天交租、逾期日率 `'0.0200'`、逾期满 `10` 天可解约、清洁费 `'5.00'` 元/㎡、验房完 `7` 天内退押金、不满一月按一月算默认开启。

### 4.3 关键日期边界公共用例清单
公共夹具模块提供下列 9 组标准化边界输入与预期，供 `@sgx/domain-rules` 单测与 `apps/api` 集成测试共同引用：

| 编号 | 边界场景 | 标准测试输入（业务时区 `Asia/Shanghai`） | 确定性断言口径 |
|---|---|---|---|
| `DATE-01` | 签约当日 | 签约 `2026-03-10`，月租 `1200.00`，季付，押金 `1000.00`，定金 `500.00` 抵房租 | 第 1 期 `2026-03-10~2026-06-09`，`dueDate=2026-03-10`，当天实收 `4100.00`，当日逾期天数为 `0` |
| `DATE-02` | 每期提前 15 天 | 同上第 2 期 `2026-06-10~2026-09-09`、第 3 期 `2026-09-10~2026-12-09` | 第 2 期 `dueDate=2026-05-26`，第 3 期 `dueDate=2026-08-26`；第 1 期不提前 |
| `DATE-03` | 账期首日与末日 | 合同 `2026-03-10~2026-08-15`（非整周期）及 `2026-03-10~2026-03-29`（20 天） | 第 `k+1` 期起日 = 第 `k` 期止日 + 1 天；末期截断至 `2026-08-15`；不满一月默认按 `1.0000` 月计 `1200.00`，关闭后按 `0.6667` 月计 `800.00` |
| `DATE-04` | 跨月与月末夹取 | 起租 `2026-01-31`，`cycleMonths=1` 至 `2026-07-30` | 第 1 期夹取为 `2026-01-31~2026-02-27`，第 2 期起链式推进 `2026-02-28~2026-03-27`，首尾相接零断档 |
| `DATE-05` | 跨年 | 合同 `2026-12-10~2027-03-09`；日历运算 `2026-12-31 + 1d`、`2026-01-01 - 1d` | 跨年结果依次为 `2027-01-01`、`2025-12-31`；跨年季付折算 `3.0000` 月 |
| `DATE-06` | 2 月与闰年 | 平年 `2026-01-31 + 1m`；闰年 `2028-01-31 + 1m`；非法日 `2026-02-29` / `2026-02-30` | 平年夹至 `2026-02-28`，闰年夹至 `2028-02-29`；非法日期 `parseIsoDateStrict` 返回 `null` |
| `DATE-07` | 跨日与时区边界 | `FixedClock` 分别冻结至 `2026-12-07T15:59:59Z` 与 `2026-12-07T16:00:00Z` | `todayIso()` 分别返回 `2026-12-07`（上海 23:59:59）与 `2026-12-08`（上海 00:00:00） |
| `DATE-08` | 逾期起算与第 10 天 | `dueDate=2026-11-28`，月租 `1200.00`；时钟依次置 `11-28`、`12-03`、`12-07`、`12-08` | 应收日当天 `0` 天；晚交 5 天（`12-03`）违约金 `120.00`；第 9 天（`12-07`）不可解约，第 10 天（`12-08`）触发可解约 |
| `DATE-09` | 押金验房后 7 天退款 | 验房完成日 `2026-12-08` | 退款截止日 `2026-12-15`；时钟置 `2026-12-15` 在限期内，推进至 `2026-12-16` 判超期 |

### 4.4 脱敏与假数据规则
- 所有测试工厂生成的项目名、楼栋名、姓名、企业名、地址、备注均强制带「测试-勿用」前缀（如 `测试-勿用·示例项目A`、`测试-勿用·租客001`）。
- 手机号、证件号使用可复现合成假值（如 `13800000001` 递增序列与合成 18 位测试证件号），严禁写入真实个人数据、生产密钥或令牌。
- 脱敏断言统一调用 `@sgx/domain-rules` 的 `maskName`、`maskPhone`、`maskIdCard`、`maskPerson`、`isMaskedPlaceholder`；严禁自写掩码逻辑、从脱敏文本反推原文或在源码/文档中写入自写星号字面量。

## 5. 数据模型与状态机

### 5.1 数据工厂实体依赖图（DAG）
严格遵守 RQ-002「项目—楼栋—房间」三级结构，严禁出现门店、城市维度外键或租户隔离列。工厂支持仅传覆写字段并按依赖顺序自动创建缺失上游实体：

```text
Project (projectId)
 ├── Building (buildingId, projectId)
 │    └── Room (roomId, buildingId, projectId, area Decimal, monthlyRent Decimal)
 ├── StaffAccount + StaffRoleBinding + StaffProjectScope + StaffSession (对齐 #51)
 ├── FileAsset (fileId, projectId, roomId?, bizType, scanStatus, 对齐 #50)
 ├── AuditLog (只追加, projectId, actorType, resourceId, deltaAmount Decimal, 对齐 #52)
 └── Tenant (projectId, 加密列+盲索引) ──▶ Cohabitant (tenantId)
      └── Contract (roomId, tenantId, 合同参数)
           ├── Bill (contractId, version Int, 金额 Decimal(14,2))
           │    └── Collection (billId, contractId, idempotencyKey >= 16)
           └── Checkout + ApprovalNode[1..4] (LEASING -> BUSINESS_MANAGER -> REGIONAL_MANAGER -> FINANCE)
```

### 5.2 测试数据库隔离策略与生命周期状态机
- **引擎与连接门禁**：采用 PostgreSQL 16（对齐 `docker-compose.yml` 的 `postgres:16-alpine`），涉及会话撤销/幂等缓存/限流集成测试时按需启用 Redis 7（`redis:7-alpine`）。连接串仅从独立测试环境变量 `TEST_DATABASE_URL`（及按需 `TEST_MIGRATOR_DATABASE_URL`、`TEST_REDIS_URL`）读取，与冻结文件 `apps/api/vitest.config.ts` 中的占位 `DATABASE_URL` 解耦；启动前经 `assertSafeTestDatabaseUrl` 强制校验库名或 schema 含测试标识（`_test` / `sgx_test_`）且主机限于本地或 CI 容器，严禁连接生产库。未配置有效测试库地址时，真库集成测试明确报错失败，禁止 `skip` 静默通过。
- **双角色与并发验证**：迁移连接负责执行 `prisma migrate deploy`；业务查询走应用连接，确保能验证账务写操作在同一事务内的 `pg_advisory_xact_lock` 串行化、`version` CAS 冲突（`409 CONFLICT`）及只追加审计表的不可 `UPDATE`/`DELETE` 约束（`#52`）。
- **测试库状态机**：
  - `UNINITIALIZED` →（worker `beforeAll`：校验安全 URL + 创建隔离命名空间 + `prisma migrate deploy`）→ `MIGRATED`
  - `MIGRATED` →（校验连接健康 + 重置工厂序列）→ `READY`
  - `READY` →（测试用例执行业务写入）→ `DIRTY`
  - `DIRTY` →（若失败先 `captureFailureSnapshot`；`afterEach` 按外键逆序清理业务表、保留 `_prisma_migrations`、清空 Redis 测试键前缀并重置工厂序列与 `FixedClock`）→ `READY`
  - `READY` →（worker `afterAll`：断开 Prisma/Redis 连接并销毁临时命名空间）→ `DISPOSED`
- **隔离实现选型**：并行 worker 采用独立数据库、独立 schema 或事务回滚的最终选型，以及失败最小快照保存目录与保留天数，均列入 §8 待确认。

## 6. 接口契约

> 以下契约为后续 `#53` 子 PR 的公共 TypeScript 接口规范；实现不修改冻结路径 `http-envelope.ts`、`prisma.service.ts`、`money.ts` 与 `masked-placeholder.ts`。

### 6.1 统一业务时钟端口（`packages/domain-rules/src/clock.ts` + `apps/api/src/common/clock/`）
```ts
export const DEFAULT_BUSINESS_DATE = '2026-12-08';
export const BUSINESS_TIMEZONE = 'Asia/Shanghai';
export const CLOCK_PORT = Symbol('CLOCK_PORT');

export interface ClockPort {
  now(): Date;                  // 当前 UTC 时刻（支撑令牌左闭右开 [issuedAt, expiresAt) 精确边界）
  todayIso(): string;           // Asia/Shanghai 自然日 YYYY-MM-DD
  nowShanghaiIso(): string;     // YYYY-MM-DDTHH:mm:ss+08:00
}

export interface ControllableClock extends ClockPort {
  freeze(isoDateOrTimestamp: string): void;
  advanceDays(days: number): void;
  advanceMs(ms: number): void;
  reset(): void;                // 重置为 DEFAULT_BUSINESS_DATE 00:00:00+08:00
}
```

### 6.2 测试数据库生命周期辅助函数（`apps/api/test/helpers/test-db.ts`）
```ts
export interface FailureSnapshot {
  caseName: string;
  businessDate: string;
  capturedAtUtc: string;
  tables: Record<string, Array<Record<string, string | number | boolean | null>>>; // 仅脱敏/非敏感摘要
}

export interface TestDbContext {
  workerId: string;
  databaseUrl: string;
  prisma: PrismaService;
  resetData(): Promise<void>;
  captureFailureSnapshot(caseName: string, scope?: { projectIds?: string[] }): Promise<FailureSnapshot>;
  dispose(): Promise<void>;
}

export function assertSafeTestDatabaseUrl(url: string): void;
export function createTestDb(options?: { withRedis?: boolean }): Promise<TestDbContext>;
```
说明：NestJS 集成测试通过 `overrideProvider(PrismaService).useValue(testDb.prisma)` 注入连接测试库的 `PrismaService` 实例，不修改冻结文件 `apps/api/src/common/prisma.service.ts`。

### 6.3 确定性数据工厂签名（`apps/api/test/factories/index.ts`）
```ts
export interface FactoryContext {
  prisma: PrismaService;
  clock: ClockPort;
  nextSeq(scope: string): number;
}

export function createProject(ctx: FactoryContext, overrides?: Partial<ProjectSeed>): Promise<ProjectRecord>;
export function createBuilding(ctx: FactoryContext, overrides?: Partial<BuildingSeed>): Promise<BuildingRecord>;
export function createRoom(ctx: FactoryContext, overrides?: Partial<RoomSeed>): Promise<RoomRecord>;
export function createStaffUser(ctx: FactoryContext, overrides?: Partial<StaffSeed>): Promise<StaffRecord>;
export function createTenant(ctx: FactoryContext, overrides?: Partial<TenantSeed>): Promise<TenantRecord>;
export function createCohabitant(ctx: FactoryContext, overrides?: Partial<CohabitantSeed>): Promise<CohabitantRecord>;
export function createContract(ctx: FactoryContext, overrides?: Partial<ContractSeed>): Promise<ContractRecord>;
export function createBill(ctx: FactoryContext, overrides?: Partial<BillSeed>): Promise<BillRecord>;
export function createCollection(ctx: FactoryContext, overrides?: Partial<CollectionSeed>): Promise<CollectionRecord>;
export function createCheckoutWithApprovals(ctx: FactoryContext, overrides?: Partial<CheckoutSeed>): Promise<CheckoutRecord>;
export function createFileAsset(ctx: FactoryContext, overrides?: Partial<FileAssetSeed>): Promise<FileAssetRecord>;
export function createAuditLog(ctx: FactoryContext, overrides?: Partial<AuditLogSeed>): Promise<AuditLogRecord>;
```
约定：所有工厂默认自动补齐缺失父级实体；所有金额字段接受 `DecimalInput` 并经 `toMoneyStr`/`toRateStr` 收敛；所有名称/地址/备注强制带「测试-勿用」前缀；所有写接口相关默认 `idempotencyKey` 长度 ≥ 16 字符。

### 6.4 权限矩阵参数化测试 Runner（`apps/api/test/helpers/permission-matrix-runner.ts`）
```ts
export type InternalRoleCode = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER';
export type ExternalSubjectRoleCode = 'CLIENT_READONLY' | 'TENANT';
export type MatrixRoleCode = InternalRoleCode | 'CLIENT_READONLY';
export type ActorType = 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT' | 'SYSTEM';
export type StaffAccountStatus = 'ACTIVE' | 'DISABLED' | 'RESIGNED';
export type DataScopeMode = 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS';
export type MatrixDecision = 'ALLOW' | 'DENY' | 'PENDING';
export interface ProjectDataScope { mode: DataScopeMode; projectIds: string[]; }

export interface PermissionMatrixEntry<R extends MatrixRoleCode = InternalRoleCode> {
  operationCode: string; // '<module>:<action>'，与 P-01 §3.4 严格一致
  domainIssue: string;
  decisions: Record<R, MatrixDecision>;
  requiresProjectScope: boolean;
}

export interface OperationProbe {
  operationCode: string;
  invoke: (args: {
    actorToken: string;
    projectId: string;
    targetState?: 'EXISTING' | 'MISSING'; // 默认 'EXISTING'；跨项目防存在性泄露断言分别探测两者
    idempotencyKey?: string;
  }) => Promise<{ statusCode: number; body: unknown }>;
  expectedAllowStatuses: readonly number[];
  expectedDenyCode?: 'AUTH_FORBIDDEN' | 'APPROVAL_NOT_CURRENT_NODE';
  snapshotWriteState: () => Promise<Record<string, number | string>>;
}

export function assertPermissionMatrixIntegrity<R extends MatrixRoleCode>(
  matrix: readonly PermissionMatrixEntry<R>[],
  roles: readonly R[],
  registeredOperationCodes: readonly string[],
  probes: readonly OperationProbe[],
): void;

export function runPermissionMatrixSuite<R extends MatrixRoleCode>(options: {
  roles: readonly R[]; // #51 传 4 类内部角色；#84 扩展纳入 CLIENT_READONLY
  matrix: readonly PermissionMatrixEntry<R>[];
  probes: readonly OperationProbe[];
  issueActor: (role: R, scope: ProjectDataScope) => Promise<{ token: string }>;
  projectAId: string;
  projectBId: string;
}): void;
```
说明：`runPermissionMatrixSuite` 对已拍板的 `ALLOW`/`DENY` 组合执行严格断言，对 `PENDING` 仅跳过业务断言而不生成 `skip`/`todo` 标记；对 `entry.requiresProjectScope === true` 的操作，以仅授权 `projectAId` 的主体分别以 `targetState: 'EXISTING'` 与 `'MISSING'` 探测 `projectBId`，断言二者均返回同构 `403 AUTH_FORBIDDEN`（禁返 `404`）且 `snapshotWriteState()` 零变化，对 `requiresProjectScope === false` 的操作跳过跨项目断言；并在 `apps/api/test/auth/permission-matrix.spec.ts` 固定暴露 `it('角色×操作矩阵参数化')` 与 `it('跨项目 403 且不泄露')`（对齐 `#84`）。

### 6.5 契约、属性与变异测试基线约定
- **契约测试**：接口请求/响应 Zod Schema 变更时，先跑失败的契约单测，再同步对齐实现与调用方。
- **属性测试**：对账期切分（区间连续无重叠、天数守恒）、金额分摊（合计守恒、非负、舍入一致）、逾期费（随天数单调非减、解约后定格）编写属性断言，每次运行输出并支持回放 `seed`。
- **变异测试**：金额、账期、权限三类核心模块的变异分数门槛固定为 **80%**；后续引入的变异配置文件与阈值一并纳入冻结路径，调整需负责人批准。

## 7. 验收标准

### 7.1 固定业务时钟与边界用例（对应 `#53`）
- [ ] `AC-01`：`FixedClock` 默认返回业务日期 `2026-12-08`、时区 `Asia/Shanghai`，支持冻结、按天/毫秒推进与自动重置；在 `TZ=UTC` 与 `TZ=Asia/Shanghai` 下执行单测结果完全一致。
- [ ] `AC-02`：公共边界用例套件完整覆盖 §4.3 的 `DATE-01`～`DATE-09`（签约当日、提前 15 天、账期首末日、跨月夹取、跨年、2 月与闰年、跨日时区、逾期第 10 天、验房后 7 天退款）并全部通过。
- [ ] `AC-03`：属性测试覆盖账期连续守恒、金额精度守恒与逾期单调性，且失败时可凭 `seed` 精确复现。

### 7.2 测试数据库与数据工厂（对应 `#53`）
- [ ] `AC-04`：仅从测试环境变量读取连接信息，`assertSafeTestDatabaseUrl` 拒绝无测试标识或生产库 URL；PostgreSQL 16 迁移自动执行，用例间 `resetData()` 清理彻底无串扰。
- [ ] `AC-05`：真 PG 集成测试可稳定验证同事务 `pg_advisory_xact_lock` + `version` CAS 冲突与幂等键重放。
- [ ] `AC-06`：失败时生成脱敏最小快照，不含明文手机号、证件号、真实姓名、密码或 Token。
- [ ] `AC-07`：12 类实体工厂全部就绪，默认值确定、可覆写、满足唯一约束、金额全程 `Decimal`、假数据统一带「测试-勿用」前缀，可直接驱动账期、逾期违约金与退租 7 天退款用例。

### 7.3 权限矩阵参数化测试（对应 `#53` + `#84`）
- [ ] `AC-08`：以 `#51` 权限矩阵为单一数据源运行参数化用例；每个 `ALLOW` 有对应角色成功用例，每个 `DENY` 断言 `403 AUTH_FORBIDDEN`（或 `APPROVAL_NOT_CURRENT_NODE`）、不泄露资源存在性、写状态快照零变化；`PENDING` 不写成硬断言且无 `skip`/`todo`。
- [ ] `AC-09`：双项目夹具对所有 `requiresProjectScope: true` 操作分别探测 Project B 的 `EXISTING` 与 `MISSING` 目标，断言均返回同构 `403 AUTH_FORBIDDEN`（非 `404`）且零写入，覆盖 `apps/api/test/auth/permission-matrix.spec.ts`。
- [ ] `AC-10`：新增受保护操作码而未在矩阵或 probe 登记时，`assertPermissionMatrixIntegrity` 确定性失败。

### 7.4 测试纪律与完整性守卫（对应 `#86` + `AGENTS.md`）
- [ ] `AC-11`：本地与 CI 通过 `pnpm test`、`pnpm test:guards`、`pnpm typecheck`；不存在 `expect.soft`、`skip`/`only`/`todo`/`fixme`、延长超时、加重试、删弱断言或未经批准的 allowlist。
- [ ] `AC-12`：守卫测试证实：放宽断言被拦截、冻结路径变更被拦截、`scripts/test-integrity/**` 自改触发 `integrity-self-modified`、空提交与缺 `Closes #<issue>` 被拦截、业务代码改动无测试触发 `src-without-tests`。
- [ ] `AC-13`：接口契约（Zod schema）单测覆盖请求/响应信封；变异测试接入后金额/账期/权限三模块变异分数 ≥ 80%（排期待确认）。

## 8. 待确认项

1. **测试数据库运行形态（`#53` 待确认）**：本地与 CI 统一采用 `docker compose` 固定实例、Testcontainers，还是 GitHub Actions `services` 容器？
2. **CI 真 PG 16 接入方案与冻结路径审批（待确认）**：因 `.github/workflows/ci.yml` 当前无 Postgres service 且 `apps/api/vitest.config.ts` 固定 `include: ['test/**/*.spec.ts']`，需负责人二选一拍板并审批独立冻结路径 PR：**方案 A**（修改 `.github/workflows/ci.yml` 为 `check` 任务挂 PG 16 / 按需 Redis 7 service 并注入 `TEST_DATABASE_URL`）或 **方案 B**（修改 `apps/api/vitest*.config.*` 区分单测与真库集成测试，并在 `.github/workflows/ci.yml` 增设必过真库集成 job，均禁止 `skip`）。
3. **并行 worker 隔离策略（`#53` 待确认）**：采用「每 worker 独立库」、「每 worker 独立 schema」还是「事务回滚」（注：事务回滚无法覆盖跨连接 `pg_advisory_xact_lock` 与真实提交，需拍板）。
4. **固定业务时钟注入方式（`#53` 待确认）**：业务服务通过 NestJS 全局 DI Provider（`CLOCK_PORT`）注入，还是请求上下文（`AsyncLocalStorage` / 测试专用 Header）注入？无论选型如何，对外 `ClockPort` 语义保持一致。
5. **失败最小快照落盘位置与保留期（`#53` 待确认）**：输出至 CI Artifact 目录（如 `tmp/test-snapshots/`）还是仅输出至 stderr，以及 Artifact 保留天数与字段脱敏白名单。
6. **变异测试落地排期与触发策略（待确认）**：StrykerJS 接入时间、PR 门禁 vs 合并前触发策略，以及变异配置文件纳入冻结路径的审批 PR。
7. **权限矩阵具体决策与 M1 RLS 边界（联动 `#51`/`#84` 待确认）**：4 类内部角色具体授权、`ADMIN`/`PROPERTY` 是否新增、一人多角色合并口径（并集/交集）、是否启用 PG RLS，确认前对应矩阵单元格维持 `PENDING`。
8. **`#86` 守卫新增用例落点（待确认）**：`#86` 提及 `scripts/test-integrity/test-integrity.spec.ts`，与现有 `scripts/test-integrity/__tests__/check.test.mjs`（受 `integrity-self-modified` 守护）存在路径差异，需负责人拍板沿用现有自测或经审批后新增。

## 9. 影响面与回滚方案

### 9.1 影响面与单 PR 拆分计划
严格遵守「一个 PR 只做一件事」且有效改动 ≤ 400 行，并确保真 PG 集成测试无 CI 死锁：
- **PR-1（本 Spec，纯文档）**：仅新增 `docs/specs/X-3-6-test-infrastructure.md`，零运行代码与 CI 影响。
- **PR-2（时钟与边界用例，无库纯单测）**：新增 `ClockPort`/`FixedClock` 及 §4.3 公共边界用例与属性测试，不触碰冻结路径、不依赖 PG。
- **PR-3（前置冻结路径专项：CI PG 16 环境接入，须负责人审批）**：按 §8 第 2 项拍板方案（方案 A 或 B）落地 CI PostgreSQL 16（按需 Redis 7）真库运行能力；本 PR 为 **PR-4、PR-5 以及 `#51`/`#50`/`#52` 等全部 M1 真 PG 集成测试的显式前置依赖**，合并后再合入真库用例。
- **PR-4（测试库与数据工厂）**：依赖 PR-3 及业务 Prisma 模型，新增 `apps/api/test/helpers/test-db.ts` 与 `apps/api/test/factories/*`，不修改冻结文件 `prisma.service.ts`。
- **PR-5（权限矩阵参数化 runner）**：依赖 PR-3、PR-4 与 `#51` 矩阵数据源，新增 `permission-matrix-runner.ts` 与 `permission-matrix.spec.ts`（同步闭合 `#84`）。
- **PR-6（`#86` 守卫专项，条件项）**：仅当 §8 第 8 项负责人拍板需改动 `scripts/test-integrity/**` 时，经审批独立提交，绝不与 `#53` 或业务混提。
- **受影响下游**：`#50`、`#51`/`#84`、`#52` 及 `#9`～`#21` 全部验收测试统一复用本 Spec 定义的时钟、测试库、工厂与矩阵 runner。

### 9.2 回滚方案
- **Spec 文档回滚**：本文件为纯文档增量，直接 `git revert` 即可零风险回滚，不影响现网、测试环境及既有 CI 门禁。
- **代码与配置回滚**：PR-2/4/5 按单个 PR 粒度 `git revert` 即可回滚；PR-3（冻结路径）回滚或已合入 `main` 且位于只增不减目录（`APPEND_ONLY_GLOBS`）内测试文件的删除，须先经负责人通过 `scripts/ci/allowlist.json` 或 `test-change-approved` 批准放行。
- **数据层回滚**：测试基建不修改任何生产表结构，仅作用于带测试标识的隔离库/schema，直接删除对应测试库/schema 即可彻底清理，零数据迁移风险。
