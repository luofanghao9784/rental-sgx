# RQ-003 租金与定价规则规格说明

> - 需求编号：`RQ-003`（M1 交付 / P0）
> - 关联 Issue：`#10`（主需求）；业务协同：`#9`/`#56`/`#57`（`docs/specs/RQ-002-property-archive.md` 房源档案与配完准入）、`#61`/`#64`（RQ-004 房态状态机与续租）、`#67`/`#70`（RQ-006 签约与续租状态）、`#76`（RQ-008-6 单位整租汇总账单）
> - 底座对齐：`P-01`（`docs/specs/P-01-internal-auth-rbac.md`，`#51`/`#84`）、`P-03`（`docs/specs/P-03-audit-log.md`，`#52`/`#85`）、`X-3-6`（`docs/specs/X-3-6-test-infrastructure.md`，`#53`/`#86`）、`#81`/`#83`（金额舍入与并发幂等红线）
> - 依据：`AGENTS.md`、《时光序新系统-交接文档》RQ-003 / §4.2 / §6.3-20 / §10，及既有代码 `packages/domain-rules/src/money.ts`、`packages/domain-rules/src/rule-inheritance.ts`、`packages/domain-rules/src/clock.ts`、`apps/web/src/prototype/room-actions.ts`。

## 1. 背景与目标

### 1.1 背景
保租房租金定价是「房源整备 → 定价可租 → 签约 → 账期出账 → 续租」链路的核心金额源头。当前 M0 原型（`apps/web/src/prototype/room-actions.ts`）仅在前端内存接受月租输入，缺少服务端按「面积 × 人工定单价」的权威计算、三级规则继承、首批单价区间、公示单价上限、精装房评估租金 80% 上限校验、并发锁及统一审计留痕。参考仓库价格上限校验完全缺位，且续租强制要求传入 `newRentPrice`，与本系统「续租租金不变」规则冲突，必须独立建模与实现。

### 1.2 目标
1. 固化「月租 = 面积 × 单价」纯 Decimal 计价引擎（`Decimal(14,2)` 金额、`Decimal(14,4)` 比率、`ROUND_HALF_UP`，严禁浮点；算例 `75.00 × 16.00 = 1200.00`）。
2. 基于 `PROJECT > BUILDING > ROOM` 三级规则继承，落地首批 `16.00 ~ 18.00 元/㎡/月` 区间校验、公示单价上限校验及精装房 `≤ 市场评估租金 × 80%`（`0.8000`）上限校验；未采集的公示单价与评估租金保持可空占位并显式标「待采集」，校验逻辑完整就绪。
3. 固化「单位整租与个人租同价」与「续租租金默认沿用原合同、不强制传新值」领域契约，供 `#64`/`#67`/`#70`/`#76` 直接复用。
4. 落地写接口 `Idempotency-Key >= 16`、`pg_advisory_xact_lock` + `version` CAS，以及与 `P-03`（`#52`/`#85`）同事务定价审计留痕。

## 2. 范围与非目标

### 2.1 范围内（做）
- `@sgx/domain-rules` 纯领域计价与校验模块：月租计算、三级定价策略合并、三重上限校验、单位/个人同价校验、续租租金解析。
- 三级定价规则表（`PricingRule`）与房间定价表（`RoomPricing`）持久化模型与增量迁移，严格归属「项目—楼栋—房间」三级并直接消费 `RQ-002` 的 `Room.areaSqm`、`Room.isFurnishedDecoration`、`Room.readiness`、`Room.layoutType`。
- 后端定价规则维护、房间定价写接口、有效规则与只读报价预览接口，接入 `P-01` 认证与项目数据范围、`#83` 并发锁/CAS/幂等、以及 `P-03` 同事务审计。
- 面向 `RQ-004`（`#61`/`#64`）、`RQ-006`（`#67`/`#70`）与 `RQ-008-6`（`#76`）的房间报价、在租锁价与续租继承契约。

### 2.2 范围外（不做）
- 不做项目/楼栋/房间建档、房间面积实测采集、家具家电配置清单维护（归 `RQ-002` `#9`/`#56`/`#57`）及房态变更历史表本体（归 `RQ-004-1` `#61`）。
- 不做合同签约、备案、续租完整流程页面、账期出账、收款核销、逾期违约金、退租结算与单位整租汇总账单（归 `#64`/`#67`–`#80`）。
- 不做递增租金表、赠送天数、代金券、供电局电价（拍板项 P-4）及外部资产评估系统自动对接。
- **严禁引入不存在维度**：严格「项目—楼栋—房间」三级，严禁引入门店（`storeId`）、城市（`cityId`）、多租户或公司（`tenantId`/`companyId`）字段及隔离逻辑。
- **不修改冻结路径**：不修改 `packages/domain-rules/src/money.ts`、`masked-placeholder.ts`、`apps/api/src/common/http-envelope.ts`、`prisma.service.ts`、`scripts/ci/**`、`.github/**`、eslint 配置与 `**/vitest*.config.*`。

## 3. 角色与权限矩阵

### 3.1 主体、角色与项目范围复用（对齐 `P-01` 与 `X-3-6`）
100% 复用 `docs/specs/P-01-internal-auth-rbac.md` §3.1–§3.4 契约：
- 内部角色：`InternalRoleCode = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER'`；主体类型：`ActorType = 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT' | 'SYSTEM'`。
- 数据范围：`ProjectDataScope = { mode: 'ALL_PROJECTS' | 'ASSIGNED_PROJECTS'; projectIds: string[] }`。
- Guard 串联：`SharedStaffAndEntrustAuthGuard`（对齐 `P-01` §3.3 / `P-03` §6.3 / `#22`：放行 `INTERNAL_STAFF` 与 `CLIENT_READONLY` 进入矩阵鉴权，拒绝 `TENANT` 及失效令牌返 `401 AUTH_UNAUTHORIZED`）`-> RbacPermissionGuard`（按 `P-01` 矩阵放行只读、对 `CLIENT_READONLY` 写操作抛 `403 AUTH_FORBIDDEN`）`-> ProjectScopeGuard`（按项目范围隔离，拒绝一律显式抛出 `DomainHttpException`）。

### 3.2 定价操作权限矩阵（对齐 `P-01` §3.3 与 `TBD-AUTH-01`）
> 依据 `P-01` §3.3 与 `#10`/`#51`：`pricing:write` 的 4 类内部角色授权均尚未拍板，保持「待确认」（`PENDING`），确认前不得在业务代码硬编码角色判断，亦禁止以 `skip`/`todo` 写入测试。

| 操作域 | 操作码（`operationCode`） | `LEASING` | `FINANCE` | `BUSINESS_MANAGER` | `REGIONAL_MANAGER` | `CLIENT_READONLY`（`#22`） | 项目范围与依据 |
|---|---|---|---|---|---|---|---|
| 房源与定价只读（`#9`/`#10`） | `room:read` | 允许 | 允许 | 待确认 | 待确认 | 允许（只读 `VIEW`） | `requiresProjectScope: true`；复用 `P-01` §3.3，查有效规则、定价详情与试算预览 |
| 租金与计价参数写（`#10`） | `pricing:write` | 待确认 | 待确认 | 待确认 | 待确认 | 拒绝（`403`） | `requiresProjectScope: true`；对齐 `P-01` §3.3 & `TBD-AUTH-01`，覆盖三级规则配置与房间定价/调价 |

### 3.3 越权拒绝、归属反查与 `403`/`404` 防存在性泄露分流（`#84`）
- **跨项目防存在性泄露（对齐 `P-01` §3.2、`P-03` §3.3）**：
  - `ASSIGNED_PROJECTS` 主体访问 `/api/v1/rooms/:roomId/pricing*` 或 `/api/v1/projects/:projectId/pricing-rules` 时，若目标不在已授权 `projectIds` 内（**包括 `X-3-6` §6.4 的 `EXISTING` 跨项目目标与根本不存在的 `MISSING` 目标**），统一返回 `403 AUTH_FORBIDDEN`，**严禁返回 `404` 泄露存在性**，零写入。
  - 仅对持有 `ALL_PROJECTS` 的主体，或在已通过 `:projectId` 范围鉴权的 `GET/PUT /api/v1/projects/:projectId/pricing-rules` 中确认该授权项目内不存在对应楼栋/房间 `scopeId` 时，方可返回 `404 ROOM_NOT_FOUND` 或 `404 BUILDING_NOT_FOUND`（若 `scopeId` 实际归属未授权他项目仍统一返回 `403 AUTH_FORBIDDEN`）。
- **路径与载荷归属一致性校验**：`PUT /api/v1/projects/:projectId/pricing-rules` 中若 `scopeType === 'BUILDING'` 或 `'ROOM'`，服务端须沿 `ROOM -> BUILDING -> PROJECT` 反查 `scopeId` 真实 `projectId` 并校验其等于 `:projectId` 且在 `actor.projectScope` 内，否则抛 `403 AUTH_FORBIDDEN`；`scopeType === 'PROJECT'` 时须满足 `scopeId === :projectId`。
- **外部主体隔离与操作码治理**：`TENANT` 外部令牌访问内部定价接口返回 `401 AUTH_UNAUTHORIZED`；`CLIENT_READONLY` 调用任一定价写接口返回 `403 AUTH_FORBIDDEN` 且零写入。若后续拍板拆分「规则配置」与「单间定价」操作码，须同步登记至 `P-01` 单一数据源矩阵（受 `X-3-6` `assertPermissionMatrixIntegrity` 守护），归入 §8 `TBD-PRICE-01`。

## 4. 业务规则（金额、账期、时区、舍入、边界日期）

### 4.1 面积 × 单价计价、精度与舍入红线（`#10`、`#81`）
- **核心公式**：`monthlyRent = mulMoney(areaSqm, unitPrice)`。单价 `unitPrice`（元/㎡/月）由人工录入，系统根据 `RQ-002` 房间档案 `Room.areaSqm`（㎡）在服务端权威计算月租 `monthlyRent`（元/月）；单价不是系统反算值，写接口不接受客户端直接篡改 `monthlyRent`。
- **精度与舍入**：全程调用 `@sgx/domain-rules/money`（`toDecimal`、`toMoneyStr`、`toRateStr`、`mulMoney`、`mulRate`、`subMoney`、`compareMoney`），**严禁浮点运算**。金额与面积统一 `Decimal(14,2)`，比率统一 `Decimal(14,4)`，舍入方向统一 **`ROUND_HALF_UP`**。前端金额展示统一经 `formatMoneyCell` / 格式化工具，遮蔽值与「—」「待采集」占位严禁参与计算。
- **基准与舍入边界算例**：
  - 标准算例：`75.00 ㎡ × 16.00 元/㎡/月 = 1200.00 元/月`（对齐 `#10` 与 `dataset.ts`）；区间上界 `75.00 × 18.00 = 1350.00`。
  - 舍入边界：`75.33 × 16.55 = 1246.7115 → 1246.71`；`75.01 × 16.50 = 1237.665 → 1237.67`（`ROUND_HALF_UP`）。
  - 下界合法性：`areaSqm` 须 `> 0.00`（缺失或 `<= 0` 返回 `400 PRICING_AREA_REQUIRED`）；`unitPrice` 须为正且最多 2 位小数字符串（否则返回 `400 PRICING_UNIT_PRICE_INVALID`）。

### 4.2 三级规则继承顺序（`PROJECT > BUILDING > ROOM`）与防倒挂约束
- 直接复用 `packages/domain-rules/src/rule-inheritance.ts` 的 `resolveEffectiveRules`（`ScopeTier = 'PROJECT' | 'BUILDING' | 'ROOM'`，`ruleKey = 'rent_price_cap'`），按项目、楼栋、房间三级自顶向下逐叶子键合并：项目层提供基线，楼栋层覆盖项目层，房间层覆盖楼栋/项目层；未配置键向上继承，输出 `effectiveValue`、`sourceScope` 与 `keySources`（供前端展示各参数生效来源）。
- **参数化默认基线与单一数据源**：若三级规则均未显式配置区间或精装上限比率，底层依次回退 `RQ-002` `Project.firstBatchPriceLow`/`firstBatchPriceHigh`（如有）及可配置首批默认基线（`unitPriceMin = '16.00'`、`unitPriceMax = '18.00'`、`refinedRentCapRatio = '0.8000'`，`publicUnitPrice = null`、`assessedRent = null`）；项目级 `PricingRule` 落库后作为权威计价单一数据源，后续批次通过配置规则覆盖而无需改代码。
- **户型维度与稳定预排序约束**：`PricingRule.layoutScopeKey` 映射为 `ScopedRuleEntry.businessType`（`'ALL' -> null` 通用兜底，`'TWO_BEDROOM'` / `'THREE_BEDROOM'` 原样映射，与 `RQ-002` `Room.layoutType` 一致）。因 `resolveEffectiveRules` 对同 `scopeType` 条目比较返回 `0`（依赖稳定排序），调用方传入 `entries` 前**必须**按「`businessType === null` 在前、指定 `layoutType` 在后」预排序，确保同层级下指定户型确定性覆写通用兜底。
- **清空继承与防 `null` 覆写约束**：`PUT /api/v1/projects/:projectId/pricing-rules` 中可选参数传字符串值表示设置/更新本层覆写；显式传 `null` 表示清空本层覆写（落库 `NULL` 以恢复向上层继承）；省略该键（`undefined`）表示保留本层既有值不变（新建时默认 `NULL`）。将 `PricingRule` 转为 `ScopedRuleEntry.rulePayload` 时，所有 `NULL` 列必须**省略该键**不得序列化为 `null`，避免覆盖上层已生效值。
- **合并区间防倒挂校验**：落库规则前须在事务内合并本作用域（含上级已生效规则）后的有效 `effective.unitPriceMin` 与 `effective.unitPriceMax`；若本次修改 `PROJECT`/`BUILDING` 层区间，还须校验受影响下级既有覆写行合并后的有效区间，任一出现 `compareMoney(effective.unitPriceMin, effective.unitPriceMax) > 0`（如上层 `max = '18.00'` 而下层仅设 `min = '19.00'`）一律拒绝保存并抛 `400 PRICING_RULE_RANGE_INVALID`。

### 4.3 三重定价上限与区间校验（顺序执行，任一违反拒绝保存）
房间定价或调价保存前，服务端解析有效继承策略并先校 `compareMoney(policy.unitPriceMin, policy.unitPriceMax) <= 0`（防倒挂，违者 `400 PRICING_RULE_RANGE_INVALID`），随后依次执行三重校验：
1. **首批按房型单价参考区间（闭区间）**：读取有效 `unitPriceMin` / `unitPriceMax`（首批默认 `'16.00'` / `'18.00'` 元/㎡/月），校验 `compareMoney(unitPrice, unitPriceMin) >= 0 && compareMoney(unitPrice, unitPriceMax) <= 0`。边界：`16.00`、`18.00` 通过；`15.99`、`18.01` 拒绝并返回 `400 PRICING_UNIT_PRICE_OUT_OF_RANGE`。
2. **单价不高于公示单价**：若有效 `publicUnitPrice !== null`，校验 `compareMoney(unitPrice, publicUnitPrice) <= 0`（等于通过，大于拒绝返回 `400 PRICING_EXCEEDS_PUBLIC_UNIT_PRICE`）。若 `publicUnitPrice === null`（拍板项 P-3 待采集），数据库存 `NULL`、前端显式标「待采集」，跳过本项数值比较并在响应 `pendingCollectionFields` 列出 `'publicUnitPrice'`（未采集是否阻断正式挂牌见 `TBD-PRICE-02`）。
3. **精装保租房 ≤ 市场评估租金 `80%` 上限**：直接消费 `RQ-002` `Room.isFurnishedDecoration`（对应 `#10` `is精装`）；若 `isFurnishedDecoration === true` 且有效 `assessedRent !== null`，按 `maxAllowedRent = mulRate(assessedRent, refinedRentCapRatio)`（默认比率 `'0.8000'`，`Decimal(14,4)`，`ROUND_HALF_UP`）计算上限，校验 `compareMoney(monthlyRent, maxAllowedRent) <= 0`。
   - 算例：`assessedRent = '1500.00'`、`ratio = '0.8000'` → `maxAllowedRent = '1200.00'`；月租 `'1200.00'` 通过，`'1200.01'` 拒绝返回 `400 PRICING_EXCEEDS_REFINED_CAP`（附 `monthlyRent`、`assessedRent`、`refinedRentCapRatio`、`maxAllowedRent`）。
   - 舍入边界：`assessedRent = '1500.03'` → `1200.024 → '1200.02'`；`'1500.07'` → `1200.056 → '1200.06'`。
   - 若 `assessedRent === null`（拍板项 P-3 待采集），数据库存 `NULL`、前端显式标「待采集」，不以占位值参与运算并在 `pendingCollectionFields` 列出 `'assessedRent'`；若 `isFurnishedDecoration === false` 暂不触发精装 80% 上限（非精装口径见 `TBD-PRICE-06`）。超上限当前按 `#10` **强拦截拒绝保存**（是否开放特批审批流归入 `TBD-PRICE-03`）。
- **多违规确定性优先级**：只读试算接口返回全部 `violations[]` 供界面一次性提示；写接口按固定优先级「① 面积/单价合法性 → ② 有效策略区间倒挂（`PRICING_RULE_RANGE_INVALID`）→ ③ 单价区间 → ④ 公示单价上限 → ⑤ 精装 80% 上限」取首个错误码抛出 `DomainHttpException(400, code, message, violations)`，保证同一非法输入错误码唯一确定。

### 4.4 同价约束、续租租金不变与在租锁价
- **单位整租与个人租同价（`#10`、`#76`）**：同一房间的有效 `unitPrice` 与 `monthlyRent` 仅由房源与三级规则决定，与承租类型（`INDIVIDUAL` 个人租 / `ENTERPRISE` 单位整租）无关；报价预览、签约与单位汇总账单读取同一房间月租，禁止按承租主体设差异价。
- **续租租金不变（`#10`、`#64`、`#70`）**：续租解析入口 `resolveRenewalPricing` 将 `newMonthlyRent` 与 `newUnitPrice` 均设计为**可选**（改造参考仓库强制传 `newRentPrice` 的行为）。两者均省略，或传入值分别与原合同值相等（`newMonthlyRent` 满足 `compareMoney(newMonthlyRent, originalMonthlyRent) === 0`，且若传入 `newUnitPrice` 则须 `originalUnitPrice !== null && compareMoney(newUnitPrice, originalUnitPrice) === 0`）时，沿用原合同锁定月租与单价快照，不受房间目录价或项目规则后续调整影响；在 `TBD-PRICE-04` 拍板前，只要传入 `newMonthlyRent` 与原月租不等，或传入 `newUnitPrice` 与原单价不等（含 `originalUnitPrice === null` 时传入 `newUnitPrice`），一律返回 `400 RENEWAL_RENT_CHANGE_NOT_ALLOWED`。
- **配完准入与在租锁价（对齐 `RQ-002` §4.3、`room-actions.ts`、`#57`、`#61`）**：房间家具家电未配完（`Room.readiness === false`，对应 M0 原型 `furnishingCompleted`）拒绝定价放盘（`409 ROOM_NOT_READY`，与 `RQ-002` §6.4 精确一致，附缺项数）；房间处于 `OCCUPIED` / `#61` 退租中等合同占用态、`pricingStatus === 'LOCKED_BY_CONTRACT'` 或存在未终止合同时，一律拒绝改价（`409 ROOM_RENT_LOCKED_BY_CONTRACT`），且修改上层 `PROJECT`/`BUILDING` 规则绝不回溯改动在租合同月租。

### 4.5 账期适用性、时区与统一时钟
- 本模块产出确定性 `monthlyRent` 供下游账期引擎（每 3 个月一期、第 2 期起提前 15 天交、不满一月按一月算）消费，自身不做账期切分或逾期计算。
- 定价生效与审计时间戳一律由 `ClockPort`（`packages/domain-rules/src/clock.ts`）注入，PostgreSQL `timestamptz` 按 **UTC** 存储，按业务时区 **`Asia/Shanghai`** 展示与按日过滤；严禁直接调用 `new Date()`/`Date.now()`，测试固定业务时钟 **`2026-12-08`**。

## 5. 数据模型与状态机

### 5.1 核心数据表（Prisma + PostgreSQL，严格三级维度）
遵循 `apps/api/prisma/schema.prisma` 红线：金额/面积 `@db.Decimal(14,2)`，比率 `@db.Decimal(14,4)`，可并发写表带 `version Int @default(0)`，绝无门店/城市/租户列；幂等记录复用 `#83` 统一幂等表，审计复用 `P-03` `audit_logs`：

| 模型 / 表名 | 核心字段与索引约束 | 用途与红线 |
|---|---|---|
| `PricingRule` (`pricing_rules`) | `id` (UUID PK), `projectId` (UUID FK), `scopeType` (`ScopeTier`), `scopeId` (UUID), `ruleKey` (`String`, 默认 `'rent_price_cap'`), `layoutScopeKey` (`'ALL' \| 'TWO_BEDROOM' \| 'THREE_BEDROOM'`), `unitPriceMin` (`Decimal(14,2)?`), `unitPriceMax` (`Decimal(14,2)?`), `publicUnitPrice` (`Decimal(14,2)?`), `assessedRent` (`Decimal(14,2)?`), `refinedRentCapRatio` (`Decimal(14,4)?`), `version` (`Int @default(0)`), `updatedBy` (UUID), `createdAt`, `updatedAt`; `@@unique([projectId, scopeType, scopeId, ruleKey, layoutScopeKey])`, `@@index([projectId, ruleKey])` | 三级定价规则表；用非空 `layoutScopeKey` 避免 PG `NULL` 唯一索引失效；DB `CHECK` 约束各非空金额 `> 0`、同行非空时 `unitPriceMax >= unitPriceMin`、`0 < refinedRentCapRatio <= 1.0000`（跨层区间不倒挂由事务内合并校验保证）；`publicUnitPrice`/`assessedRent` 未采集为 `NULL` |
| `RoomPricing` (`room_pricings`) | `id` (UUID PK), `roomId` (UUID UNIQUE FK → `Room`), `projectId` (UUID FK → `Project`), `unitPrice` (`Decimal(14,2)?`), `monthlyRent` (`Decimal(14,2)?`), `appliedPublicUnitPrice` (`Decimal(14,2)?`), `appliedAssessedRent` (`Decimal(14,2)?`), `appliedRefinedCapRatio` (`Decimal(14,4)?`), `pricingStatus` (`RoomPricingStatus`, 默认 `UNPRICED`), `version` (`Int @default(0)`), `pricedBy` (`UUID?`), `pricedAt` (`timestamptz?`), `updatedAt` (`timestamptz`); `@@index([projectId, pricingStatus])` | 房间 1:1 定价主表（独立增量迁移，与 `RQ-002` `rooms` 解耦可单独回滚；直接关联消费 `Room.areaSqm`/`isFurnishedDecoration`/`readiness`，不冗余复制；对外 `Room` 投影透出 `monthlyRent` 对齐 `X-3-6` §5.1）；DB `CHECK` 约束 `unitPrice > 0`、`monthlyRent > 0` |

### 5.2 并发写事务模式与 CAS 语义（对齐 `#83` 与 `P-03`）
- **Upsert `expectedVersion` 语义**：首次创建某维度 `PricingRule` 或房间尚未初始化 `RoomPricing` 时，请求传 `expectedVersion: null`（新建后 `version = 0`；若行已存在则抛 `409 VERSION_CONFLICT`）；对既有记录更新必须传当前整数 `expectedVersion`，成功更新后 `version += 1`，不匹配抛 `409 VERSION_CONFLICT`。
- **三级规则写事务**：单事务内依次执行 `SELECT pg_advisory_xact_lock(hashtext('pricing_rule_project'), hashtext($projectId))`（按项目级串行化规则编辑，防止并发改上下层区间造成跨层倒挂）→ 校验 `Idempotency-Key`（同键同载荷直接重放，同键异载荷抛 `409 IDEMPOTENCY_KEY_CONFLICT`）→ 校验 `scopeId` 归属 `projectId`（缺失或跨项目按 §3.3 分流 `403`/`404`）及 `expectedVersion` CAS → 合并校验本层及受影响下级有效区间 `unitPriceMin <= unitPriceMax`（倒挂抛 `400 PRICING_RULE_RANGE_INVALID`）→ 落库 `PricingRule` → 同事务调用 `AuditLogWriter.record(tx, ...)`（`actionCode = 'pricing:unit_price_update'`）→ 写幂等记录 → 提交。
- **房间定价写事务**：单事务内先获取 `SELECT pg_advisory_xact_lock(hashtext('room'), hashtext($roomId))`（与 `#67` 签约共锁同一 `('room', roomId)` 键，彻底杜绝并发改价与签约竞态）→ 校验 `Idempotency-Key` → 锁内复验：① `room.projectId` 合法；② `room.status` 仅允许 `UNCLEARED` / `AVAILABLE`（拒绝 `OCCUPIED`、`退租中` 等合同占用态）、`roomPricing?.pricingStatus !== 'LOCKED_BY_CONTRACT'` 且数据库无该房间未终止的有效合同（任一不满足抛 `409 ROOM_RENT_LOCKED_BY_CONTRACT`）；③ `room.readiness === true`（未配完抛 `409 ROOM_NOT_READY`）；④ `RoomPricing` `expectedVersion` CAS → 解析有效规则并执行 §4.3 区间与三重上限校验 → 写入 `unitPrice`/`monthlyRent`/上限快照 → 首次定价时通过 `RQ-004-1` 状态机事件推进房态 `UNCLEARED -> AVAILABLE` → 同事务调用 `AuditLogWriter.record(tx, ...)`（`actionCode = 'pricing:room_rent_update'`）→ 写幂等记录 → 提交；任一步骤失败（含审计失败）整体回滚。

### 5.3 房间定价状态机（`RoomPricingStatus`）
- `UNPRICED` →（`Room.readiness === true` + 单价通过三重校验）→ `PRICED`（同时触发 `RQ-004-1` 房态 `UNCLEARED -> AVAILABLE`）。
- `PRICED` →（房间仍为空置 `AVAILABLE` 且无未终止合同，人工调价通过三重校验）→ `PRICED`（更新 `unitPrice`/`monthlyRent`、`version += 1` 并审计金额差）。
- `PRICED` →（`#67` 签约生效 / 房态转 `OCCUPIED`）→ `LOCKED_BY_CONTRACT`（合同锁定，在租及退租中全程禁止改价，违者 `409 ROOM_RENT_LOCKED_BY_CONTRACT`）。
- `LOCKED_BY_CONTRACT` →（`#18`/`#61` 退租完结且合同终止、房态回到 `AVAILABLE`）→ `PRICED`（解除合同锁定，保留上次挂牌价并允许重新调价；见 `TBD-PRICE-08`）。

## 6. 接口契约

### 6.1 统一响应包、金额传输与幂等约定
- 全部 HTTP 接口复用冻结文件 `apps/api/src/common/http-envelope.ts`（`{ success: true, data, meta }` / `{ success: false, error: { code, message, details? }, meta }`），业务与权限拒绝一律显式抛 `DomainHttpException`。
- 所有金额、面积、单价与比率在 JSON 请求/响应中**一律为十进制字符串**（如 `"16.00"`、`"1200.00"`、`"0.8000"`），Zod 拒绝 JSON `number` 以杜绝浮点误差。
- 全部定价写接口强制校验 `Idempotency-Key` 请求头（`>= 16` 字符）并标注 `P-03` `@RequireAudit(...)`；命中同键同载荷幂等重放时直接返回首次缓存响应，不重复写库、不重复追加 `AuditLog`（兼容 `P-03` 幂等重放豁免语义）；只读查询与预览接口无写入，不要求幂等键。

### 6.2 HTTP 接口清单

| 方法与路径 | 鉴权与前置要求 | 请求体 / 查询参数（Zod 校验） | 成功状态码与响应 `data` |
|---|---|---|---|
| `GET /api/v1/projects/:projectId/pricing-rules` | `SharedStaffAndEntrustAuthGuard` + `room:read` + `ProjectScopeGuard` | `scopeType?`, `scopeId?`, `layoutScopeKey?` | `200`: 三级规则列表（含 `version`、`pendingCollectionFields`） |
| `PUT /api/v1/projects/:projectId/pricing-rules` | `SharedStaffAndEntrustAuthGuard` + `pricing:write` + `ProjectScopeGuard` + `Idempotency-Key >= 16` + `@RequireAudit('pricing:unit_price_update')` | `{ scopeType, scopeId, layoutScopeKey?, unitPriceMin?: string \| null, unitPriceMax?: string \| null, publicUnitPrice?: string \| null, assessedRent?: string \| null, refinedRentCapRatio?: string \| null, expectedVersion: number \| null, reason }` | `200`: 更新后的 `PricingRule` 与最新 `version` |
| `GET /api/v1/rooms/:roomId/pricing` | `SharedStaffAndEntrustAuthGuard` + `room:read` + `ProjectScopeGuard` | `leaseMode?: 'INDIVIDUAL' \| 'ENTERPRISE'` | `200`: `RoomPricingDetail`（`areaSqm`, `areaPending`, `isFurnishedDecoration`, `readiness`, `unitPrice`, `monthlyRent`, `pricingStatus`, `effectivePolicy`, `keySources`, `pendingCollectionFields`, `version`） |
| `POST /api/v1/rooms/:roomId/pricing/preview` | `SharedStaffAndEntrustAuthGuard` + `room:read` + `ProjectScopeGuard` + `@HttpCode(200)` | `{ unitPrice: string, leaseMode?: 'INDIVIDUAL' \| 'ENTERPRISE' }` | `200`: `{ areaSqm, unitPrice, monthlyRent, maxAllowedRent, passed, violations[], pendingCollectionFields }`（只读试算，零写入） |
| `PUT /api/v1/rooms/:roomId/pricing` | `SharedStaffAndEntrustAuthGuard` + `pricing:write` + `ProjectScopeGuard` + `Idempotency-Key >= 16` + `@RequireAudit('pricing:room_rent_update')` | `{ unitPrice: string, expectedVersion: number \| null, reason: string }` | `200`: 更新后的 `RoomPricingDetail` 与最新 `version` |

### 6.3 领域规则与 `P-03` 审计契约
```ts
export type LeaseMode = 'INDIVIDUAL' | 'ENTERPRISE';
export type LayoutScopeKey = 'ALL' | 'TWO_BEDROOM' | 'THREE_BEDROOM';
export type PendingPricingField = 'publicUnitPrice' | 'assessedRent';

export interface EffectivePricingPolicy {
  unitPriceMin: string;               // Decimal(14,2)，首批默认 '16.00'
  unitPriceMax: string;               // Decimal(14,2)，首批默认 '18.00'
  publicUnitPrice: string | null;     // Decimal(14,2) | null（待采集）
  assessedRent: string | null;        // Decimal(14,2) | null（待采集）
  refinedRentCapRatio: string;        // Decimal(14,4)，默认 '0.8000'
  sourceScope: 'PROJECT' | 'BUILDING' | 'ROOM';
  keySources: Record<string, 'PROJECT' | 'BUILDING' | 'ROOM'>;
}

export interface PricingViolation {
  code:
    | 'PRICING_AREA_REQUIRED' | 'PRICING_UNIT_PRICE_INVALID'
    | 'PRICING_RULE_RANGE_INVALID' | 'PRICING_UNIT_PRICE_OUT_OF_RANGE'
    | 'PRICING_EXCEEDS_PUBLIC_UNIT_PRICE' | 'PRICING_EXCEEDS_REFINED_CAP';
  message: string;
  actual: string;
  limit: string;
}

export function calculateMonthlyRent(areaSqm: string, unitPrice: string): string;
export function validateRoomPricing(input: {
  areaSqm: string; unitPrice: string; isFurnishedDecoration: boolean;
  policy: EffectivePricingPolicy; leaseMode?: LeaseMode;
}): {
  monthlyRent: string; maxAllowedRent: string | null; passed: boolean;
  violations: PricingViolation[]; pendingCollectionFields: PendingPricingField[];
};
export function resolveRenewalPricing(input: {
  originalMonthlyRent: string; originalUnitPrice: string | null;
  newMonthlyRent?: string; newUnitPrice?: string;
}): { monthlyRent: string; unitPrice: string | null; inherited: true };
```
- **对接 `P-03`（`docs/specs/P-03-audit-log.md` §4.1/§6.1/§6.2）**：
  - `pricing:room_rent_update`：`resourceType = 'ROOM'`、`resourceId = room.id`、`roomId = room.id`、`projectId = room.projectId`；`money` 必填 `{ amountBefore: prevMonthlyRent ?? '0.00', amountAfter: nextMonthlyRent }`，由 `AuditLogWriter.record(tx, event)` 计算带符号 `deltaAmount`（如首次定价 `'0.00' -> '1200.00'` 得 `'1200.00'`，降价 `'1350.00' -> '1200.00'` 得 `'-150.00'`）。
  - `pricing:unit_price_update`：`resourceType = 'PRICING_RULE'`、`resourceId = rule.id`、`roomId = scopeType === 'ROOM' ? scopeId : null`、`projectId` 必填；`money` 必填且须满足 `P-03` `AuditMoneyChange` 非空 `DecimalInput` 约束：按确定优先级取主变动金额标（`publicUnitPrice` → `assessedRent` → `unitPriceMax` → `unitPriceMin`），若改前或改后为 `NULL`（如待采集首次录入或传 `null` 清空覆写恢复继承），统一以 `?? '0.00'` 传入 `amountBefore`/`amountAfter`（避免触发 `P-03` `400 AUDIT_PAYLOAD_INVALID`），同时将真实 `null`/新值完整记入 `beforeSnapshot`/`afterSnapshot`；仅改比率无金额变动传 `{ amountBefore: '0.00', amountAfter: '0.00' }`。两类事件均传入 `requestId`、`idempotencyKey`、`outcome: 'SUCCESS'`、`reason`，不含任何 PII 明文或自写掩码。

### 6.4 统一错误码表

| HTTP 状态码 | `error.code` | 触发场景 |
|---|---|---|
| `401` | `AUTH_UNAUTHORIZED` / `AUTH_TOKEN_EXPIRED` / `AUTH_SESSION_REVOKED` | 复用 `P-01` 认证失效错误码（含 `TENANT` 外部令牌误入） |
| `403` | `AUTH_FORBIDDEN` | 无权操作、`ASSIGNED_PROJECTS` 跨项目探测（含 `EXISTING` 与 `MISSING` 目标，严禁返 `404`）、`scopeId` 跨项目伪造、`CLIENT_READONLY` 写操作 |
| `404` | `ROOM_NOT_FOUND` / `BUILDING_NOT_FOUND` | 仅限 `ALL_PROJECTS` 主体，或已通过 `:projectId` 范围鉴权确认授权项目内目标 `roomId`/`scopeId` 不存在时返回 |
| `400` | `IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_TOO_SHORT` | 写接口缺失 `Idempotency-Key` 或长度 `< 16` 字符 |
| `400` | `PRICING_AREA_REQUIRED` / `PRICING_UNIT_PRICE_INVALID` | 房间面积缺失/`<= 0`、单价非正/超 2 位小数或传 JSON 浮点 |
| `400` | `PRICING_RULE_RANGE_INVALID` | 合并后有效区间倒挂（`unitPriceMin > unitPriceMax`），拒绝保存规则或定价 |
| `400` | `PRICING_UNIT_PRICE_OUT_OF_RANGE` | 单价超出有效区间 `[unitPriceMin, unitPriceMax]`（首批默认 `16.00 ~ 18.00`） |
| `400` | `PRICING_EXCEEDS_PUBLIC_UNIT_PRICE` | 单价大于已采集的有效 `publicUnitPrice` |
| `400` | `PRICING_EXCEEDS_REFINED_CAP` | 精装房间月租大于 `mulRate(assessedRent, refinedRentCapRatio)` |
| `400` | `RENEWAL_RENT_CHANGE_NOT_ALLOWED` | 续租传入与原合同不等的 `newMonthlyRent` 或 `newUnitPrice`（见 `TBD-PRICE-04`） |
| `409` | `ROOM_NOT_READY` / `ROOM_RENT_LOCKED_BY_CONTRACT` | 家具家电未配完不可定价招租（对齐 `RQ-002` §6.4）/ 房间在租、退租中、锁定态或存在未终止合同不可改价 |
| `409` | `VERSION_CONFLICT` / `IDEMPOTENCY_KEY_CONFLICT` | `expectedVersion` CAS 冲突（对齐 `#83`）/ 同幂等键载荷不一致 |

## 7. 验收标准

以下条款在固定业务时钟 `2026-12-08`（`Asia/Shanghai`）、PostgreSQL 16 真库及「测试-勿用」前缀假数据下验证：

- [ ] **AC-01 面积 × 单价与 Decimal 舍入（`#10`、`#81`）**：`75.00 × 16.00 = 1200.00`、`75.00 × 18.00 = 1350.00`；舍入边界 `75.33 × 16.55 = 1246.71`、`75.01 × 16.50 = 1237.67`（`ROUND_HALF_UP`）；面积/单价 `<= 0` 或传 JSON 浮点拒绝；全链路零浮点运算。
- [ ] **AC-02 首批区间 16.00 ~ 18.00 与防倒挂（`#10`）**：`16.00` 与 `18.00` 通过；`15.99` 与 `18.01` 返回 `400 PRICING_UNIT_PRICE_OUT_OF_RANGE` 且零写入；下层单边覆写或上层收紧导致合并后 `unitPriceMin > unitPriceMax` 时返回 `400 PRICING_RULE_RANGE_INVALID`；显式传 `null` 可清空本层覆写恢复继承。
- [ ] **AC-03 公示单价与精装 80% 上限（`#10`）**：配置 `publicUnitPrice = '17.50'` 时，`17.50` 通过、`17.51` 返回 `400 PRICING_EXCEEDS_PUBLIC_UNIT_PRICE`；`isFurnishedDecoration = true` 且 `assessedRent = '1500.00'`（比率 `'0.8000'`）时，月租 `'1200.00'` 通过、`'1200.01'` 返回 `400 PRICING_EXCEEDS_REFINED_CAP`；两项未采集时落库 `NULL`、返回 `pendingCollectionFields` 且界面显式标「待采集」，不以占位值参与计算。
- [ ] **AC-04 三级规则继承 `PROJECT > BUILDING > ROOM`（`#10`）**：逐叶子键合并准确输出 `effectiveValue`/`sourceScope`/`keySources`，同层指定户型确定性覆写通用兜底，下层未配置列省略不覆盖上层值，不同项目规则完全隔离。
- [ ] **AC-05 单位整租同价与续租租金不变（`#10`、`#64`、`#76`）**：同一房间 `INDIVIDUAL` 与 `ENTERPRISE` 报价与落库月租完全一致；续租省略或回传相等 `newMonthlyRent`/`newUnitPrice` 默认沿用原合同 `1200.00`（即使房间目录价后续调为 `1350.00`）；拍板前显式传不等 `newMonthlyRent` 或 `newUnitPrice`（含 `originalUnitPrice === null` 传非空 `newUnitPrice`）均返回 `400 RENEWAL_RENT_CHANGE_NOT_ALLOWED`。
- [ ] **AC-06 配完准入、合同锁价与并发幂等（`#57`、`#61`、`#83`）**：未配完返回 `409 ROOM_NOT_READY`；在租、退租中、`LOCKED_BY_CONTRACT` 或存在未终止合同时改价返回 `409 ROOM_RENT_LOCKED_BY_CONTRACT`；缺/短幂等键返回 `400`；同幂等键同载荷重放幂等（不重复写审计）、异载荷返回 `409 IDEMPOTENCY_KEY_CONFLICT`；并发调价及调价与签约竞争受 `pg_advisory_xact_lock` + `version` CAS 保护，旧版本返回 `409 VERSION_CONFLICT`。
- [ ] **AC-07 权限隔离、同事务审计与测试基线（`#51`、`#52`、`#84`、`#85`、`#86`）**：`ASSIGNED_PROJECTS` 跨项目探测（存在/不存在目标）与 `scopeId` 跨项目伪造统一返回 `403 AUTH_FORBIDDEN`，授权项目内缺失目标按 §3.3 返回 `404`；`CLIENT_READONLY` 只读 `200`、写操作 `403`；`TENANT` 返回 `401`；`pricing:write` 遵循 `P-01` 矩阵（`PENDING` 禁 `skip`/`todo`）；写操作同事务写 `P-03` 审计含非空 `amountBefore`/`amountAfter`（`NULL` 经 `?? '0.00'` 占位）与带符号 `deltaAmount`，审计失败整事务回滚；属性测试（记录并可复现 `seed`）验证面积/单价单调非减、同价不变性与重算幂等；核心计价与上限模块变异测试分数 ≥ 80%。

| 测试层级 | 建议路径 | 核心覆盖点 |
|---|---|---|
| 单元与属性测试 | `packages/domain-rules/test/rent-pricing.spec.ts` | 面积×单价、HALF_UP 舍入、16–18/防倒挂/公示/80% 边界、三级与户型继承、同价与续租双字段解析、单调/幂等属性测试（含 `seed`） |
| 真 PG 集成测试 | `apps/api/test/pricing/rent-pricing.integration.spec.ts` | 三级规则 CRUD 与清空继承、房间定价联动房态、在租/退租中锁价、`pg_advisory_xact_lock` + CAS 并发与签约互斥、幂等重放、同事务审计（含 `NULL -> 值`）与回滚、`403`/`404` 分流 |
| 契约测试 | `apps/api/test/pricing/rent-pricing-contract.spec.ts` | Zod 字符串金额校验、拒绝 JSON number、`pendingCollectionFields`、错误码优先级与统一响应信封 |

## 8. 待确认项

以下未拍板项在负责人确认前保持「待确认」，严禁写成业务硬断言或以 `skip`/`todo` 进入测试：

| 编号 | 待确认项 | 关联 Issue | 确认前兜底约束 |
|---|---|---|---|
| `TBD-PRICE-01` | 改价权限角色归属（4 类内部角色谁持有 `pricing:write`）及是否拆分为「规则配置」与「单间定价」两操作码 | `#10`/`#51` | 对齐 `P-01` `TBD-AUTH-01` 保持 `PENDING`，仅固化 `CLIENT_READONLY` 为 `DENY`，绝不在业务代码硬编码角色 |
| `TBD-PRICE-02` | 各户型/楼栋最终公示单价与市场评估租金数值（拍板项 P-3），以及二者为空（待采集）时是否阻断生产正式挂牌 | `#10`/`#9` | 字段落库 `NULL` 并标「待采集」，校验逻辑照常完备；未采集时不阻断首批 `16.00 ~ 18.00` 区间内测试定价 |
| `TBD-PRICE-03` | 超 80% 评估租金上限或超公示单价上限是绝对强拦截，还是允许走特批审批流（及审批节点角色） | `#10` | 按 `#10` 验收标准默认强拦截拒绝保存，严禁臆造特批审批流 |
| `TBD-PRICE-04` | 续租是否允许在特定场景显式改租金，以及改价后是否重新校验区间与 80% 上限 | `#64`/`#10` | 默认沿用原合同月租且新租金/新单价参数可选；确认前拒绝传入与原合同不等的新值 |
| `TBD-PRICE-05` | 公示单价与定价规则历史版本留存粒度（仅依赖 `P-03` 审计快照 vs 独立生效期版本表 `effectiveFrom/To` 支撑预约调价） | `#10`/`#52` | M1 通过 `PricingRule` 当前态 + `P-03` 不可篡改审计快照完整留痕，不提前建设预约调价版本表 |
| `TBD-PRICE-06` | 非精装房（`isFurnishedDecoration = false`）是否有市场评估租金上限、首批 448 间是否全部默认精装、评估租金采集口径是整房月租还是每㎡评估单价 | `#10`/`#9` | 按 `#10` 仅对 `isFurnishedDecoration = true` 校验 `monthlyRent <= mulRate(assessedRent, '0.8000')`，`assessedRent` 按元/月存储 |
| `TBD-PRICE-07` | 同楼栋同户型单价是否强制统一、下层规则是否禁止放宽上层政策上限、上层收紧规则时对既有已定价空置房的处理方式 | `#10`/`#9` | 规则引擎按 `PROJECT > BUILDING > ROOM` 叶子键合并；上层改规则不静默批量修改存量已定价房间 |
| `TBD-PRICE-08` | 房间面积仍为占位态（`areaPending = true`，拍板项 P-2）时能否正式定价，以及退租回到 `AVAILABLE` 后是否强制重定价格 | `#9`/`#10`/`#61` | `areaSqm > 0` 即按公式计算并在页面保留面积「待采集」徽标；退租解锁保留原挂牌价并允许重调 |

## 9. 影响面与回滚方案

### 9.1 影响面与单 PR 拆分计划
- **上游依赖**：`RQ-002`（`#56`/`#57` 提供三级档案、`Room.areaSqm`、`Room.layoutType`、`Room.isFurnishedDecoration`、`Room.readiness`）、`P-01`（`#51`/`#84`）、`P-03`（`#52`/`#85`）、`X-3-6`（`#53`/`#86` 含 CI PG 16 前置 PR）及 `#81`/`#83`。
- **下游消费**：`RQ-004-1`（`#61` 首次定价联动 `UNCLEARED -> AVAILABLE`）、`RQ-004-4`（`#64` 续租调用 `resolveRenewalPricing`）、`RQ-006`（`#67`/`#70` 签约锁价与共锁 `('room', roomId)`）、`RQ-008`（`#71`/`#76` 账期出账与单位整租汇总消费同价月租）、`apps/web`（`NEXT_PUBLIC_PROTOTYPE_MODE=false` 时 `/rooms/[roomId]` 切为人工录单价 + 实时试算与「待采集」徽标，同步检索并更新 `apps/web` 单测旧选择器）。
- **单 PR 拆分（每 PR ≤ 400 行、迁移/金额/权限/并发不混提）**：
  1. **PR-1（纯文档）**：本 Spec `docs/specs/RQ-003-rent-pricing.md`。
  2. **PR-2（领域规则与属性测试）**：`@sgx/domain-rules` 计价、三重校验、续租解析及单测/属性测试（不改冻结文件 `money.ts`）。
  3. **PR-3（纯数据库迁移）**：`pricing_rules`、`room_pricings` 增量表与 `CHECK`/唯一约束迁移（不改存量表）。
  4. **PR-4（后端 API 与真 PG 集成测试）**：三级规则与房间定价接口、锁/CAS/幂等、同事务 `P-03` 审计与契约/集成测试（依赖 `#53` CI PG 16、`P-01`、`P-03` 与 `RQ-002`）。
  5. **PR-5（前端真实定价接入）**：`/rooms/[roomId]` 与 `/projects` 对接真实定价接口，同步更新前端测试。

### 9.2 回滚方案
- **Spec 文档回滚**：本文件为纯文档增量，直接 `git revert` 零风险回滚，不影响现网与 CI。
- **后端与数据库回滚**：PR-2/4/5 按单个 PR 粒度独立 `git revert`（不触碰冻结路径；涉及只增不减测试目录文件删除须经负责人 `scripts/ci/allowlist.json` 批准）；`pricing_rules` 与 `room_pricings` 为纯增量表，回滚代码后保留空表无副作用，清理通过独立迁移 PR 执行。
- **测试环境回滚**：CloudBase 测试环境将 `NEXT_PUBLIC_PROTOTYPE_MODE` 切回 `true` 或回滚至上一云托管版本，随即执行冒烟验证（`/` 跳转 `/dashboard`、`/dashboard`、`/favicon.ico` 及 `X-Robots-Tag: noindex, nofollow`）。
