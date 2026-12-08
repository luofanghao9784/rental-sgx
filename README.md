# rental-sgx

时光序保租房管理系统 —— 面向保租房委托运营场景的独立系统。

## 项目定位

- **使用方**：运营团队（租赁 / 物业 / 财务 / 管理）、租客（手机端）、委托方（只读）
- **业务链条**：房源整备 → 招租与资格审核 → 签约与备案 → 在租管理 → 退租结算 → 物业服务
- **交付目标**：M0 原型 2026-12-08，M1 交付 2026-12-15

## 需求范围（13 条）

| 编号 | 需求 |
|---|---|
| RQ-002 | 房源档案（项目—楼栋—房间三级） |
| RQ-003 | 租金与定价规则 |
| RQ-004 | 房态全流程（入住 / 续租 / 换房 / 退租） |
| RQ-005 | 租客登记与资格审核 |
| RQ-006 | 合同与备案 |
| RQ-007 | 纸质合同件领用流转 |
| RQ-008 | 账单、收款、催缴、发票、委托方应付 |
| RQ-009 | 智能电表 |
| RQ-010 | 报修 |
| RQ-011 | 退租结算 |
| RQ-012 | 委托方只读账号 |
| RQ-013 | 业绩核算 |
| RQ-014 | 租客手机端 |

## 技术方向

- pnpm Monorepo + TypeScript
- **前端**：Next.js 15 App Router / React 19 / Tailwind / TanStack Query
- **后端**：NestJS 11 + Fastify / Prisma / Zod
- **存储**：PostgreSQL 16 + Redis
- **金额**：全程 Decimal.js，禁止浮点；账务写操作需 advisory lock + 乐观锁 + 幂等键
- **测试**：Vitest

## 工程红线

- 手机号、证件号、姓名等只能用统一脱敏工具函数，不得自写掩码逻辑
- 不得从脱敏或掩码文字反推原文
- 不提交密码、token 或真实个人数据，也不得写入日志
- 假数据统一加「测试-勿用」前缀
- 金额全程 Decimal.js：金额 `Decimal(14,2)`、比率 `Decimal(14,4)`、`ROUND_HALF_UP`
- 账务写操作必须 `pg_advisory_xact_lock` + version CAS；写接口强制幂等键（≥16 字符）

完整约定见 [AGENTS.md](./AGENTS.md)。

## 目录结构

```
rental-sgx/
├── apps/
│   ├── api/                 # NestJS 11 + Fastify + Prisma（当前只有健康检查）
│   │   ├── prisma/          # schema.prisma（暂无模型，字段口径写在文件头注释里）
│   │   ├── src/common/      # 统一响应包、异常映射、Prisma 服务
│   │   └── test/
│   └── web/                 # Next.js 15 App Router + Tailwind + TanStack Query
│       ├── src/app/         # 路由与页面
│       ├── src/components/  # 通用组件与工作台外壳
│       ├── src/lib/         # api 客户端、会话、CSV 导出
│       └── test/
├── packages/
│   └── domain-rules/        # 金额、租约规则、规则继承、脱敏占位、逾期费
├── scripts/
│   ├── ci/                  # 守卫脚本与其自测
│   └── test-integrity/      # 独立的测试完整性检查与其自测
├── .github/                 # CI、Issue 模板、PR 模板
├── docker-compose.yml       # 本地 PostgreSQL 16 + Redis 7
├── eslint.config.mjs
├── pnpm-workspace.yaml
└── tsconfig.base.json
```

## 本地启动

前置：Node ≥ 22、pnpm 9.15.0（`corepack enable` 可自动切换）。

```bash
pnpm install

# 起 web（默认 http://127.0.0.1:3000），原型模式下无需后端与登录
pnpm dev

# 起 api（默认 http://127.0.0.1:4000），健康检查 GET /api/v1/health
pnpm dev:api
```

原型模式默认开启（`NEXT_PUBLIC_PROTOTYPE_MODE` 不为 `false` 时），页面使用带「测试-勿用」前缀的假身份与假数据；
关掉它（`NEXT_PUBLIC_PROTOTYPE_MODE=false`）后前端会去请求 `GET /api/v1/auth/me`，需要真实登录链路。

需要数据库时：

```bash
pnpm db:up        # docker compose 起 PostgreSQL 16 + Redis 7
pnpm db:generate  # 生成 Prisma client
pnpm db:migrate   # prisma migrate dev
pnpm db:down
```

## 腾讯云 CloudBase 在线预览与测试部署

腾讯云 CloudBase 云托管（服务 `rental-sgx-web`）为本项目**唯一官方测试环境**，根目录的 [Dockerfile](Dockerfile)、[.dockerignore](.dockerignore) 与 [cloudbaserc.json](cloudbaserc.json) 已按 Monorepo Next.js 15 `standalone` 模式配置就绪，完整支持动态路由、SSR 与 `/api/*` 服务端转发（`apps/web/vercel.json` 仅作备选配置保留）。

- **控制台 Git 自动部署（推荐，合并即上线）**：在 CloudBase 云托管控制台 `rental-sgx-web` 服务部署配置中关联 GitHub 仓库 `luofanghao9784/rental-sgx`（分支 `main`、构建目录 `.`、Dockerfile 路径 `Dockerfile`、端口 `3000`），并勾选「开启自动部署」。
- **CLI 纯净包部署（备选）**：禁止直接上传含 `.next` / `node_modules` / `dist` 的本地工作区，务必先用 `git archive` 导出纯净源码包再部署：
  ```bash
  npx -y @cloudbase/cli login
  git archive --format=tar HEAD | tar -x -C /tmp/sgx-cloudbase-src
  npx -y @cloudbase/cli cloudrun deploy -e <TCB_ENV_ID> -s rental-sgx-web --source /tmp/sgx-cloudbase-src --port 3000 --open-access-types PUBLIC --force --wait
  rm -rf /tmp/sgx-cloudbase-src
  ```
- **部署后冒烟校验（强制）**：每次合并 `main` 并发布到测试环境后，执行冒烟脚本验证路由与防收录头：
  ```bash
  pnpm smoke:staging -- --url https://<你的测试环境域名>
  # 或 STAGING_URL=https://<你的测试环境域名> pnpm smoke:staging
  ```
- **环境变量**：
  - **原型预览阶段**：无需配置（默认开启原型模式，全部使用带「测试-勿用」前缀的假数据）。
  - **M1 接入真实后端后**：构建期传入 `NEXT_PUBLIC_PROTOTYPE_MODE=false` 与 `API_INTERNAL_URL=https://<后端内网或域名>`（`apps/web/next.config.ts` 会将 `/api/*` 自动代理转发至后端）。
- **安全约束**：已通过 [apps/web/next.config.ts](apps/web/next.config.ts) 对全路由返回 `X-Robots-Tag: noindex, nofollow` 禁止搜索引擎收录；严禁在测试环境录入真实个人数据或提交任何 CloudBase 环境 ID、凭证文件（如 `auth.json`）。

## 检查命令

```bash
pnpm lint          # eslint --max-warnings 0
pnpm typecheck     # 各包 tsc --noEmit
pnpm test          # domain-rules + web + api + deploy 脚本单测
pnpm test:guards   # 守卫与测试完整性脚本的自测
pnpm guards        # 本地跑一遍守卫（需要可比较的 base）
pnpm smoke:staging # 对测试环境执行部署后冒烟校验（需 --url 或 STAGING_URL）
pnpm build         # domain-rules + api + web 构建
```

## 开发流程

1. 在 GitHub 上开 Issue（需求 / 缺陷 / 任务模板），补齐里程碑与优先级标签。
2. 从 `main` 切分支，命名 `feat/<issue号>-<简述>`、`fix/<issue号>-<简述>` 或 `chore/<issue号>-<简述>`。
3. 提交并推送后开 PR：标题与正文用简体中文，正文第一行 `Closes #<issue>`，其余按 PR 模板的 6 个二级标题填写。
4. 等 CI 全绿（CI、Test integrity、Test integrity self-test 三个 workflow）。
5. CI 全绿且按 `AGENTS.md` 完成自查后，由 Agent 执行 squash 合并并同步推进测试环境发布；用户仅提需求并在测试环境中验收结果。任何人都不直推 `main`。

守卫会拦住的行为包括：改冻结路径、删除或弱化断言、跳过测试、加重试或拉长超时、新增自写掩码字面量、空提交、PR 描述缺标题或缺 `Closes #<issue>`。

## 状态

工程基建已落地，业务模块开发进行中。
