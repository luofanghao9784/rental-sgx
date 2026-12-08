# RQ-004 房态全流程规格说明

> - 需求编号：`RQ-004`（所属里程碑：`M1 交付（2026-12-15）` | 优先级：`P0`）
> - 关联 Issue：`#11`（父追踪），子项 `#61`（房态状态机与历史回放）、`#62`（留房定金与抵用）、`#63`（入住交接单快照）、`#64`（续租免重审与押金转入）、`#65`（换房约束与换房链）、`#66`（提前退租触发与结算分支）；联动决策台账 `#27`、`#31`、`#32`。
> - 协同底座与上下游：`P-01`（`docs/specs/P-01-internal-auth-rbac.md`，`#51`/`#84`）、`P-02`（`docs/specs/P-02-file-storage.md`，`#50`）、`P-03`（`docs/specs/P-03-audit-log.md`，`#52`/`#85`）、`X-3-6`（`docs/specs/X-3-6-test-infrastructure.md`，`#53`/`#86`）、`#81`/`#83`（金额与并发幂等）、`#23`（通知调度）、`RQ-002`（`#9`/`#56`/`#57`）、`RQ-003`（`#10`）、`RQ-005`（`#12`）、`RQ-006`（`#13`/`#67`/`#70`）、`RQ-008`（`#15`/`#71`/`#72`）；单向被 `RQ-011`（`#18`/`#77`–`#80`）消费。
> - 依据：`AGENTS.md`、《时光序新系统-交接文档》RQ-004 / §4.2 / §6.2 / §6.3 / §7.1 / §7.2 / §10，及既有代码 `packages/domain-rules/src/{leasing-rules,money,clock,masked-placeholder,masking}.ts`、`apps/web/src/prototype/{rules,contract-actions,checkout-actions,dataset}.ts`。

## 1. 背景与目标

### 1.1 背景
M0 原型（`contract-actions.ts` / `checkout-actions.ts`）仅在内存维护房态变更与局部交接字段，缺少防跳态的房态状态机与可回放历史、留房定金收/抵/退/没收闭环、防清单后续改写污染的入住交接单深拷贝快照、续租免重审与押金转入规则、显式落库的换房链，以及提前 30 天退租预警与 Q-08 结算分支入口。此外，参考仓库存在换房收费与续租强制改价等反向冲突，必须按时光序口径独立建模。

### 1.2 目标
1. **房态核心与历史回放（`#61`）**：建立「未配完/待定价 → 可租 → 在租 → 续租（同房续占）/ 退租中 → 再次可租」确定性状态机与只追加变更历史表，禁止跳态，并与合同/退租单解耦。
2. **留房定金闭环（`#62`）**：固化 `500.00` 元留房定金的收取、退还、没收及签约抵扣（默认抵房租，可切抵押金，首日实收 `4100.00` 守恒而科目分离）。
3. **入住交接单深拷贝快照（`#63`）**：入住签署时逐行深拷贝 `RoomFurnitureItem` 明细、落单电表读数与门锁开通结果，隔离后续房源清单改写。
4. **续租免重审与押金转入（`#64`）**：对接 `#23` 到期前 30 天提醒入口，续租沿用原月租与免重审资格，原 `1000.00` 元押金直接转入新合同。
5. **换房链与提前退租分支（`#65`/`#66`）**：强制换房仅限「房屋问题」且换房服务费恒 `0.00`（`#27`），显式持久化换房链；按 30 天提前量标记提前退租与 Q-08 暂定分支并向 `#77` 发出触发事件。

## 2. 范围与非目标

### 2.1 范围内（做）
- 房态状态机（`packages/domain-rules/src/room-status-machine.ts`）与 `RoomStatusHistory` 变更历史查询及事件驱动接口。
- 留房定金（`RoomEarnestDeposit`）收取、退还、没收与签约抵扣计算/记账分解。
- 入住交接单（`MoveInHandover` / `MoveInHandoverItem`）逐项确认、电表读数、`DoorLockGatewayPort` 门锁联动与 `P-02` 附件绑定（`PROPERTY_ATTACHMENT`）。
- 续租前置窗口校验、免重审衔接、押金转入与到期提醒触发查询（供 `#23` 消费）。
- 换房发起、房屋问题校验、零服务费守卫与 `RoomExchangeChain` 显式链式状态。
- 提前退租 30 天提前量校验、结算分支路由与向 `#77` 发送触发事件。

### 2.2 非目标（不做）
- **不反向依赖 `#18`（RQ-011）**：仅暴露由 `#18`/`#80` 在审批退款或换房转用完成后单向调用的「`退租中 -> 可租`」释放入口；本模块不做退租验房与损坏赔付（`#77`）、四类扣款算法（`#78`）、四级审批链（`#79`）、实际退款与换房余额双账务结清（`#80`）。
- **不重复建设相邻模块与底座**：不做三级建档与清单模板（`RQ-002`）、单价定价上限计算（`RQ-003`）、租客资格审核（`RQ-005`）、合同主数据/备案/账期出账/收款核销（`RQ-006`/`RQ-008`）、文件与审计底座（`P-02`/`P-03`）、通知调度基础设施（`#23`）。
- **严禁引入不存在维度与改冻结路径**：严格遵守「项目—楼栋—房间」（`PROJECT > BUILDING > ROOM`），严禁引入门店（`storeId`）、城市（`cityId`）或租户/公司（`tenantId`/`companyId`）字段；不修改 `http-envelope.ts`、`prisma.service.ts`、`money.ts`、`masked-placeholder.ts`、`scripts/ci/**`、`.github/**` 等冻结路径。

## 3. 角色与权限矩阵

### 3.1 主体边界与项目数据范围（对齐 `P-01`、`X-3-6` 与 `#22`）
- 内部角色复用 `P-01` §3.1：`InternalRoleCode = 'LEASING' | 'FINANCE' | 'BUSINESS_MANAGER' | 'REGIONAL_MANAGER'`；外部主体 `CLIENT_READONLY`（委托方只读）与 `TENANT`（租客）归 `#22`；主体类型 `ActorType = 'INTERNAL_STAFF' | 'EXTERNAL_SUBJECT' | 'SYSTEM'`。
- **认证通道隔离**：管理写接口挂载 `SharedStaffAndEntrustAuthGuard`（放行 `INTERNAL_STAFF` 与 `CLIENT_READONLY` 入矩阵鉴权，拒收 `TENANT` 返 `401 AUTH_UNAUTHORIZED`）`-> RbacPermissionGuard`（`CLIENT_READONLY` 写一律抛 `403 AUTH_FORBIDDEN`）`-> ProjectScopeGuard`；共享读接口挂载 `SharedPropertyReadAuthGuard`（`TENANT` 仅限本人合同关联房间历史读取，余返 `403 AUTH_FORBIDDEN`）；`#66` 租客本人发起提前退租经 `#22` 外部租客认证路由复用同一领域服务（仅允许本人有效合同，他人合同返 `403 AUTH_FORBIDDEN`）。
- **服务端归属反查与防存在性泄露（`#84`）**：携带 `roomId`/`contractId`/`earnestId`/`exchangeId` 的请求须沿 `ROOM -> BUILDING -> PROJECT` 反查真实 `projectId` 并比对 `ProjectDataScope`；跨项目读写（含探测 `EXISTING` 与 `MISSING` 目标）统一抛出 `DomainHttpException(403, 'AUTH_FORBIDDEN', ...)`，严禁返回 `404`，零写入。

### 3.2 角色 × 房态生命周期操作权限矩阵（接入 `P-01` 单一数据源）
单元格严格取 `允许`（`ALLOW`）/ `拒绝`（`DENY`）/ `待确认`（`PENDING`），`room:read` 复用 `P-01` §3.3，其余操作码纳入 `P-01` §3.4 `PermissionMatrixEntry<MatrixRoleCode>` 单一数据源并由 `X-3-6` 参数化 runner 驱动验证（`PENDING` 严禁 `skip`/`todo`）：

| 子项与操作域 | 操作码（`operationCode`） | `LEASING` 租赁负责人 | `FINANCE` 财务 | `BUSINESS_MANAGER` 业务经理 | `REGIONAL_MANAGER` 分管/区域经理 | `CLIENT_READONLY` 委托方 | `TENANT` 租客（`#22`） | 依据与越权要点 |
|---|---|---|---|---|---|---|---|---|
| 房态历史只读（`#61`） | `room:read` | 允许 | 允许 | 待确认 | 待确认 | 允许（只读） | 仅本人合同房允许，余 `403` | `#61` AC-2；跨项目 `403` |
| 房态流转写操作（`#61`） | `room:status_transition` | 允许 | 拒绝 | 待确认 | 待确认 | 拒绝 | 拒绝 | `#61` AC-1；财务写 `403` |
| 留房定金与抵扣选择（`#62`） | `earnest:manage` | 允许 | 拒绝 | 待确认 | 待确认 | 拒绝 | 拒绝 | `#62` AC-1/2（现金实收归 `#72` 财务） |
| 入住交接单签署（`#63`） | `handover:sign` | 允许 | 拒绝 | 待确认 | 待确认 | 拒绝 | 拒绝 | `#63` AC-1；财务/委托方 `403` |
| 续租发起（`#64`） | `contract:renew` | 允许 | 拒绝 | 待确认 | 待确认 | 拒绝 | 待确认 | `#64` AC-1；财务写 `403`（租客手机端另归 `#21`） |
| 换房发起（`#65`） | `room:exchange` | 允许 | 拒绝 | 待确认 | 待确认 | 拒绝 | 拒绝 | `#65` AC-1；财务写 `403` |
| 提前退租触发（`#66`） | `checkout:initiate` | 允许 | 拒绝 | 待确认 | 待确认 | 拒绝 | 仅本人有效合同允许，余 `403` | `#66` AC-1；财务写 `403` |

- **幂等与字段脱敏红线**：全部写接口强制 `Idempotency-Key >= 16` 字符（缺失/过短返回 `400 IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_TOO_SHORT`）。交接单、历史、定金与换房详情中的租客姓名/手机号/证件号统一经 `@sgx/domain-rules/masking` 脱敏，写回经 `masked-placeholder.ts` 拦截；门锁密码明文严禁落于变更历史或常规列表响应（仅在交接签署当次或授权渠道按 `TBD-RQ004-02` 返回）。

## 4. 业务规则（金额、账期、时区、舍入、边界日期）

### 4.1 金额、精度与账期衔接
- **精度与舍入**：留房定金（默认 `'500.00'`）、月租（`'1200.00'`）、押金（`'1000.00'`）、首日实收（`'4100.00'`）、换房服务费（`'0.00'`）及电表读数（`'12345.60'`/`'12345.6'` 按 `Decimal(14,2)` 收敛）全程调用 `@sgx/domain-rules/money`（`Decimal(14,2)` / 比率 `Decimal(14,4)` / `ROUND_HALF_UP`），严禁浮点运算。
- **账期与押金衔接**：续租（`#64`）产生的新合同沿用 `leasing-rules.ts` 账期规则（签约/起租后每 3 个月一期、第 2 期起提前 15 天交）与 `RQ-003` `resolveRenewalPricing`，新合同不重复生成押金单；定金抵扣复用 `previewTenantReceivable` 单向抵扣语义（`RENT` 或 `DEPOSIT`）。

### 4.2 时区、统一时钟与关键日期边界
- 模块内禁止调用 `new Date()` / `Date.now()`，统一注入 `X-3-6` `ClockPort`（固定业务时钟 `2026-12-08`，业务时区 **`Asia/Shanghai`** UTC+8）；自然日均经 `parseIsoDateStrict` 校验，时间戳存 UTC `timestamptz` 并按 `Asia/Shanghai` 展示与日切，确保 `TZ=UTC` 与 `TZ=Asia/Shanghai` 完全一致。

| 边界编号 | 业务场景（`Asia/Shanghai`） | 确定性判定规则与结果 |
|---|---|---|
| `LIFE-01` | 留房定金抵扣（`#62`） | `monthlyRent='1200.00'`, `deposit='1000.00'`, `earnest='500.00'`：默认 `RENT` 与切换 `DEPOSIT` 签约当天实收均为 `4100.00`，但 `RENT` 抵首期房租（第 1 期净额 `3100.00` + 押金 `1000.00`），`DEPOSIT` 抵押金（第 1 期 `3600.00` + 押金抵扣 `500.00`/应收余额 `500.00`） |
| `LIFE-02` | 续租 30 天窗口（`#64`） | `contract.endDate = '2026-12-09'`：`today = '2026-11-08'`（`diffDays = 31 > 30`）→ `409 RENEWAL_TOO_EARLY`；`'2026-11-09'`（`diffDays = 30`）与 `'2026-12-09'`（到期当天）→ 允许续租；`'2026-12-10'`（已过到期日）→ `409 CONTRACT_EXPIRED` |
| `LIFE-03` | 续租新租期推算（`#64`） | 原合同 `2025-12-10 ~ 2026-12-09`（1 年），续租新合同 `startDate = addDaysIso(endDate, 1) = '2026-12-10'`，`endDate = '2027-12-09'`（`addMonthsClampedUtc(start, 12) - 1d`）；跨零点对齐 `X-3-6` `DATE-07` |
| `LIFE-04` | 提前退租 30 天提前量（`#66`） | `contract.endDate = '2026-12-09'`：`applyDate = '2026-11-09'`（`diff = 30`）→ `earlyTermination = false`；`'2026-11-10'`（`diff = 29`）或 `'2026-12-08'`（`diff = 1`）→ `earlyTermination = true` 且不阻断，提示「距合同到期 N 天，不足提前 30 天」；`'2026-12-09'`（到期日当天）及之后 → `409 CONTRACT_EXPIRED` |

### 4.3 子模块核心业务规则（`#61`–`#66`）
1. **房态防跳态（`#61`）**：仅允许沿合法有向边流转（见 §5.2）；未通过 `#18` 四级审批与结算完成时，`OCCUPIED` 只能转为 `CHECKING_OUT` 而禁止直接转回 `AVAILABLE`，任何非法跳态抛出 `409 ROOM_STATUS_TRANSITION_INVALID`。
2. **留房定金（`#62`）**：默认金额 `500.00` 元（是否可按合同参数调列入 `TBD-RQ004-01`）；同一房间/有效意向周期仅允许一笔 `HELD` 有效定金（重复收返 `409 DEPOSIT_ALREADY_PAID`）；租客反悔置 `FORFEITED`（触发 `DEPOSIT_FORFEITED` 留痕，已收定金不退）；签约确认时 `earnestOffsetMode` 必填（空返 `400 DEPOSIT_OFFSET_MODE_REQUIRED`），已抵扣二次抵扣返 `409 DEPOSIT_ALREADY_OFFSET`。
3. **入住交接单（`#63`）**：须关联已生效合同与非空 `RoomFurnitureItem`（0 行返 `400 HANDOVER_LIST_EMPTY`），逐项确认状态后深拷贝至 `MoveInHandoverItem`；电表读数必传且 `>= 0`（缺失/非法返 `400 METER_READING_REQUIRED`）；每份合同限签一次（重复返 `409 HANDOVER_ALREADY_SIGNED`）。调用 `RQ-002` `DoorLockGatewayPort` 下发密码；门锁网关失败时按 `RQ-002` §4.4 保持 `Room.doorLockStatus` 原态与 `Room.version` 不推进，并在 `MoveInHandover.doorLockStatus` 记 `FAILED_WITH_REMARK`，按 §8 `TBD-RQ004-02` 暂按「允许带原因备注签署并留痕」兜底。
4. **续租免重审与押金转入（`#64`）**：跳过 `RQ-005` 资格重审；调用 `RQ-003` `resolveRenewalPricing` 默认沿用原月租（变更月租/单价受 `RQ-003` `TBD-PRICE-04` 拦截）；校验原合同有效押金未退还（已退返 `409 DEPOSIT_ALREADY_REFUNDED`），将原押金金额直接转入新合同（`newDepositCharge = '0.00'`）；原合同转 `RENEWED`（`#70`）、房态保持 `OCCUPIED`（`RENEW`）。到期前 30 天提醒调度由 `#23` 消费本模块 `renewReminderDate` 与待续租投影。
5. **换房约束与零服务费（`#65`、`#27`）**：仅限「房屋问题」发起换房（非房屋问题或源/目标同房返 `409 EXCHANGE_NOT_ALLOWED`），`houseIssueReason` 必填（空返 `400 EXCHANGE_REASON_REQUIRED`）；开关 `exchangeServiceFeeEnabled` 默认 `false`，服务费恒为 `'0.00'`（传入 `> '0.00'` 返 `400 EXCHANGE_FEE_MUST_BE_ZERO`）。目标房间须处于 `AVAILABLE` 且同项目；换房链状态独立落表，禁止反查审计日志替代。
6. **提前退租触发与 Q-08 分支（`#66`、`#32`）**：依据 `noticeDays < 30` 与申请原因标记 `settlementBranch`（`CONTRACT_EXPIRY` / `EARLY_TENANT_REASON` / `EARLY_HOUSE_ISSUE`）；其中 `EARLY_HOUSE_ISSUE`（Q-08）暂定口径为「押金全退 + 未住房租按天退（`实收 × (D - d) / D`）」，在拍板前强制置 `amountPendingConfirm = true` 并标「金额待确认（Q-08）」，不写死最终退款额；随后原合同流转至终止/退租中、房间转 `CHECKING_OUT` 并触发 `#77`。

## 5. 数据模型与状态机

### 5.1 核心数据表（Prisma + PostgreSQL，严格三级归属）
遵循 `apps/api/prisma/schema.prisma` 红线：含 `projectId`（绝无门店/城市/租户列）；金额/读数 `@db.Decimal(14,2)`；主表带 `version Int @default(0)`；`RoomStatusHistory` 为只追加表；仅存 `P-02` `fileId`：

| 模型 / 表名 | 核心字段与索引约束 | 归属子项与说明 |
|---|---|---|
| `RoomStatusHistory` (`room_status_histories`) | `id` (UUID PK), `projectId` (UUID), `roomId` (FK -> `Room`), `fromStatus` (`RoomStatus`), `toStatus` (`RoomStatus`), `eventType`, `contractId?` (UUID), `checkoutId?` (UUID), `actorType` (`ActorType`), `actorId` (`String`), `actorNameMasked`, `reason`, `idempotencyKey`, `occurredAt` (`Timestamptz(6)`); `@@unique([roomId, idempotencyKey])`, `@@index([projectId, roomId, occurredAt(Asc)])` | `#61` 只追加历史表；防同幂等键重复插入；按 `occurredAt` 升序完整回放 |
| `RoomEarnestDeposit` (`room_earnest_deposits`) | `id` (UUID PK), `projectId` (UUID), `roomId` (FK), `tenantId` (UUID FK -> 承租人 `Tenant.id`，非多租户隔离列), `amount` (`Decimal(14,2)`), `status` (`HELD \| OFFSET \| REFUNDED \| FORFEITED`), `offsetMode?` (`RENT \| DEPOSIT`), `offsetContractId?` (UUID UNIQUE), `forfeitReason?`, `receivedAt` (`Timestamptz`), `settledAt?` (`Timestamptz`), `version` (`Int @default(0)`); `@@index([projectId, roomId, status])` | `#62` 留房定金表；部分唯一索引约束同一房间至多 1 条 `HELD` 记录；反悔置 `FORFEITED`（事件 `DEPOSIT_FORFEITED`） |
| `MoveInHandover` (`move_in_handovers`) | `id` (UUID PK), `projectId` (UUID), `contractId` (UUID UNIQUE), `roomId` (FK), `signedDate` (`Date`), `meterReading` (`Decimal(14,2)`), `doorLockStatus` (`PROVISIONED \| FAILED_WITH_REMARK`), `gatewayRefId?`, `remark?`, `attachmentFileId?` (UUID UNIQUE), `signerId` (UUID), `signerNameMasked`, `signedAt` (`Timestamptz`), `version` (`Int @default(0)`) | `#63` 入住交接单主表；1:1 绑定合同防重复签署，`attachmentFileId` 经 `P-02` `assertAndBindFile` 校验独占 |
| `MoveInHandoverItem` (`move_in_handover_items`) | `id` (UUID PK), `handoverId` (FK -> `MoveInHandover`), `sourceItemId?` (UUID), `name`, `category` (`FURNITURE \| APPLIANCE`), `quantity` (`Int`), `brandModel?`, `condition` (`INTACT \| DAMAGED`), `note?`; `@@index([handoverId])` | `#63` 深拷贝清单明细行；完全隔离后续 `RoomFurnitureItem` 修改 |
| `RoomExchangeChain` (`room_exchange_chains`) | `id` (UUID PK), `projectId` (UUID), `sourceContractId` (UUID UNIQUE), `sourceRoomId` (UUID), `targetRoomId` (UUID), `targetContractId?` (UUID UNIQUE), `checkoutTriggerId?` (UUID), `reasonCategory` (`HOUSE_ISSUE`), `houseIssueReason`, `evidenceFileId?` (UUID UNIQUE), `serviceFee` (`Decimal(14,2) @default(0.00)`), `chainStatus` (`INITIATED \| APPROVED \| SETTLED \| CANCELLED`), `version` (`Int @default(0)`), `createdAt`, `updatedAt`; `@@index([projectId, chainStatus])` | `#65` 显式换房链；部分唯一索引防同一 `targetRoomId` 被多条未结换房链并发占用；`evidenceFileId` 经 `P-02` 校验（`PROPERTY_ATTACHMENT`）；DB `CHECK(service_fee >= 0)`；不反查审计日志 |
| `CheckoutTriggerRecord` (`checkout_trigger_records`) | `id` (UUID PK), `projectId` (UUID), `contractId` (UUID UNIQUE), `roomId` (UUID), `applyDate` (`Date`), `expectedDate` (`Date`), `noticeDays` (`Int`), `earlyTermination` (`Boolean`), `settlementBranch` (`CONTRACT_EXPIRY \| EARLY_TENANT_REASON \| EARLY_HOUSE_ISSUE`), `houseIssueReason?`, `amountPendingConfirm` (`Boolean`), `triggeredByActorType` (`ActorType`), `triggeredByActorId` (`String`), `version` (`Int @default(0)`), `createdAt`; `@@index([projectId, roomId])` | `#66` 提前退租触发记录；向 `#77` 发送入口事件并防重复触发 |

### 5.2 房态状态机与并发事务模式
```text
UNCLEARED ⇄ (RQ-002配完 + RQ-003定价 / 配完回退) ⇄ AVAILABLE (可租)
                                                      │  ▲
                            CHECK_IN (签约/入住)       │  │ COMPLETE_CHECKOUT (仅由 #18/#80 完成触发)
                                                      ▼  │
                                                  OCCUPIED (在租) ──(RENEW 续租同房新合同)──▶ OCCUPIED
                                                      │
                            START_CHECKOUT / START_EXCHANGE / EARLY_TERMINATE
                                                      ▼
                                                CHECKING_OUT (退租中)
```
- **禁止跳态规则**：`AVAILABLE` 禁止直跳 `CHECKING_OUT`；`OCCUPIED` 禁止直跳 `AVAILABLE`；`UNCLEARED` 禁止直跳 `OCCUPIED` 或 `CHECKING_OUT`；`CHECKING_OUT` 仅接受 `#18`/`#80` 结算完成后的 `COMPLETE_CHECKOUT` 回 `AVAILABLE`（未完成审批/退款调用均返 `409 ROOM_STATUS_TRANSITION_INVALID`）。发起换房（`INITIATED`）时源房转 `CHECKING_OUT`、目标房保持 `AVAILABLE` 并由在途换房链部分唯一索引占位，待 `#80` 结清（`SETTLED`）时源房回 `AVAILABLE` 且目标房转 `OCCUPIED`。
- **并发锁顺序（防死锁）**：所有单房状态流转、定金抵扣、交接签署、续租与退租触发，均在单 `prisma.$transaction` 内获取 `SELECT pg_advisory_xact_lock(hashtext('room'), hashtext($roomId))`（与 `RQ-002`/`RQ-003`/`#67` 共锁同一房间键）；**换房（`#65`）同时涉及源房间与目标房间时，先拒绝 `sourceRoomId === targetRoomId`（返 `409 EXCHANGE_NOT_ALLOWED`），再将 `[sourceRoomId, targetRoomId]` 按字典序升序排列，对每个 `$id` 依次执行同一两参锁 `SELECT pg_advisory_xact_lock(hashtext('room'), hashtext($id))`**，确保与单房锁完全互斥且消除双换房交叉死锁。锁内校验 `Idempotency-Key`、源合同与双房 `version` CAS、业务状态与目标房间 `AVAILABLE`（且无其他在途换房链占用）后，同事务写 `RoomStatusHistory` 与 `P-03` `AuditLogWriter.record(tx, event)`，任一失败整事务回滚。

## 6. 接口契约

### 6.1 统一响应包、幂等与领域接口
- 全部 HTTP 路由复用冻结 `apps/api/src/common/http-envelope.ts`，拒绝抛 `DomainHttpException`；金额/面积/电表读数 JSON 全为十进制字符串（拒绝 JSON `number`）；全部写接口校验 `Idempotency-Key >= 16` 字符并标注 `P-03` `@RequireAudit(...)`（幂等重放豁免重复写历史与审计）。

| 子项 | 方法与路径 | 鉴权与前置要求 | 请求体 / 查询参数（Zod 校验） | 成功响应与关键动作 |
|---|---|---|---|---|
| `#61` | `GET /api/v1/rooms/:roomId/status-history` | `SharedPropertyReadAuthGuard` + `room:read` + 项目范围（`TENANT` 仅本人合同房） | 无 | `200`: 按 `occurredAt ASC` 升序返回 `[{ from, to, eventType, actor, reason, at }]` |
| `#61` | `POST /api/v1/rooms/:roomId/status-transitions`（含内部域服务入口） | `SharedStaffAndEntrustAuthGuard` + `room:status_transition` + `Idempotency-Key >= 16` + 锁与 CAS + `@RequireAudit('room:status_change')` | `{ eventType, reason, contractId?, checkoutId?, expectedVersion }` | `200`: 新房态 + 新历史记录（同键重放幂等） |
| `#62` | `POST /api/v1/rooms/:roomId/earnest-deposits` / `POST /api/v1/earnest-deposits/:id/settle` | `SharedStaffAndEntrustAuthGuard` + `earnest:manage` + `Idempotency-Key >= 16` + 锁与 CAS + `@RequireAudit('earnest:manage')` | 收取：`{ tenantId, amount?, remark? }`；处理：`{ action: 'REFUND'\|'FORFEIT'\|'OFFSET', offsetMode?, contractId?, reason, expectedVersion }` | `201` / `200`: 定金状态（含 `DEPOSIT_FORFEITED`）与 `offsetMode` 分账明细 |
| `#63` | `POST /api/v1/contracts/:contractId/handover` / `GET ...` | 写：`handover:sign` + 幂等键 + 锁与 CAS + `@RequireAudit('handover:sign')`；读：`room:read` | `{ signedDate, meterReading, items: [{ sourceItemId, condition, note? }], lockRemark?, attachmentFileId?, expectedRoomVersion }` | `201` / `200`: 不可变 `MoveInHandover` 与深拷贝明细 |
| `#64` | `POST /api/v1/contracts/:contractId/renew` | `contract:renew` + 幂等键 + 锁与 CAS + `@RequireAudit(['contract:renew', 'room:status_change'])` | `{ signDate?, newMonthlyRent?, newUnitPrice?, expectedContractVersion, expectedRoomVersion }` | `201`: 新续租合同（押金转入、`newDepositCharge='0.00'`） |
| `#65` | `POST /api/v1/contracts/:contractId/exchange` / `GET /api/v1/exchange-chains/:id` | 写：`room:exchange` + 幂等键 + 排序双房锁 + CAS + `@RequireAudit(['room:exchange_initiate', 'room:status_change'])` | `{ targetRoomId, reasonCategory, houseIssueReason, serviceFee?, evidenceFileId?, expectedContractVersion, expectedSourceRoomVersion, expectedTargetRoomVersion }` | `201` / `200`: `RoomExchangeChain`（`serviceFee='0.00'`） |
| `#66` | `POST /api/v1/contracts/:contractId/early-termination` | 内部 `SharedStaffAndEntrustAuthGuard`（`TENANT` 走 `#22` 外部入口）+ `checkout:initiate` + 幂等键 + 锁与 CAS + `@RequireAudit(['checkout:early_terminate_trigger', 'room:status_change'])` | `{ expectedDate, reason, houseIssueReason?, expectedContractVersion, expectedRoomVersion }` | `201`: `CheckoutTriggerRecord`（含 `noticeDays`、`earlyTermination`、`settlementBranch`、预警文案） |

### 6.2 业务错误码清单（复用 `P-01`/`P-02`/`RQ-003` 共有码）

| HTTP | `error.code` | 触发场景与对应子项 |
|---|---|---|
| `401` / `403` | `AUTH_UNAUTHORIZED` / `AUTH_FORBIDDEN` | 未登录/失效令牌、`TENANT` 访他房或内部路由、`FINANCE`/`CLIENT_READONLY` 写操作、跨项目探测（禁返 `404`） |
| `400` | `IDEMPOTENCY_KEY_REQUIRED` / `IDEMPOTENCY_KEY_TOO_SHORT` | 写接口缺失 `Idempotency-Key` 或 `< 16` 字符 |
| `409` | `ROOM_STATUS_TRANSITION_INVALID` | `#61` 非法跳态（如未完成审批直接 `CHECKING_OUT -> AVAILABLE`、跳过 `CHECKING_OUT`） |
| `400` / `409` | `DEPOSIT_OFFSET_MODE_REQUIRED` / `DEPOSIT_ALREADY_PAID` / `DEPOSIT_ALREADY_OFFSET` | `#62` 签约抵扣未选方式 / 同房重复收定金 / 重复抵扣（反悔没收状态标记 `DEPOSIT_FORFEITED`） |
| `400` / `409` | `HANDOVER_LIST_EMPTY` / `METER_READING_REQUIRED` / `HANDOVER_ALREADY_SIGNED` | `#63` 房间家具清单 0 行 / 缺电表读数或 `< 0` / 同合同重复签署交接单 |
| `400` | `RENEWAL_RENT_CHANGE_NOT_ALLOWED` | `#64` 续租传入与原合同不等的月租或单价（对齐 `RQ-003` §6.4 与 §8 `TBD-RQ004-03`） |
| `409` | `RENEWAL_TOO_EARLY` / `CONTRACT_EXPIRED` / `DEPOSIT_ALREADY_REFUNDED` | `#64`/`#66` 提前 `> 30` 天续租 / 已过或已至到期日 / 原合同押金已退不可转入 |
| `400` / `409` | `EXCHANGE_REASON_REQUIRED` / `EXCHANGE_FEE_MUST_BE_ZERO` / `EXCHANGE_NOT_ALLOWED` | `#65` 换房未填房屋问题原因 / 服务费 `> 0.00` / 非房屋问题发起换房、源与目标同房或目标房不可用 |
| `409` | `VERSION_CONFLICT` / `CONFLICT` | CAS 版本冲突或同幂等键异载荷冲突（对齐 `#83`） |

> 对接 `P-03` 审计同步约定：`earnest:manage`（收定 `'0.00'->'500.00'`、退还/抵扣/没收 `'500.00'->'0.00'`）与 `contract:renew`（押金转入 `'1000.00'->'1000.00'`）传入 `money`，其余非金额流转传 `money: null`；PR 实施时将 `earnest:manage`、`handover:sign`、`room:exchange_initiate`、`checkout:early_terminate_trigger` 同步补录至 `P-03` `REQUIRED_AUDITED_ACTIONS`。

## 7. 验收标准

以下条款在固定业务时钟 `2026-12-08`（`Asia/Shanghai`）、PostgreSQL 16 真库及「测试-勿用」前缀假数据下验证，严禁 `expect.soft`、`skip`/`todo` 或放宽断言：

- [ ] **AC-1 房态状态机与历史回放（`#61`）**：`测试-勿用·房间 15-01-05` 依次合法流转 `可租 → 在租 → 续租/退租中 → 可租`；非法跳态（含未完成审批直回 `可租`）返回 `409 ROOM_STATUS_TRANSITION_INVALID`；同幂等键重复提交幂等无重复历史；`GET /rooms/:id/status-history` 升序返回 `from/to/actor/reason/at`，空历史返 `[]`，跨项目返 `403 AUTH_FORBIDDEN`，财务/委托方写返 `403`。
- [ ] **AC-2 留房定金与抵扣（`#62`）**：默认 `500.00` 抵房租签约当天实收 `4100.00 = 3600.00 + 1000.00 - 500.00`；切「抵押金」实收仍 `4100.00` 且押金科目抵扣 `500.00`/应收余额 `500.00`；重复收定金返 `409 DEPOSIT_ALREADY_PAID`，反悔转 `FORFEITED`，抵扣方式为空返 `400 DEPOSIT_OFFSET_MODE_REQUIRED`，重复抵扣返 `409 DEPOSIT_ALREADY_OFFSET`；租赁负责人成功、财务写返 `403 AUTH_FORBIDDEN`。
- [ ] **AC-3 入住交接单快照（`#63`）**：`15-01-05` 15 项清单签约签署后深拷贝 `15` 行、落单电表读数 `12345.6` 与门锁开通结果；后续修改 `RoomFurnitureItem` 不影响已签交接单；0 行返 `400 HANDOVER_LIST_EMPTY`，缺电表返 `400 METER_READING_REQUIRED`，重复签返 `409 HANDOVER_ALREADY_SIGNED`。
- [ ] **AC-4 续租免重审与押金转入（`#64`）**：合同 `C-C`（到期 `2026-12-09`、押金 `1000.00`、月租 `1200.00`）于 `2026-11-09`（提前 30 天）发起续租生成 1 年新合同，默认月租 `1200.00`、押金 `1000.00` 转入不重收、免重审资格；提前 31 天（`11-08`）返 `409 RENEWAL_TOO_EARLY`，到期后（`12-10`）返 `409 CONTRACT_EXPIRED`，原押金已退返 `409 DEPOSIT_ALREADY_REFUNDED`。
- [ ] **AC-5 换房约束与提前退租分支（`#65`/`#66`）**：`测试-勿用·退租单-02` 换房强制校验房屋问题原因、服务费恒 `0.00`（`> 0.00` 返 `400 EXCHANGE_FEE_MUST_BE_ZERO`）、无原因返 `400 EXCHANGE_REASON_REQUIRED`、非房屋问题返 `409 EXCHANGE_NOT_ALLOWED`，且显式持久化 `RoomExchangeChain`；`C-C` 于 `2026-12-08` 退租标记 `earlyTermination = true` 并提示距到期 1 天不足 30 天，`2026-11-09`（30 天）不标记、`11-10`（29 天）标记、到期日当天返 `409 CONTRACT_EXPIRED`，`Asia/Shanghai` 跨零点零漂移，租客仅可申请本人合同；Q-08 标「金额待确认」。

| 子项 | 测试层级 | 建议路径与关键用例名 |
|---|---|---|
| `#61` | 单元 + 集成 | `packages/domain-rules/test/room-status-machine.spec.ts`（`it('禁止跳态')`、`it('历史可完整回放')`）；`apps/api/test/room/status-history.spec.ts`（`it('历史按时间升序且含操作人')`） |
| `#62` | 单元 + 属性 | `packages/domain-rules/test/deposit.spec.ts`（`it('默认抵房租实收 4100.00')`、`it('抵押金科目归属且实收不变')`） |
| `#63` | 集成 | `apps/api/test/room/handover-snapshot.spec.ts`（`it('快照不受后续清单修改影响')`、`it('电表读数与门锁结果落单')`） |
| `#64` | 集成 | `apps/api/test/contract/renewal.spec.ts`（`it('续租租金默认不变')`、`it('押金转入不重收')`） |
| `#65` | 单元 + 集成 | `packages/domain-rules/test/room-exchange.spec.ts`（`it('房屋问题原因必填')`、`it('服务费恒为 0.00')`） |
| `#66` | 单元 + 集成 | `packages/domain-rules/test/early-termination.spec.ts`（`it('提前量边界 30/29 天')`）；核心状态机与金额变异测试 ≥ 80% |

## 8. 待确认项

以下未拍板口径在负责人确认前保持「待确认」，严禁写成业务硬断言或以 `skip`/`todo` 进测试：

| 编号 | 待确认项 | 关联 Issue | 确认前兜底约束 |
|---|---|---|---|
| `TBD-RQ004-01` | 留房定金 `500.00` 元是否允许按合同/项目参数调整，定金退还 vs 没收的精确责任边界及现金实收与登记是否分离到财务 | `#62`/`#67` | 默认 `'500.00'` 走参数配置读取；留房定金登记按 `#62` 归 `LEASING`，若现金收款并入财务流则走配置矩阵 |
| `TBD-RQ004-02` | 入住交接单签署时门锁密码下发失败的处理策略（阻断签署 vs 允许带备注签署），以及密码明文交接查看策略 | `#63`/`#58` | 确认前按 `#63` 明确口径「允许填写备注并留痕签署」，历史/列表不输出明文密码 |
| `TBD-RQ004-03` | 续租是否允许在特殊审批下显式调整租金（与 `RQ-003` `TBD-PRICE-04` 联动），及未签署交接单的续租合同处理 | `#64`/`#10` | 默认续租沿用原合同租金且改价返 `400 RENEWAL_RENT_CHANGE_NOT_ALLOWED` |
| `TBD-RQ004-04` | 换房「房屋问题」正式原因枚举与证明材料（是否必传 `P-02` 照片），以及换房服务费开关 `exchangeServiceFeeEnabled` 最终签字 | `#65`/`#27` | 原因使用自由文本 + 最小枚举，`evidenceFileId` 可空；`exchangeServiceFeeEnabled` 默认 `false`、服务费恒 `'0.00'` |
| `TBD-RQ004-05` | Q-08 房间本身问题提前退租最终退款公式与金额（与 `#32`/`#78` 联动），及退租撤回/审批驳回时 `CHECKING_OUT -> OCCUPIED` 恢复路径 | `#66`/`#32`/`#18` | `EARLY_HOUSE_ISSUE` 标记 `amountPendingConfirm = true` 并标「金额待确认（Q-08）」，不写死金额 |
| `TBD-RQ004-06` | 留房定金期间房态是否增设 `RESERVED` 锁定态，以及 §3.2 `BUSINESS_MANAGER`/`REGIONAL_MANAGER`/租客续租矩阵待确认单元格 | `#61`/`#62`/`#51` | 暂以 `RoomEarnestDeposit` 部分唯一索引防双定金，不扩充 4 态枚举；`PENDING` 单元格不硬编码角色 |

## 9. 影响面与回滚方案

### 9.1 影响面与单 PR 拆分计划
- **上下游影响**：消费 `RQ-002`（房源/清单/门锁端口）、`RQ-003`（`resolveRenewalPricing` 与 `PricingStatus` 锁定）、`RQ-005`（签约准入与续租免重审）、`P-01`/`P-02`/`P-03`/`X-3-6`；向 `RQ-006`（`#67`/`#70`）、`#23`（续租到期提醒/30 天退租提前量事件）与 `RQ-011`（`#77`–`#80` 验房/结算/审批/退款完成后单向释放房态）提供稳定契约。
- **单 PR 拆分（每 PR ≤ 400 行、迁移/金额/权限/并发不混提）**：
  1. **PR-1（本 Spec，纯文档）**：仅新增 `docs/specs/RQ-004-room-lifecycle.md`。
  2. **PR-2（纯领域规则与属性测试）**：`packages/domain-rules/src/{room-status-machine,deposit,room-exchange,early-termination}.ts` 及纯单测（无库依赖）。
  3. **PR-3（纯数据库迁移）**：新增 §5.1 的 6 张增量表与唯一/检查约束（不改存量表）。
  4. **PR-4（`#61`/`#62`/`#63` 状态机、定金与交接单 API + 真 PG 集成测试，依赖 CI PG 16 前置 PR）**。
  5. **PR-5（`#64`/`#65`/`#66` 续租、换房链与提前退租触发 API + 真 PG 集成测试，依赖 CI PG 16 前置 PR）**。
  6. **PR-6（前端真实 API 接入）**：`NEXT_PUBLIC_PROTOTYPE_MODE=false` 时接通 `/rooms`、`/contracts/new`、`/checkouts/new` 并同步更新前端选择器测试。

### 9.2 回滚方案
- **Spec 与代码回滚**：纯文档与按 PR 拆分的领域/后端模块均收口独立路径，直接 `git revert` 对应 PR 即可零副作用回滚（不改冻结路径；若删除只增不减测试目录文件须先获负责人 `allowlist.json` 批准）；6 张 Prisma 表均为纯增量表，回滚代码后保留空表无副作用，清理走独立迁移 PR；CloudBase 测试环境切回 `NEXT_PUBLIC_PROTOTYPE_MODE=true` 或上一云托管版本并复跑冒烟验证（`/` 跳转 `/dashboard`、`/dashboard`、`/favicon.ico` 与 `X-Robots-Tag: noindex, nofollow`）。
