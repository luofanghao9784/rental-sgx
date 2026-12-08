# RQ-002 房源档案规格说明

> - 需求编号：`RQ-002`（所属里程碑：`M1 交付（2026-12-15）` | 优先级：`P0`）
> - 关联 Issue：`#9`（父追踪），子项 `#56`（三级档案与 448 间基线）、`#57`（家具家电配置清单与配完准入）、`#58`（宽带缴费与门锁开通/收回登记）、`#59`（空置天数只读投影）、`#60`（累计移交建筑面积台账）；联动决策台账 `#29`、`#30`、`#31`。
> - 底座与跨模块对齐：`P-01`（`docs/specs/P-01-internal-auth-rbac.md`，`#51`/`#84`）、`P-02`（`docs/specs/P-02-file-storage.md`，`#50`）、`P-03`（`docs/specs/P-03-audit-log.md`，`#52`/`#85`）、`X-3-6`（`docs/specs/X-3-6-test-infrastructure.md`，`#53`/`#86`）、`#83`（并发锁与幂等红线）；协同下游 `RQ-003`（`docs/specs/RQ-003-rent-pricing.md`，`#10` 定价）、`RQ-004`（`#11`/`#61`/`#63` 房态与交接单）、`RQ-006`（`#13`/`#67` 签约）、`RQ-008`（`#15`/`#75` 委托方应付结算）、`RQ-011`（`#18`/`#78` 退租损坏赔付）、`RQ-012`（`#19` 委托方只读报表）。
> - 依据：`AGENTS.md`、《时光序新系统-交接文档》§4 / §8 / §10，以及 M0 基线对照 `apps/web/src/prototype/dataset.ts`、`apps/web/src/prototype/room-actions.ts`、`docs/原型走查脚本与验收清单.md`、`packages/domain-rules/src/{rule-inheritance,clock,money,masked-placeholder}.ts`。

## 1. 背景与目标

### 1.1 背景
M0 原型仅在前端内存维护 448 间演示房源与样稿配置，尚无后端真实数据模型、并发锁、审计留痕与权限隔离。时光序保租房项目需要以「项目—楼栋—房间」三级档案为全系统主数据基座，补齐参考体系缺失的五大核心能力：独立楼栋实体、家具家电配完准入硬闸门、房源级宽带缴费方式与门锁动作留痕、按租约推算的空置天数唯一只读投影，以及用于委托方应付结算的累计移交建筑面积台账。

### 1.2 目标
1. **三级档案与 448 间基线（`#56`）**：固化「项目—楼栋—房间」唯一三级层级与 `PROJECT > BUILDING > ROOM` 规则继承顺序，落地 15/16 栋 448 间基线建档（两室一厅 336 / 三室一厅 112），显式排除 E2 栋建档。
2. **家具家电配置与配完准入（`#57`）**：建立房间级配置清单明细与 `Room.readiness`（对应 M0 原型 `furnishingCompleted`）自动推导规则，未配完强制拦截招租/定价放盘/签约，并维护清单版本供下游入住交接单快照与退租赔付引用。
3. **宽带与门锁登记留痕（`#58`）**：落地宽带缴费方式二选一必填及开通/停用/注销留痕，以及智能门锁入住开通密码、退租收回登记与可替换网关端口 `DoorLockGatewayPort`（M1 模拟桩）。
4. **空置天数只读投影（`#59`）**：基于 `ClockPort`（基准 `2026-12-08` / `Asia/Shanghai`）由纯函数实时推算空置天数，严禁落库、拒绝手工改写。
5. **累计移交建筑面积台账（`#60`）**：按批次与日期累计移交建筑面积（首批 `2026-12-31` 移交 `32015.20 ㎡`），与委托协议建筑面积、房间面积之和三字段严格独立，作为 `#75` 委托方应付结算唯一面积基数。

## 2. 范围与非目标

### 2.1 范围内（做）
- **`#56` 三级档案**：项目、楼栋、房间建档与批量导入、下钻查询、可替换默认房间编号策略、委托协议建筑面积与移交日独立字段、出租率双口径只读统计（标注待确认）。
- **`#57` 家具家电配置**：房间级清单逐行维护（现按 `测试-勿用·家具家电清单-样稿` 初始化并显式标「样稿」）、配完状态推导、招租/签约前置准入校验与清单版本号递增。
- **`#58` 宽带与门锁**：宽带缴费方式枚举（`UNIFIED` / `TENANT_SELF`）与开通/停用/注销事件留痕；智能门锁开通密码与收回登记、门锁网关模拟桩与网关失败不落成功态守卫。
- **`#59` 空置天数投影**：`packages/domain-rules/src/vacant-days.ts` 纯函数按房态与租约推算空置天数、查询只读输出与 `PATCH` 拒绝改写守卫。
- **`#60` 移交面积台账**：项目级移交批次登记（事务锁 + CAS 串行化）、累计移交建筑面积维护、台账查询与同事务审计。
- **底座接入**：统一接入 `P-01` 认证/RBAC/项目范围守卫、`P-02` `FileAssetBindingService`（`PROPERTY_ATTACHMENT`，仅存 `fileId`）与 `P-03` `@RequireAudit` / `AuditLogWriter`。

### 2.2 非目标（不做）
- **不做 E2 栋建档**：E2 栋（240 套）本轮建档数为 `0`，仅允许在项目页只读提示，不写入 `buildings`/`rooms` 表（后续建档时机见 §8）。
- **不做智能水表与水费账单**（交接文档 §1.3 明确不做）；不做运营商宽带对接与宽带出账；不做真实通通锁硬件对接与采购。
- **严禁引入不存在的组织维度**：绝不引入门店（`storeId`）、城市（`cityId`）、多租户或公司（`tenantId` / `companyId`）字段及隔离逻辑（M0 原型副标题的城市展示文本不作为组织维度）。
- **不跨界实现下游与底座模块**：不做定价规则/公示单价/市场评估租金与 80% 上限计算校验（归 `RQ-003` `#10` 的 `PricingRule` 与 `RoomPricing`，其直接消费本模块 `Room.areaSqm`/`isFurnishedDecoration`/`readiness`）、不做房态完整生命周期状态机与变更历史回放（归 `RQ-004-1` `#61`）、不做入住交接单深拷贝快照（归 `RQ-004-3` `#63`）、不做退租损坏赔付计算（归 `RQ-011` `#78`）、不做委托方应付金额与付款节奏计算（归 `RQ-008-5` `#75`）、不重复建设 `#50` 文件底座与 `#52` 审计底座、不顺手清理历史 `vacant_days` 旧列（`#59` 标待确认）。
- **不修改冻结路径**：`http-envelope.ts`、`prisma.service.ts`、`money.ts`、`masked-placeholder.ts`、`scripts/ci/**`、`.github/**`、eslint 配置、`**/vitest*.config.*`。

## 3. 角色与权限矩阵

### 3.1 主体枚举、跨主体边界与角色待确认约束（对齐 `P-01`）
- 内部角色 100% 复用 `P-01` §3.1：`InternalRoleCode = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER'`；外部主体 `CLIENT_READONLY`（委托方只读）、`TENANT`（租客）归 `#22`；主体类型 `ActorType = 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT' | 'SYSTEM'`。
- **关于 `#56`/`#57`/`#58` 提及的「管理员（`ADMIN`）」与「物业负责人（`PROPERTY`）」**：依据 `P-01` `TBD-AUTH-03`，该两类角色是否独立新增尚未拍板（列 §8 `TBD-RQ002-09`）。确认前严禁擅自扩充 `InternalRoleCode` 枚举或硬编码角色判断；已拍板禁止项（财务写、委托方写、租客越权）严格落 `DENY`，待定归属维持 `PENDING`。
- **认证 Guard 与跨主体隔离（对齐 `P-01` §3.1/§6.4、`RQ-003` §3.1 与 `#22`）**：
  - 写接口挂载 `SharedStaffAndEntrustAuthGuard`（在 `P-01` `InternalAuthGuard` 基础上按 `#22` 共享规范识别 `INTERNAL_STAFF` 与 `CLIENT_READONLY`，拒绝 `TENANT` 外部令牌返 `401 AUTH_UNAUTHORIZED`）`-> RbacPermissionGuard`（对 `CLIENT_READONLY` 写操作抛 `403 AUTH_FORBIDDEN`，零写入）`-> ProjectScopeGuard`。其中顶层建项目 `POST /api/v1/projects` 无既有 `:projectId`，强校验 `actor.projectScope.mode === 'ALL_PROJECTS'` 且持全局操作码 `project:create`（`ASSIGNED_PROJECTS` 一律返 `403 AUTH_FORBIDDEN`、零写入）。
  - 共享只读接口挂载 `#22` `SharedPropertyReadAuthGuard`（识别 `INTERNAL_STAFF`、`CLIENT_READONLY` 与 `TENANT`，未登录/失效令牌返 `401 AUTH_UNAUTHORIZED`）`-> RbacPermissionGuard -> ProjectScopeGuard`：`CLIENT_READONLY` 仅限 `VIEW`；`TENANT` **仅允许访问本人有效合同关联的 `GET /api/v1/rooms/:roomId`**（含只读空置天数），访问他人房间、项目详情（`GET /projects/:projectId`）、房间列表（`GET /projects/:projectId/rooms`）、配完预检（`GET /rooms/:roomId/readiness`）及移交台账（`GET /projects/:projectId/handover-batches`）均统一返回 `403 AUTH_FORBIDDEN`（满足 `#59`/`#60`）。
- **服务端归属反查、路径一致性与防存在性泄露（`#84`）**：对任意 `buildingId` / `roomId` / `batchId` / `fileId`，服务端必须沿 `ROOM -> BUILDING -> PROJECT` 反查数据库真实 `projectId` 并校验其与路径 `:projectId` 一致（如 `POST /projects/:projectId/rooms` 须校验 `building.projectId === :projectId`）且落于 `actor.projectScope` 内；跨项目读写（含探测 `EXISTING` 与 `MISSING` 目标）统一抛出 `DomainHttpException(403, 'AUTH_FORBIDDEN', ...)`，**严禁返回 `404` 泄露存在性**，零写入。

### 3.2 角色 × 操作权限矩阵（对齐 `P-01` §3.3 单一数据源）
单元格严格限定为 `允许`（`ALLOW`）/ `拒绝`（`DENY`）/ `待确认`（`PENDING`），由 `X-3-6` 参数化 runner 驱动验证（`PENDING` 严禁生成 `skip`/`todo`）：

| 业务能力与子 Issue | 对齐操作码 | `LEASING` 租赁负责人 | `FINANCE` 财务 | `BUSINESS_MANAGER` 业务经理 | `REGIONAL_MANAGER` 分管/区域经理 | `CLIENT_READONLY` 委托方只读 | `TENANT` 租客（`#22`） | 依据与越权要点 |
|---|---|---|---|---|---|---|---|---|
| 项目/列表/清单/预检/台账只读（`#56`/`#57`/`#60`） | `room:read` | 允许 | 允许 | 待确认 | 待确认 | 允许（只读） | 拒绝（`403`） | `P-01` §3.3、`#56`/`#57`/`#60` |
| 单间详情与空置天数只读投影（`#59`） | `room:read` | 允许 | 允许 | 待确认 | 待确认 | 允许（只读） | 仅本人有效合同房允许，余 `403` | `#59` AC-1；跨项目 `403` |
| 新建顶层项目（`#56`，全局范围） | `project:create` | 待确认 | 拒绝 | 待确认 | 待确认 | 拒绝 | 拒绝 | `requiresProjectScope: false` + 强制 `ALL_PROJECTS`（`ASSIGNED_PROJECTS` 返 `403`）；归属见 `TBD-RQ002-09` |
| 建楼栋/房间与 448 间导入（`#56`） | `room:write` | 允许 | 拒绝 | 待确认 | 待确认 | 拒绝 | 拒绝 | `#56` AC-1（`ADMIN` 待确认）；财务写 `403` |
| 家具家电清单维护与配完确认（`#57`） | `room:write` | 允许 | 拒绝 | 待确认 | 待确认 | 拒绝 | 拒绝 | `#57` AC-1/2（`PROPERTY` 待确认） |
| 宽带缴费方式与状态登记（`#58`） | `room:write` | 允许 | 拒绝 | 待确认 | 待确认 | 拒绝 | 拒绝 | `#58` AC-1（`PROPERTY` 待确认） |
| 智能门锁开通 / 收回登记（`#58`） | `room:lock_manage` | 待确认 | 拒绝 | 待确认 | 待确认 | 拒绝 | 拒绝 | `#58` AC-2 归物业负责人（`TBD-AUTH-03` 未定前内部待确认，财务/外部恒 `403`） |
| 累计移交建筑面积批次登记（`#60`） | `room:write` | 允许 | 拒绝 | 待确认 | 待确认 | 拒绝 | 拒绝 | `#60` AC-1；财务/委托方仅读，租客读写 `403` |

- **幂等与字段脱敏红线**：全部写接口强制要求请求头 `Idempotency-Key >= 16` 字符（缺失/过短返回 `400 IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_TOO_SHORT`，零写入）。房源详情关联展示当前承租人时，姓名/手机号/证件号统一经 `@sgx/domain-rules/masking` 脱敏，写回经 `masked-placeholder.ts` 拦截；门锁密码属高敏凭证，严禁在列表、异常响应或审计快照中输出明文。

## 4. 业务规则（金额、账期、时区、舍入、边界日期）

### 4.1 金额、面积、比率精度与时区时钟
- **精度与舍入**：全部面积（委托协议建筑面积、单间面积、移交批次面积、累计移交面积）与金额字段（家具家电可选参考价值、项目首批参考单价上下限、项目电价占位）全程经 `@sgx/domain-rules/money` 处理，统一 **`Decimal(14,2)`** 与 **`ROUND_HALF_UP`**（`addMoney`/`subMoney`/`toMoneyStr`/`compareMoney`）；比率字段（出租率、目标差值）统一 **`Decimal(14,4)`** 与 **`ROUND_HALF_UP`**（`toRateStr`），全链路严禁浮点运算。
- **账期边界适用性**：本模块不执行租赁账期切分、逾期违约金或委托方应付金额计算；向 `RQ-003` 提供 `Room.areaSqm`/`areaPending`/`layoutType`/`isFurnishedDecoration`/`readiness` 及项目可选参考区间回退，向 `RQ-004`/`RQ-006` 提供可租准入状态，向 `RQ-008`（`#75`）提供累计移交建筑面积基数。
- **业务时区与统一时钟**：所有自然日（`handoverDate`、退租生效日、查询参数 `today`）严格按 **`Asia/Shanghai`**（UTC+8）自然日处理并经 `parseIsoDateStrict` 校验；操作时间戳按 UTC 存 PostgreSQL `timestamptz`、按 `Asia/Shanghai` 展示。代码禁止裸调 `new Date()`/`Date.now()`，统一注入 `X-3-6` `ClockPort`（固定测试基准日 **`2026-12-08`**）。

### 4.2 三级档案层级、规则继承与 448 间基线（`#56`）
- **三级层级与继承**：唯一组织维度为 `PROJECT` → `BUILDING` → `ROOM`；规则继承复用 `packages/domain-rules/src/rule-inheritance.ts` 的 `resolveEffectiveRules`（顺序 `PROJECT > BUILDING > ROOM`，按叶子键合并并记录 `keySources`）。
- **首批 448 间基线**：项目建档 `15 栋`、`16 栋` 共 `2` 栋，每栋 `28` 层（`floor: 1..28`）× 每层 `8` 间（`unitNo: 1..8`）= `448` 间（单栋 `224` 间）。每层序号 `1..6` 为两室一厅（`TWO_BEDROOM`，共 `336` 间）、`7..8` 为三室一厅（`THREE_BEDROOM`，共 `112` 间）。`E2 栋`（240 套）本轮建档数恒为 `0`。
- **默认房间编号策略（待确认，P-1）**：创建房间未传编号时，经可替换策略 `RoomNumberGenerator` 生成 `buildingCode-pad2(floor)-pad2(unitNo)`（如 `15-01-04`、`16-28-08`）。编号落库后不可修改，手工改写返回 `409 ROOM_NUMBER_IMMUTABLE`；同项目重复楼栋编号返回 `409 BUILDING_CODE_DUPLICATED`，重复房间编号返回 `409 ROOM_NUMBER_DUPLICATED`。
- **单间面积占位（待确认，P-2）**：`areaSqm` 存 `Decimal(14,2)`，真实面积未采集前必须标记 `areaPending = true`（M0 占位 65.00/90.00/75.00 ㎡不得当成真实面积口径），页面显式标「待采集」。
- **放盘参数、出租率双口径与零分母兜底（决策 `#29` / `#30`）**：项目级 `firstBatchReleaseCount` 留可配置参数不写死；`firstBatchPriceLow`/`High` 如同时填写须满足 `0 < low <= high`；`occupancyTarget`（`Decimal(14,4)?`）留空展示「待设定」，目标差值计算逻辑就绪不报错；出租率分母口径未拍板，统计投影同时输出双口径并标 `denominatorPending: true`——口径 A：`occupied / readyRooms`（演示基线 `96/120 = 0.8000`，即 `80.00%`），口径 B：`occupied / totalRooms`（演示基线 `96/448 = 0.2143`，即 `21.43%`）。**零分母兜底**：当 `readyRooms === 0` 或 `totalRooms === 0`（如新建空项目或刚导入 448 间尚未配完）时，对应比率与目标差值均返回 `null`（绝不执行除零、绝不产出 `NaN`）。

### 4.3 家具家电配置清单与配完准入（`#57`、决策 `#31`）
- **配完准入派生与空清单优先级**：`Room.readiness`（对应 M0 原型 `furnishingCompleted`）恒满足 `readiness === (items.length > 0 && items.every(i => i.status === 'CONFIGURED'))`。校验优先级固定：**① `items.length === 0`（含 `PUT /furniture-items` 提交空数组或空清单房间触发配完/招租/定价/签约校验）优先返回 `400 FURNITURE_LIST_EMPTY`**；**② `items.length > 0 && missingCount >= 1` 触发招租、定价放盘（与 `RQ-003` §4.4 1:1 统一）或签约（协同 `RQ-006`）返回 `409 ROOM_NOT_READY`**，错误文案含缺项数（如「家具家电未配完（还差 3 项），不可招租」），前端入口同步置灰。
- **配完回退与房态同事务联动**：全部标记已配后 `Room.readiness` 立即置为 `true`；空置房间（含已定价的 `AVAILABLE` 房）若新增未配项或取消勾选导致 `readiness: true -> false`，必须在同一 `('room', roomId)` 锁事务内联动 `RQ-004-1`（`#61`）将房态由 `AVAILABLE` 回退为 `UNCLEARED`（同事务追加 `room:status_change` 审计，保留 `RQ-003` `RoomPricing` 已定价数据待重新配完后恢复，对齐 `room-actions.ts` L32），杜绝「显示可租却拒签约」状态撕裂。
- **明细与版本保护**：每行含 `name`（同房间 trim 后唯一，重复返 `409 FURNITURE_ITEM_DUPLICATED`）、`category`（`FURNITURE` / `APPLIANCE`）、`quantity`（整数 `>= 1`，`<= 0` 或非整数返 `400 FURNITURE_QUANTITY_INVALID`）、`brandModel?`、`status`（`PENDING` / `CONFIGURED`）、`referenceValue?`（`Decimal(14,2)` 非负）。每次修改递增 `Room.furnitureVersion` 并同事务写 `P-03` 审计（`room:furniture_update`）；处于 `OCCUPIED`、`CHECKING_OUT` 或存在未终止有效合同的房间禁止常规整备入口修改清单（返 `409 ROOM_OCCUPIED_FURNITURE_LOCKED`），确保 `#63` 交接单深拷贝快照与 `#78` 退租赔付基准稳定。
- **样稿约束**：正式配置清单与设施设备清单表交付前（`#31` G-024），使用 `测试-勿用·家具家电清单-样稿`（两室 15 项 / 三室 18 项，`isDraftSample = true`）并由 UI 显式标「样稿」，正式清单到位后替换重录。

### 4.4 宽带缴费方式与智能门锁登记（`#58`）
- **宽带规则**：缴费方式枚举仅允许 `UNIFIED`（统一缴费）/ `TENANT_SELF`（租户自缴），开通前二选一必填，缺失返 `400 BROADBAND_PAYMENT_METHOD_REQUIRED`；已开通状态重复开通返 `409 BROADBAND_ALREADY_ACTIVE`；其余非法状态转换（如 `NOT_OPENED` 执行 `SUSPEND`/`CANCEL`、`SUSPENDED` 重复 `SUSPEND`、`CANCELLED` 重复 `CANCEL`）统一返 `409 BROADBAND_STATUS_TRANSITION_INVALID`。合法动作均写 `RoomBroadbandEvent`（操作人、时间）并同事务写 `P-03` 审计（`room:broadband_update`）。
- **门锁规则**：入住「开通密码」（`room:lock_grant`）与退租「收回」（`room:lock_revoke`）经 `DoorLockGatewayPort` 执行（M1 由可注入模拟桩实现）。已 `ACTIVE` 状态下以新幂等键重复开通返 `409 LOCK_ALREADY_ACTIVE`（对齐 `room-actions.ts` L136）；已 `REVOKED` 或 `NOT_PROVISIONED` 状态下重复收回返 `409 LOCK_ALREADY_REVOKED`。收回成功后原密码立即失效且状态置为 `REVOKED`。
- **门锁网关超时/失败保护**：网关超时（`gatewayResult = 'TIMEOUT'`）或非超时拒绝/错误（`gatewayResult = 'FAILED'`）时：① **不推进 `Room.doorLockStatus`**；② **不递增 `Room.version`**；③ **不写入永久幂等结果缓存**（防止客户端或重试永久锁死于故障态）；④ 在独立非回滚事务写入 `RoomDoorLockEvent` 与 `P-03` 失败审计（`outcome: 'FAILURE'`，遵循 `P-03` §6.1），随后分别抛出 `504 LOCK_GATEWAY_TIMEOUT` 或 `502 LOCK_GATEWAY_FAILED`。

### 4.5 空置天数只读投影（`#59`）
- **不落库与纯函数推算**：`rooms` 表严禁存在可写 `vacant_days` 列；空置天数仅由 `packages/domain-rules/src/vacant-days.ts` 纯函数 `computeVacantDays(input, todayIso)` 实时推算：
  - `roomStatus === 'OCCUPIED'`、`roomStatus === 'CHECKING_OUT'` 或 `hasActiveContract === true`（存在未终止有效合同）→ 恒返回 `0`。
  - 退租后再次可租（存在最近已终止租约生效自然日 `D`，按 `Asia/Shanghai`）：`todayIso <= D` 返回 `0`；**退租次日 `D + 1` 返回 `1`**；一般返回 `Math.max(0, diffDaysIso(D, todayIso))`。
  - `roomStatus === 'UNCLEARED'`（未配完）→ 返回 `0`；从未签约过的首次配完可租房间起算基准日归入 §8 `TBD-RQ002-05` 待确认。
- **跨零点与只读拦截**：`today` 缺省调用 `ClockPort.todayIso()`，在 `Asia/Shanghai` 跨零点边界（`2026-12-07T15:59:59Z` → `2026-12-07` vs `2026-12-07T16:00:00Z` → `2026-12-08`，对齐 `X-3-6` `DATE-07`）零漂移；任意写接口载荷含 `vacantDays` / `vacant_days` 一律返回 `400 VACANT_DAYS_READONLY`。

### 4.6 累计移交建筑面积台账（`#60`）
- **三面积字段严格独立**：① 委托协议建筑面积 `Project.contractedAreaSqm`（首批 `32015.20 ㎡`）；② 累计移交建筑面积 `Project.cumulativeHandoverAreaSqm`（按批次台账累加，首批 `2026-12-31` 移交 `32015.20 ㎡`，作为 `#75` 委托方应付结算唯一面积基数）；③ 房间面积之和 `SUM(Room.areaSqm)`。三者相互独立，禁止覆盖或强校验相等。
- **批次校验与累计不变量**：批次面积 `areaSqm` 为 `Decimal(14,2)`，`< 0` 返回 `400 HANDOVER_AREA_NEGATIVE`；`0.00` 空批次累计值保持不变；同项目同一 `handoverDate` 重复登记返回 `409 HANDOVER_BATCH_DUPLICATED`。累计面积按 `addMoney` 累加只增不减；同事务调用 `P-03` `AuditLogWriter.record(tx, { actionCode: 'project:handover_area_update', money: null, ... })`（面积前后值与增量落于 `beforeSnapshot`/`afterSnapshot`，不混入金额列 `deltaAmount`）。

## 5. 数据模型与状态机

### 5.1 核心数据表（Prisma + PostgreSQL）
严格遵循 `apps/api/prisma/schema.prisma` 红线：绝无门店/城市/租户列；金额与面积 `@db.Decimal(14, 2)`，比率 `@db.Decimal(14, 4)`；可并发主表带 `version Int @default(0)`；**`rooms` 表严禁存在 `vacant_days` 列**；附件仅存 `P-02` `fileId`（UUID），不自建文件表；定价规则与房间定价表归 `RQ-003`（`PricingRule` / `RoomPricing`），杜绝双数据源。

| 模型 / 表名 | 核心字段与索引约束 | 归属子项与约束说明 |
|---|---|---|
| `Project` (`projects`) | `id` (UUID PK), `code` (UNIQUE), `name`, `contractedAreaSqm Decimal(14,2)`, `cumulativeHandoverAreaSqm Decimal(14,2) @default(0.00)`, `handoverDate Date`, `firstBatchPriceLow Decimal(14,2)?`, `firstBatchPriceHigh Decimal(14,2)?`, `firstBatchReleaseCount Int?`, `occupancyTarget Decimal(14,4)?`, `electricityUnitPrice Decimal(14,2)?`, `version Int @default(0)`, `createdAt`, `updatedAt` | `#56`/`#60`；`firstBatchPriceLow`/`High` 为可选参考区间回退（`RQ-003` `PricingRule` 落库后以规则表为权威源）；无 `cityId`/`storeId`/`tenantId` |
| `Building` (`buildings`) | `id` (UUID PK), `projectId` (FK), `code`, `name`, `floorCount Int`, `roomsPerFloor Int`, `version Int @default(0)`, `createdAt`, `updatedAt`; `@@unique([projectId, code])`, `@@index([projectId])` | `#56`；E2 栋本轮不建档入表 |
| `Room` (`rooms`) | `id` (UUID PK), `projectId` (FK), `buildingId` (FK), `roomNumber`, `floor Int`, `unitNo Int`, `layoutType` (`TWO_BEDROOM \| THREE_BEDROOM`), `areaSqm Decimal(14,2)`, `areaPending Boolean @default(true)`, `isFurnishedDecoration Boolean @default(true)`, `status` (`RoomStatus`：基线 `UNCLEARED \| AVAILABLE \| OCCUPIED`，预留 `#61` `CHECKING_OUT` 等扩展态), `readiness Boolean @default(false)`, `furnitureVersion Int @default(0)`, `broadbandPaymentMethod` (`UNIFIED \| TENANT_SELF` 可空), `broadbandStatus` (`NOT_OPENED \| ACTIVE \| SUSPENDED \| CANCELLED`), `doorLockStatus` (`NOT_PROVISIONED \| ACTIVE \| REVOKED`), `version Int @default(0)`, `createdAt`, `updatedAt`; `@@unique([projectId, roomNumber])`, `@@unique([buildingId, floor, unitNo])`, `@@index([projectId, buildingId])` | `#56`～`#59`；**严禁设 `vacant_days` 列**；`areaSqm`/`layoutType`/`isFurnishedDecoration`/`readiness` 供 `RQ-003` §2.1/§4.3/§5.1 直接消费；`monthlyRent` 归 `RQ-003` `RoomPricing` |
| `RoomFurnitureItem` (`room_furniture_items`) | `id` (UUID PK), `projectId` (UUID), `roomId` (FK), `name`, `category` (`FURNITURE \| APPLIANCE`), `quantity Int`, `brandModel String?`, `status` (`PENDING \| CONFIGURED`), `referenceValue Decimal(14,2)?`, `isDraftSample Boolean @default(true)`, `note String?`, `updatedAt`; `@@unique([roomId, name])`, `@@index([projectId, roomId])` | `#57`；供 `#63` 交接单快照复制与 `#78` 退租损坏赔付引用 |
| `RoomBroadbandEvent` (`room_broadband_events`) | `id` (UUID PK), `projectId` (UUID), `roomId` (FK), `action` (`OPEN \| SUSPEND \| CANCEL`), `paymentMethod` (`UNIFIED \| TENANT_SELF`), `accountNo String?`, `operatorId` (UUID), `operatedAt Timestamptz`, `remark String?`; `@@index([projectId, roomId, operatedAt])` | `#58`；宽带开通/停用/注销操作留痕 |
| `RoomDoorLockEvent` (`room_door_lock_events`) | `id` (UUID PK), `projectId` (UUID), `roomId` (FK), `contractId UUID?`, `action` (`GRANT \| REVOKE`), `gatewayResult` (`SUCCESS \| TIMEOUT \| FAILED`), `gatewayRefId String?`, `credentialDigest String?`, `operatorId` (UUID), `operatedAt Timestamptz`, `remark String?`; `@@index([projectId, roomId, operatedAt])` | `#58`；严禁存明文密码，仅存网关引用与非明文摘要 |
| `ProjectHandoverBatch` (`project_handover_batches`) | `id` (UUID PK), `projectId` (FK), `batchNo`, `handoverDate Date`, `areaSqm Decimal(14,2)`, `cumulativeAreaSqm Decimal(14,2)`, `attachmentFileId UUID? @unique`, `operatorId` (UUID), `remark String?`, `createdAt`; `@@unique([projectId, handoverDate])`, `@@unique([projectId, batchNo])` | `#60`；`attachmentFileId` 唯一防跨批次盗绑，经 `P-02` `FileAssetBindingService` 校验 `bizRefId === null \|\| bizRefId === batchId` |

### 5.2 并发写事务模式（对齐 `#83`、`RQ-003` 与 `P-03`）
- **房间写事务（清单维护 / 宽带 / 门锁 / 基础信息修改）**：在单 `prisma.$transaction` 内先执行 `SELECT pg_advisory_xact_lock(hashtext('room'), hashtext($roomId))`（与 `RQ-003` 定价、`#67` 签约共锁同一 `('room', roomId)` 键，彻底消除整备修改与定价/签约并发竞态）→ 校验 `Idempotency-Key`（同键同载荷重放，同键异载荷抛 `409 IDEMPOTENCY_KEY_CONFLICT`）→ 校验 `Room.version === expectedVersion`（不匹配抛 `409 VERSION_CONFLICT`）→ 执行业务变更与 `version += 1`（门锁网关超时/失败不递增 `version`、不写永久幂等缓存，由 §4.4 独立失败事务记录事件与审计）→ 同事务调用 `P-03` `AuditLogWriter.record(tx, event)` → 写幂等记录 → 提交；任一步骤失败（含审计异常）整事务回滚。
- **移交建筑面积台账写事务**：在单 `prisma.$transaction` 内先执行 `SELECT pg_advisory_xact_lock(hashtext('project_handover_ledger'), hashtext($projectId))` → 校验 `Idempotency-Key` 与 `Project.version === expectedVersion` → 若携带 `attachmentFileId` 则调用 `P-02` `FileAssetBindingService.assertAndBindFile(tx, { fileId, projectId, expectedBizType: 'PROPERTY_ATTACHMENT', bizRefId: batchId })`（同事务对 `file_asset` 加锁 CAS 并防抢占重绑，已被他单绑定抛 `409 CONFLICT`）→ 以 `addMoney` 计算新累计面积并插入 `ProjectHandoverBatch`、更新 `Project.cumulativeHandoverAreaSqm` 与 `version += 1` → 同事务调用 `AuditLogWriter.record(tx, event)`（`actionCode = 'project:handover_area_update'`, `money: null`）→ 提交。

### 5.3 状态机定义
- **家具家电配完准入（`#57`，派生状态）**：`NOT_READY`（清单空或缺项 `>= 1`，`Room.readiness = false`）⇄ `READY`（非空且全项 `CONFIGURED`，`Room.readiness = true`）。空置 `AVAILABLE` 房若 `readiness` 回退为 `false`，同事务经 `RQ-004-1` 将房态回退至 `UNCLEARED`（保留 `RQ-003` 定价记录）；进入 `OCCUPIED`/`CHECKING_OUT` 或存在未终止合同时常规整备入口锁定，历史交接单由 `#63` 独立快照隔离。
- **宽带状态机（`#58`）**：`NOT_OPENED` →（选缴费方式 + `OPEN`）→ `ACTIVE` ⇄（`SUSPEND` / `OPEN`）⇄ `SUSPENDED`；`ACTIVE` / `SUSPENDED` →（`CANCEL`）→ `CANCELLED`；`CANCELLED` 可重新选缴费方式执行 `OPEN` → `ACTIVE`。`ACTIVE` 下重复 `OPEN` 返 `409 BROADBAND_ALREADY_ACTIVE`，其余非法边返 `409 BROADBAND_STATUS_TRANSITION_INVALID`。
- **门锁状态机（`#58`）**：`NOT_PROVISIONED` →（网关成功 `GRANT`）→ `ACTIVE` →（网关成功 `REVOKE`）→ `REVOKED` →（再次入住 `GRANT`）→ `ACTIVE`。`ACTIVE` 下重复 `GRANT` 返 `409 LOCK_ALREADY_ACTIVE`，`REVOKED`/`NOT_PROVISIONED` 下重复 `REVOKE` 返 `409 LOCK_ALREADY_REVOKED`，网关超时/失败保持原状态与 `version` 不变。
- **房态主状态机边界**：本模块维护准入标记 `Room.readiness`、整备初始态 `UNCLEARED` 及 `readiness` 回退时的 `AVAILABLE -> UNCLEARED` 联动；完整 `RoomStatus` 枚举（含 `CHECKING_OUT`）与 `可租 → 入住 → 续租/换房 → 退租 → 再次可租` 转移回放由 `RQ-004-1`（`#61`）承接，首次定价推至 `AVAILABLE` 与 `RQ-003`（`#10`）协同。

## 6. 接口契约

### 6.1 统一响应信封、十进制字符串传输与底座接入
- 全部 HTTP 接口复用冻结文件 `apps/api/src/common/http-envelope.ts`（`{ success: true, data, meta }` / `{ success: false, error: { code, message, details? }, meta }`），业务与权限拒绝一律显式抛出 `DomainHttpException`。
- 所有面积、金额、比率在 JSON 请求与响应中**一律为十进制字符串**（如 `"32015.20"`、`"75.00"`、`"0.8000"`），Zod 校验拒绝 JSON `number` 以杜绝浮点精度漂移。
- 全部写接口强制校验 `Idempotency-Key >= 16` 字符并标注 `P-03` `@RequireAudit(actionCode | actionCode[])`；命中同键同载荷幂等重放时直接返回首次缓存响应，不重复写库亦不重复追加 `AuditLog`（兼容 `P-03` 幂等重放豁免语义）。所有 `attachmentFileId` 经 `P-02` `FileAssetBindingService.assertAndBindFile` 校验归属一致、未抢占绑定、`PROPERTY_ATTACHMENT`、`ACTIVE` 与 `CLEAN`。

### 6.2 核心 HTTP 接口清单

| 子项 | 方法与路径 | 鉴权与前置要求 | 请求载荷 / 查询参数（Zod 校验） | 成功状态码与响应 `data` |
|---|---|---|---|---|
| `#56` | `POST /api/v1/projects` / `GET /api/v1/projects/:projectId` | 写：`SharedStaffAndEntrustAuthGuard` + `project:create` + **强制 `ALL_PROJECTS`** + 幂等键 + `@RequireAudit('project:create')`；读：`SharedPropertyReadAuthGuard` + `room:read`（**`TENANT` 返 `403`**） | 建项目：`code`、`name`、`contractedAreaSqm`、`handoverDate`、`firstBatchPriceLow?`、`firstBatchPriceHigh?`、`occupancyTarget?`、`firstBatchReleaseCount?` | `201` / `200`：`ProjectDetailPayload`（含三独立面积、双口径出租率与零分母安全投影） |
| `#56` | `POST /api/v1/projects/:projectId/buildings` | `SharedStaffAndEntrustAuthGuard` + `room:write` + 项目范围 + 幂等键 + `@RequireAudit('building:create')` | `{ code, name, floorCount, roomsPerFloor }` | `201`：楼栋实体（`version: 0`） |
| `#56` | `POST /api/v1/projects/:projectId/rooms`（支持批量） | `SharedStaffAndEntrustAuthGuard` + `room:write` + 项目范围（核验 `building.projectId === :projectId`）+ 幂等键 + `@RequireAudit('room:create')` | `{ buildingId, floor, unitNo, layoutType, areaSqm, areaPending?, isFurnishedDecoration?, roomNumber? }` | `201`：房间记录（缺省编号按 `楼栋-楼层-序号` 两位补零生成） |
| `#56`/`#59` | `GET /api/v1/projects/:projectId/rooms` / `GET /api/v1/rooms/:roomId?today=YYYY-MM-DD` | `SharedPropertyReadAuthGuard` + `room:read` + 项目范围（列表接口 **`TENANT` 返 `403`**；单间接口 `TENANT` 仅本人有效合同房 `200`、余 `403`） | 筛选 `buildingId`/`floor`/`layoutType`/`status`/`readiness`；`today?` 缺省取 `ClockPort.todayIso()` | `200`：房间详情（含只读 `vacantDays`、`readiness`、`isFurnishedDecoration`、`areaPending`、承租人脱敏摘要与只读 `monthlyRent` 投影） |
| `#56`/`#59` | `PATCH /api/v1/rooms/:roomId` | `SharedStaffAndEntrustAuthGuard` + `room:write` + 项目范围 + 幂等键 + 锁与 CAS + `@RequireAudit('room:update')` | 基础档案修改（禁传 `roomNumber`、`vacantDays`），必传 `expectedVersion` | `200`：更新后房间与最新 `version` |
| `#57` | `PUT /api/v1/rooms/:roomId/furniture-items` | `SharedStaffAndEntrustAuthGuard` + `room:write` + 项目范围 + 幂等键 + 锁与 CAS + `@RequireAudit(['room:furniture_update', 'room:status_change'])` | `{ items: [{ name, category, quantity, brandModel?, status, referenceValue?, note? }], expectedVersion }`（空数组返 `400 FURNITURE_LIST_EMPTY`） | `200`：`{ roomId, status, readiness, missingCount, furnitureVersion, isDraftSample, items, version }` |
| `#57` | `GET /api/v1/rooms/:roomId/readiness` | `SharedPropertyReadAuthGuard` + `room:read` + 项目范围（**`TENANT` 返 `403`**） | 无 | `200`：`{ roomId, readiness, missingCount, blockReason }`（招租/定价/签约前置预检） |
| `#58` | `POST /api/v1/rooms/:roomId/broadband/actions` | `SharedStaffAndEntrustAuthGuard` + `room:write` + 项目范围 + 幂等键 + 锁与 CAS + `@RequireAudit('room:broadband_update')` | `{ action: 'OPEN'\|'SUSPEND'\|'CANCEL', paymentMethod?, accountNo?, remark?, expectedVersion }` | `200`：`{ roomId, broadbandStatus, paymentMethod, eventId, version }` |
| `#58` | `POST /api/v1/rooms/:roomId/door-lock/grant` / `.../revoke` | `SharedStaffAndEntrustAuthGuard` + `room:lock_manage` + 项目范围 + 幂等键 + 锁与 CAS + `@RequireAudit(['room:lock_grant', 'room:lock_revoke'])` | `{ contractId?, remark?, expectedVersion }` | `200`：`{ roomId, doorLockStatus, eventId, gatewayRefId, version }` |
| `#60` | `POST /api/v1/projects/:projectId/handover-batches` / `GET ...` | 写：`SharedStaffAndEntrustAuthGuard` + `room:write` + 幂等键 + 锁与 CAS + `@RequireAudit('project:handover_area_update')`；读：`SharedPropertyReadAuthGuard` + `room:read`（**`TENANT` 返 `403`**） | `{ batchNo, handoverDate, areaSqm, attachmentFileId?, remark?, expectedVersion }` | `201` / `200`：批次明细 + 最新 `cumulativeHandoverAreaSqm` 与项目 `version` |

### 6.3 关键领域契约、投影结构与 `P-03` 审计映射
```ts
// packages/domain-rules/src/room-numbering.ts（可替换策略，规则本身见 TBD-RQ002-01）
export interface RoomNumberGenerator {
  generate(input: { buildingCode: string; floor: number; unitNo: number }): string; // 例：15-01-04
}

// packages/domain-rules/src/vacant-days.ts（只读投影，严禁落库）
export type RoomStatus = 'UNCLEARED' | 'AVAILABLE' | 'OCCUPIED' | 'CHECKING_OUT'; // 完整枚举由 #61 RQ-004-1 扩展治理
export interface VacantDaysInput {
  roomStatus: RoomStatus;
  hasActiveContract: boolean;        // 存在未终止有效合同（含 CHECKING_OUT 退租中）时恒返 0
  lastLeaseEndedDate: string | null; // YYYY-MM-DD (Asia/Shanghai)
}
export function computeVacantDays(input: VacantDaysInput, todayIso: string): number;

// packages/domain-rules/src/handover-ledger.ts（累计移交面积纯函数，严禁浮点）
export function accumulateHandoverArea(
  currentCumulativeSqm: string,
  batchAreaSqm: string,
): string; // 负数抛 HANDOVER_AREA_NEGATIVE；0.00 返回原值；经 addMoney 收敛 Decimal(14,2)

// apps/api/src/property/ports/door-lock-gateway.port.ts（M1 模拟桩实现）
export interface DoorLockGatewayPort {
  grantPassword(cmd: { projectId: string; roomId: string; idempotencyKey: string }): Promise<{ gatewayRefId: string; credentialDigest: string }>;
  revokePassword(cmd: { projectId: string; roomId: string; idempotencyKey: string }): Promise<{ gatewayRefId: string }>;
}

// 项目出租率双口径只读投影（对齐决策 #29，零分母安全不产出 NaN）
export interface ProjectOccupancySummary {
  totalRooms: number; readyRooms: number; occupiedRooms: number; availableRooms: number; unclearedRooms: number;
  rateByReady: string | null;         // Decimal(14,4) | null，readyRooms === 0 时为 null（例 '0.8000'）
  rateByTotal: string | null;         // Decimal(14,4) | null，totalRooms === 0 时为 null（例 '0.2143'）
  denominatorPending: true;           // 显式标「分母口径待确认」
  occupancyTarget: string | null;     // Decimal(14,4) | null，留空前端展示「待设定」
  targetGapByReady: string | null;    // occupancyTarget === null || rateByReady === null 时为 null
  targetGapByTotal: string | null;    // occupancyTarget === null || rateByTotal === null 时为 null
}
```
- **对接 `P-03` 审计事件映射（对齐 `docs/specs/P-03-audit-log.md` §6.1/§6.2）**：全部动作同事务调用 `AuditLogWriter.record(tx, event)`（仅门锁网关超时/失败在独立非回滚事务记 `outcome: 'FAILURE'`），非账务动作统一 `money: null`（面积增量与清单参考价值落脱敏 `beforeSnapshot`/`afterSnapshot`）；`room:update` 随 PR-3 同步补录至 `P-03` `REQUIRED_AUDITED_ACTIONS`：

| `actionCode` | `resourceType` | `projectId` / `roomId` | `money` | 触发场景与子项 |
|---|---|---|---|---|
| `project:create` / `building:create` | `PROJECT` / `BUILDING` | 必填 / `null` | `null` | `#56` 项目与楼栋建档 |
| `room:create` / `room:update` | `ROOM` | 必填 / `room.id` | `null` | `#56` 房间建档（含 448 间导入）与基础档案修改 |
| `room:status_change` | `ROOM` | 必填 / `room.id` | `null` | `#57` `readiness` 回退 `AVAILABLE -> UNCLEARED` 及 `#61`/`#10` 房态跃迁留痕 |
| `room:furniture_update` | `ROOM` | 必填 / `room.id` | `null` | `#57` 家具家电配置清单变更与 `readiness` 变动 |
| `room:broadband_update` | `ROOM` | 必填 / `room.id` | `null` | `#58` 宽带缴费方式与开通/停用/注销留痕 |
| `room:lock_grant` / `room:lock_revoke` | `ROOM` | 必填 / `room.id` | `null` | `#58` 智能门锁密码开通与收回（禁落明文密码） |
| `project:handover_area_update` | `PROJECT` | 必填 / `null` | `null` | `#60` 累计移交建筑面积批次登记（面积前后值入快照） |

### 6.4 业务错误码清单（复用 `P-01` 认证/越权码与 `P-02` 文件码）

| HTTP 状态码 | `error.code` | 关联子项与触发场景 |
|---|---|---|
| `401` / `403` | `AUTH_UNAUTHORIZED` / `AUTH_FORBIDDEN` 等 | 复用 `P-01` §6.3（`ASSIGNED_PROJECTS` 建项目或探测跨项目/不存在 `roomId`/`projectId`、`TENANT` 访非本人房/列表/项目/预检/台账均返 `403`） |
| `404` | `PROJECT_NOT_FOUND` / `BUILDING_NOT_FOUND` / `ROOM_NOT_FOUND` | 仅限 `ALL_PROJECTS` 或已授权 `:projectId` 上下文内确认资源不存在时返回 |
| `400` | `IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_TOO_SHORT` | 写接口缺失 `Idempotency-Key` 或长度 `< 16` 字符 |
| `409` | `BUILDING_CODE_DUPLICATED` / `ROOM_NUMBER_DUPLICATED` | `#56` 同项目重复楼栋编号或房间编号 |
| `409` | `ROOM_NUMBER_IMMUTABLE` | `#56` 试图手工修改已建档房间的房间编号 |
| `400` | `FURNITURE_LIST_EMPTY` / `FURNITURE_QUANTITY_INVALID` | `#57` 空清单提交或空清单房间触发准入校验（优先于 `ROOM_NOT_READY`）/ 项数量 `<= 0` 或非整数 |
| `409` | `ROOM_NOT_READY` | `#57` 非空清单但缺 `>= 1` 项时触发招租、定价放盘或签约（与 `RQ-003` §6.4 1:1 一致） |
| `409` | `FURNITURE_ITEM_DUPLICATED` / `ROOM_OCCUPIED_FURNITURE_LOCKED` | `#57` 同房间清单重名 / `OCCUPIED`/`CHECKING_OUT` 或未终止合同房间修改已固化清单 |
| `400` / `409` | `BROADBAND_PAYMENT_METHOD_REQUIRED` / `BROADBAND_ALREADY_ACTIVE` / `BROADBAND_STATUS_TRANSITION_INVALID` | `#58` 未选缴费方式开通 / 已开通重复开通 / 其余非法状态转换（如未开通停用或重复注销） |
| `409` | `LOCK_ALREADY_ACTIVE` / `LOCK_ALREADY_REVOKED` | `#58` 已开通门锁重复开通（新幂等键）/ 已收回或未开通门锁重复收回 |
| `504` / `502` | `LOCK_GATEWAY_TIMEOUT` / `LOCK_GATEWAY_FAILED` | `#58` 门锁网关超时或非超时拒绝失败（不落成功态、不递增 `version`、不写永久幂等缓存） |
| `400` | `VACANT_DAYS_READONLY` | `#59` 写接口载荷尝试传入 `vacantDays` 或 `vacant_days` |
| `409` / `400` | `HANDOVER_BATCH_DUPLICATED` / `HANDOVER_AREA_NEGATIVE` | `#60` 同项目同移交日期重复登记批次 / 移交面积 `< 0` |
| `409` | `VERSION_CONFLICT` / `IDEMPOTENCY_KEY_CONFLICT` | `expectedVersion` CAS 冲突（对齐 `#83`/`RQ-003`）/ 同幂等键载荷冲突 |

## 7. 验收标准

以下条款在固定业务时钟 `2026-12-08`（`Asia/Shanghai`）及真 PostgreSQL 16 测试库下执行，全部测试数据统一带「测试-勿用」前缀，严禁使用 `expect.soft`、`skip`、`todo` 或放宽断言：

- [ ] **AC-1 三级档案、448 间基线与零分母兜底（`#56`）**：导入 `测试-勿用·时光序`（委托协议建筑面积 `32015.20 ㎡`、移交日 `2026-12-31`）与 `测试-勿用·15 栋`/`16 栋`（各 28 层 × 8 间），断言房间总数 `448`、两室一厅 `336`、三室一厅 `112`、`E2 栋` 建档数 `0`、委托协议建筑面积 `= 32015.20 ㎡` 且不等于房间面积之和；新建空项目（`totalRooms = 0`）与刚导入 448 间未配完（`readyRooms = 0`）时对应出租率与目标差值均返 `null`（绝不产出 `NaN`）；默认生成两位补零编号 `15-01-04` 且手工改号返 `409 ROOM_NUMBER_IMMUTABLE`；重复楼栋/房号返 `409`；`ASSIGNED_PROJECTS` 调 `POST /projects`、财务写及跨项目探测（含不存在 ID）统一返 `403 AUTH_FORBIDDEN` 且零写入。
- [ ] **AC-2 家具家电配置清单、配完准入与房态回退（`#57`）**：房间 `15-01-04` 样稿 15 项缺 3 项时招租/签约入口置灰且后端返 `409 ROOM_NOT_READY`（文案含缺 3 项）；缺 `1` 项仍拒、空清单（含提交空数组）优先返 `400 FURNITURE_LIST_EMPTY`、全配完 `readiness = true` 立即放行；已定价 `AVAILABLE` 房配完后新增未配项时 `readiness` 回退 `false` 且同事务联动回退房态为 `UNCLEARED`（写 `room:status_change` 审计）；`quantity = 0` 返 `400 FURNITURE_QUANTITY_INVALID`、重名返 `409 FURNITURE_ITEM_DUPLICATED`；保存同事务写 `P-03` 审计，涉金额字段走 `Decimal(14,2)`。
- [ ] **AC-3 宽带缴费方式与门锁开通/收回（`#58`）**：宽带仅允许 `UNIFIED` / `TENANT_SELF` 二选一必填，缺方式返 `400 BROADBAND_PAYMENT_METHOD_REQUIRED`，重复开通返 `409 BROADBAND_ALREADY_ACTIVE`，非法状态边返 `409 BROADBAND_STATUS_TRANSITION_INVALID`，合法动作均留操作人/时间与审计；门锁开通与收回均留痕与审计，收回后密码失效，重复开通返 `409 LOCK_ALREADY_ACTIVE`、重复收回返 `409 LOCK_ALREADY_REVOKED`，网关桩超时返 `504 LOCK_GATEWAY_TIMEOUT`、非超时错误返 `502 LOCK_GATEWAY_FAILED`（均不落成功态、不递增 `version`、不锁死重试幂等）；财务/委托方写返 `403 AUTH_FORBIDDEN`。
- [ ] **AC-4 空置天数只读投影（`#59`）**：断言 Prisma Schema 与 PG `rooms` 表均无 `vacant_days` 列；在租与 `CHECKING_OUT`（未终止合同）均返回 `0`，退租当日 `0`、退租次日 `1`；`Asia/Shanghai` 跨零点（`DATE-07`）零漂移；`today` 缺省取 `ClockPort`；手工 `PATCH` 传 `vacantDays` 返 `400 VACANT_DAYS_READONLY`；租客仅本人有效合同的 `GET /rooms/:roomId` 可查、访他房/列表/项目/预检返 `403 AUTH_FORBIDDEN`。
- [ ] **AC-5 累计移交建筑面积台账（`#60`）**：首批 `2026-12-31` 登记 `32015.20 ㎡` 后累计面积 `= 32015.20 ㎡`，与委托协议面积、房间面积之和三字段独立；同日重复批次返 `409 HANDOVER_BATCH_DUPLICATED`，负面积返 `400 HANDOVER_AREA_NEGATIVE`，`0.00` 空批次累计不变；并发写入受 `pg_advisory_xact_lock` + `version` CAS 与幂等键保护并同事务写审计（`money: null`）；附件引用经 `P-02` 校验且防跨批次盗绑；财务/委托方只读成功、写 `403`，租客读写均 `403`。
- [ ] **AC-6 工程红线与测试基线（`#84`/`#85`/`#86`）**：无门店/城市/租户列；金额与面积零浮点且 JSON 拒收 `number`；契约 Zod 单测通过；基于属性的测试覆盖移交面积累计单调守恒与空置天数单调非负（记录可复现 `seed`）；核心规则与权限判定模块变异测试分数 `>= 80%`。

| 子项 | 测试层级 | 建议路径与关键用例名 |
|---|---|---|
| `#56` | 单元 + 集成 | `packages/domain-rules/test/room-numbering.spec.ts`（`it('楼栋-楼层-序号 两位补零')`）；`apps/api/test/architecture/project-building-room.spec.ts`（`it('首批 448 间且户型 336/112')`、`it('E2 栋不建档')`、`it('零分母出租率不产出 NaN')`） |
| `#57` | 集成 + 契约 | `apps/api/test/room/furniture-readiness.spec.ts`（`it('缺 1 项即拒绝招租')`、`it('配完后立即可招租')`、`it('回退未配完联动房态回退')`）；`apps/api/test/room/furniture-items.spec.ts`（`it('清单逐行存储且重复项被拒绝')`） |
| `#58` | 集成（含网关桩） | `apps/api/test/room/broadband.spec.ts`（`it('缴费方式二选一必填')`、`it('开通/停用/注销留痕')`）；`apps/api/test/room/lock.spec.ts`（`it('开通与收回留痕')`、`it('网关失败不落成功态')`） |
| `#59` | 单元 + 集成 | `packages/domain-rules/test/vacant-days.spec.ts`（`it('在租为 0、退租次日起算')`）；`apps/api/test/room/vacant-days.spec.ts`（`it('无落库列且不可手工改')`） |
| `#60` | 单元 + 属性 + 集成 | `packages/domain-rules/test/handover-ledger.spec.ts`（`it('累计面积只增不减且与协议面积独立')`）；`apps/api/test/property/handover-ledger.integration.spec.ts`（锁 + CAS 并发、附件防盗绑与同事务审计） |

## 8. 待确认项

以下未拍板口径在负责人确认前严格保持「待确认」，不得在代码或测试中写成业务硬断言或以 `skip`/`todo` 进测试：

| 编号 | 待确认项 | 关联 Issue | 确认前兜底约束 |
|---|---|---|---|
| `TBD-RQ002-01` | 房间最终编号规则（拍板项 P-1） | `#9`/`#56` | 抽象为可替换策略 `RoomNumberGenerator`，默认两位补零不作最终口径 |
| `TBD-RQ002-02` | 各房间真实单间面积（拍板项 P-2） | `#9`/`#56` | `areaPending = true` 显式标「待采集」，不与协议面积混算 |
| `TBD-RQ002-03` | 家具家电正式配置清单、品牌型号、设施设备清单表及 15/16 栋配完时点（G-024） | `#57`/`#31` | 先用 `测试-勿用·家具家电清单-样稿` 并标「样稿」，真实清单到位后重录 |
| `TBD-RQ002-04` | 委托方出租率目标值 `occupancyTarget`、达成时间、出租率分母口径 A/B（`96/120` vs `96/448`）及首批招租开盘时间与放盘数（G-022 / G-023） | `#29`/`#30`/`#19` | 目标留空示「待设定」，A/B 双口径并列展示标「待确认」，放盘数留参数 |
| `TBD-RQ002-05` | 从未签约过的首次配完可租房间空置起算基准日、`today` 查询覆写生产开放范围，以及历史 `vacant_days` 列是否及何时清理 | `#59` | 固化「在租=0、退租次日=1」与不落库红线，旧列清理走独立迁移审批 |
| `TBD-RQ002-06` | E2 栋（240 套）后续建档时机与楼层户型规则 | `#9`/`#56` | 本轮建档数为 `0`，仅项目页只读提示 |
| `TBD-RQ002-07` | 智能门锁外部硬件网关（如通通锁）协议、部署方式、超时阈值、失败重试与密码下发渠道，及宽带是否对接运营商 | `#58` | M1 仅维护 `DoorLockGatewayPort` 抽象与模拟桩，不写死外部协议与重试策略 |
| `TBD-RQ002-08` | 累计移交建筑面积台账的批次拆分粒度、历史移交面积补录来源及误录红冲机制 | `#60` | 仅支持系统内按批次只增不减登记 |
| `TBD-RQ002-09` | 是否新增 `ADMIN`（系统管理员）与 `PROPERTY`（物业负责人）角色及 `project:create`/门锁/清单/宽带最终授权矩阵（联动 `P-01` `TBD-AUTH-01`/`03`） | `#51`/`#56`/`#57`/`#58` | 未拍板单元格保持 `PENDING`，仅固化 `ASSIGNED_PROJECTS` 建项目拒、`FINANCE` 写拒与外部主体 `DENY` |
| `TBD-RQ002-10` | 供电局电价参数口径（拍板项 P-4）与跨层规则继承键完整清单（`PROJECT > BUILDING > ROOM`） | `#9`/`#10` | 项目层留可空 `electricityUnitPrice` 标「待采集」，不作电费计价断言 |

## 9. 影响面与回滚方案

### 9.1 影响面与单 PR 拆分计划
- **下游依赖方**：`RQ-003`（`#10` 直接消费 `Room.areaSqm`/`areaPending`/`layoutType`/`isFurnishedDecoration`/`readiness` 与 `Project.firstBatchPriceLow`/`High` 回退，共锁 `('room', roomId)`，未配完统一返 `409 ROOM_NOT_READY`）、`RQ-004`（`#61` 房态状态机与 `#63` 交接单快照消费 `Room`/`RoomFurnitureItem`）、`RQ-006`（`#67` 签约校验 `Room.readiness` 并共锁 `('room', roomId)`）、`RQ-008`（`#75` 消费 `Project.cumulativeHandoverAreaSqm` 与移交台账）、`RQ-011`（`#78` 退租损坏赔付对照清单）、`RQ-012`（`#19` 委托方报表消费双口径出租率与累计移交面积）。
- **单 PR 拆分（遵循「一个 PR 只做一件事」、有效改动 ≤ 400 行、迁移/权限/业务分离）**：
  1. `PR-1`（本 Spec，纯文档）：新增 `docs/specs/RQ-002-property-archive.md`。
  2. `PR-2`（纯数据迁移 PR）：新增 §5.1 的 7 张纯增量 Prisma 表与迁移脚本（无 `vacant_days`、无门店/城市/租户列）。
  3. `PR-3`（`#56` 三级档案与 448 间基线）：`room-numbering` 领域规则 + 项目/楼栋/房间建档与查询接口及单测/集成测试。
  4. `PR-4`（`#57` 家具家电配置与配完准入）：清单维护、`readiness` 准入校验与同事务审计测试。
  5. `PR-5`（`#58` 宽带与门锁登记）：宽带状态机、`DoorLockGatewayPort` 模拟桩与超时回滚测试。
  6. `PR-6`（`#59` 空置天数只读投影）：`packages/domain-rules/src/vacant-days.ts` 纯函数与只读守卫测试。
  7. `PR-7`（`#60` 累计移交建筑面积台账）：`pg_advisory_xact_lock` + CAS 批次登记、`P-02` 附件绑定、属性测试与审计测试。
  8. `PR-8`（前端真实接口切换，可按页面再拆）：`NEXT_PUBLIC_PROTOTYPE_MODE=false` 时将 `/projects`、`/rooms`、`/rooms/list`、`/rooms/[roomId]` 切接真实后端，并同步检索更新 `apps/web` 旧选择器单测。
  - 注：含真 PostgreSQL 集成测试的 PR 显式依赖 `P-01`/`P-02`/`P-03`/`X-3-6`（含 `#53` CI PG 16 环境 PR）先行合入。

### 9.2 回滚方案
- **Spec 文档回滚**：本文件为纯文档增量，直接 `git revert` 即可零风险回滚，不影响现网与 CI。
- **后端与领域代码回滚**：业务代码收口于 `apps/api/src/property/` 与 `packages/domain-rules/src/{room-numbering,vacant-days,handover-ledger}.ts`，按子 PR 粒度 `git revert` 即可独立回滚；涉及只增不减测试目录文件的删除须经负责人通过 `scripts/ci/allowlist.json` 或 `test-change-approved` 批准。
- **数据库回滚**：7 张表均为纯增量表、不修改存量业务表结构；代码回滚后保留空表无副作用，清理表结构通过独立迁移 PR 执行。
- **测试环境回滚**：CloudBase 云托管测试环境（`rental-sgx-web`）将 `NEXT_PUBLIC_PROTOTYPE_MODE` 切回 `true` 或回滚至上一云托管版本，随即执行冒烟验证（`/` 跳转 `/dashboard`、`/dashboard`、`/favicon.ico` 及 `X-Robots-Tag: noindex, nofollow` 防收录头）。
