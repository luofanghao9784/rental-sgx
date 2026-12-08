# 时光序保租房 · 设计规范

本文件记录 `apps/web` 的视觉与交互基线。改设计令牌只改 `src/app/globals.css` 的 `:root`，改 Tailwind 桥接只改 `tailwind.config.ts`，不要在页面里写死颜色与圆角。

## 方向

参考 mengine-rental 的冷蓝 SaaS 工作台语言，但按本系统信息量重新校准：浅蓝灰画布、白色卡片、细边框与柔和层级阴影，主色只服务「当前选择、主按钮、链接」三类含义；密度高但不牺牲可读性。

## 颜色（CSS 变量，前缀 `--mw-`）

| 语义 | 值 | 用途 |
| --- | --- | --- |
| primary | `#245ce5` | 主按钮、选中态、链接 |
| primary-hover / active | `#1949c7` / `#12389e` | 交互反馈 |
| primary-soft / soft-2 | `#e4eeff` / `#c9daff` | 选中底色、边框 |
| selected-bg / selected-ink | `#e4eeff` / `#185bb1` | 导航与页签选中 |
| canvas | `#f4f6fb` | 工作区画布 |
| surface / muted / subtle | `#ffffff` / `#f2f5fb` / `#fafbfd` | 卡片、井、斑马纹 |
| ink / ink-2 / ink-3 / ink-4 | `#191b2e` / `#4f5368` / `#717a8c` / `#aeb6c6` | 正文/次级/提示/禁用 |
| border / border-strong | `#dce4ec` / `#c3d0e2` | 分隔与控件边框 |
| success | `#0f9d63`（bg `#e7f8f0`） | 可租、已完成 |
| warning | `#e08b00`（bg `#fff5e3`） | 待确认、待采集 |
| danger | `#e04b57`（bg `#fdeef0`） | 逾期、超限 |
| info | bg `#eaf1ff` / border `#c9daff` | 在租、提示 |

画布与登录页环境光用极低透明度蓝/青径向渐变（`.mw-workspace-bg`、`.sgx-login-canvas`），不得使用大面积高饱和渐变。

## 字体与字号

- 字族：`Inter` → `SF Pro Text` → `PingFang SC` → 系统无衬线；标题同栈。
- 正文 13.5px（行高 1.55），表格 13px，标签/提示 12px，页标题 22px（工作台主标题 24px），统计卡数值 24px。
- 数字一律 `tabular-nums`；金额用 `Money` 组件，不手写格式化。

## 布局

- 顶栏 60px（玻璃：`rgba(255,255,255,.82)` + blur 18px），侧栏 232px（半透明白 + blur 24px），页签条 44px。
- 内容区 `max-w-[1680px]`，`:root` 间距以 4/8px 为基准；页面外壳统一 `PageHeader` + `SectionCard`，卡片圆角 12px。
- 房态/状态色块必须同时给文字（`RoomStatusPill`/`StatusPill`），不得只靠颜色。

## 组件基线

- `PageHeader`：22px 标题 + 蓝色竖线 + 可选徽标/操作；副标题 13px。
- `SectionCard`：白卡、12px 圆角、`--mw-shadow-card`；标题 15px。
- `StatCard`：白卡 + 右上角 34px 图标块（`mw-icon-tile`），数值 24px。
- `StatusPill`：圆角胶囊，按 tone 取语义色；`PendingBadge` 固定 warning 文案。
- `mw-btn`：高 34px、圆角 8px，主按钮实心主色 + 柔和投影；次按钮白底细边框。
- `mw-input`：高 34px、圆角 8px，focus 用 `0 0 0 3px rgba(36,92,229,.14)`。
- 表格：表头 `#f8fafc`/`#334155`、12.5px 加粗，行内 13px，悬停 `#f5f9ff`；列表页统一工具栏 + 表体 + 分页结构。

## 动效

- 时长 140/200/260ms，缓动 `cubic-bezier(.22,1,.36,1)`；只做透明度与 2–8px 位移，不做弹跳。
- 页面进入：`.mw-page-enter` 淡入 + 页头 4px 上浮；列表 `.mw-stagger` 以 16–24ms 间距错峰。
- 卡片悬停：上浮 2px + 阴影加深；浮层（抽屉/弹窗/toast）位移 + 淡入 ≤200ms。
- `prefers-reduced-motion: reduce` 下关闭全部关键帧与过渡（见 globals.css 末尾）。

## 登录页

- 日间：冷蓝画布 + 细网格 + 蓝色光晕（`.sgx-login-canvas`），白色玻璃卡片 `--lg-glass`；夜间：深蓝黑画布 + 同结构。
- 主 CTA 使用 `--lg-cta-bg: #245ce5`；不再使用 3D 楼体插画。
- 登录与「演示角色」两种卡片视图共用尺寸，切换不跳布局。

## 约束

- 不改口径与业务规则；「待确认/待采集」状态必须保留。
- 不引入图片/字体外部 CDN；不新增第三方动效库。
- 所有页面改动必须保持既有 `data-testid` 与文案，测试只增不减。