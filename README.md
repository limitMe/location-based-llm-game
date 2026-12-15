# 一图，一令，一回合 · P0 实现

基于位置的回合制 LLM 游戏框架。需求与架构基线见 `docs/initial_prompt.txt` 与 `docs/architecture-review.html`；本仓库按其中推荐的默认技术栈实现了 **P0：身份与地图** 的垂直切片。

- 设计基线：模块化单体 API + 独立 Worker（P1/P2 接入）+ PostgreSQL（Drizzle ORM）+ React/Vite/MapLibre Web
- 当前完成：**P0**（monorepo 与契约包、数据库迁移、ThemeRegistry 最小清单、设备/会话、围栏认领、可信设备配对/撤销、状态快照与 SSE、定位门禁、全屏地图壳、底部抽屉、设备管理）
- 尚未实现（按路线图留给后续）：回合状态机与指令/确认、pg-boss 截止调度、Validator/Reducer/FakeModelProvider（P1）；真实 LLM 接入（P2）；完整主题与部署加固（P3/P4）

## 目录结构

```
.
├─ apps/
│  ├─ api/                 Fastify API：身份、认领、配对/撤销、快照、SSE、CLI、PGlite 测试
│  └─ web/                 React + Vite + TypeScript + MapLibre GL JS 竖屏 Web 客户端
├─ packages/
│  ├─ contracts/           Zod 契约（请求/响应/SSE/Problem Details）→ OpenAPI + 生成 TS 类型/客户端
│  ├─ core/                UUIDv7、会话令牌、配对码、围栏几何（点包含/圆转多边形/重叠检测）
│  ├─ themes/              ThemeRegistry + 两套主题最小清单（三国割据 / 余烬据点）与历法/属性校验
│  └─ db/                  Drizzle schema + SQL 迁移（含 P1 预留表） + PostgreSQL/PGlite 适配
├─ examples/               init-game JSON 示例（可直接用于自定义真实围栏）
├─ scripts/e2e-p0.mjs      Playwright 真实 Chrome 390×844 竖屏 P0 验收脚本
├─ docs/                   需求与架构审阅文档
└─ data/                   本地 PGlite 数据目录（已 gitignore）
```

## 快速开始（本地，零外部依赖）

要求：Node.js ≥ 20.12、pnpm ≥ 10；依赖安装已通过 `pnpm-workspace.yaml` 的 `allowBuilds` 放行 esbuild。

```powershell
pnpm install
Copy-Item .env.example .env
# 编辑 .env：至少把 SESSION_SECRET / PAIRING_SECRET 换成长随机串；
# 本地演示可保留注释里的 PGLITE_DATA_DIR=../../data/pglite（不设 DATABASE_URL 即使用内嵌 PGlite）。

# 1) 初始化演示局（自动执行迁移）；输出 Game ID 与访问地址
pnpm db:seed-demo
# 也可以指定主题或中心点：
#   pnpm --filter @geo/api cli -- seed-demo --theme zombie-outbreak --center 31.2304,121.4737

# 2) 终端 A：启动 API（默认 127.0.0.1:3000）
pnpm dev:api

# 3) 终端 B：启动 Web（默认 http://localhost:5173，已代理 /api）
pnpm dev:web
```

打开 `http://localhost:5173/?game=<Game ID>`。演示局在中心点周围 170 m 处放置了三个互不重叠的认领围栏（半径 55 m，分别对应三名玩家），并在约 420 m 外布置了城池与部队。

- `http://localhost` 属于安全上下文，可在桌面 Chrome 中直接授权定位；要模拟围栏内定位，可用开发者工具 Sensors / 位置模拟，或使用下方的 Playwright E2E 脚本（自带模拟定位）。
- **真实手机**必须通过 **HTTPS** 访问才能获得地理定位权限（`localhost` 在手机上无效）。P0 未包含 Caddy/compose 部署（P4），真机测试请用隧道/反代提供 HTTPS。浏览器定位本质是客户端自述，围栏不是反作弊边界。
- 使用真实 PostgreSQL：在 `.env` 设置 `DATABASE_URL=postgres://user:pass@host:5432/db`；API 启动与 CLI 都会幂等执行 `packages/db/migrations/*.sql`。

### 自定义游戏（真实围栏）

```powershell
pnpm --filter @geo/api cli -- init-game ..\..\examples\init-game.example.json
pnpm --filter @geo/api cli -- list-games
```

`examples/init-game.example.json` 展示完整格式：玩家席位（`unclaimed` 必须有围栏，支持 `circle` 或 `polygon` GeoJSON；不同未认领席位的围栏不允许重叠或接触）、城池、单位、物品、初始属性与 `currentState`。种子中的属性字典按键校验：缺省键取主题默认值，未知键、越界、小数、非有限数字一律拒绝（不静默截断）。

## 常用命令

| 命令 | 作用 |
| --- | --- |
| `pnpm build` | 按依赖顺序构建全部包与应用 |
| `pnpm typecheck` | 全部包类型检查 |
| `pnpm test` | 构建后运行全部包测试（contracts/core/themes/API 集成测试，使用内存 PGlite） |
| `pnpm contracts:generate` | 由 Zod 重新生成 `packages/contracts/openapi.json` 与 `src/generated/schema.ts` |
| `pnpm db:migrate` | 执行数据库迁移 |
| `pnpm db:seed-demo` | 创建演示局（默认三国主题） |
| `pnpm --filter @geo/db generate` | schema 改动后生成新的 Drizzle SQL 迁移 |
| `pnpm --filter @geo/web build` | Web 生产构建（tsc + Vite） |
| `pnpm e2e:p0 -- <gameId> [fenceLat,fenceLng]` | 对运行中的 API+Web 执行真实浏览器 P0 验收（需全新演示局；默认使用系统 Chrome，路径可用 `CHROME_PATH` 覆盖） |

## 环境变量

见 `.env.example`。API 会依次读取当前目录 `.env` 与仓库根 `.env`（已存在的环境变量优先）。

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `DATABASE_URL` | 未设置 → PGlite | PostgreSQL 连接串；设置为 `pglite` 或留空使用内嵌 PGlite |
| `PGLITE_DATA_DIR` | 内存 | PGlite 数据目录（相对路径以 `apps/api` 为 cwd；自动创建目录） |
| `SESSION_SECRET` / `PAIRING_SECRET` | 必填 | 会话 HMAC 与配对码派生/哈希密钥，长度 ≥ 16 |
| `SESSION_TTL_SECONDS` | `3600` | 短期会话有效期；令牌只保存在浏览器内存 |
| `PAIRING_TTL_SECONDS` / `PAIRING_MAX_TTL_SECONDS` | `600` / `1800` | 配对码默认/最大有效期 |
| `IDEMPOTENCY_TTL_SECONDS` | `86400` | 幂等键记录保留时间 |
| `SSE_HEARTBEAT_MS` | `15000` | SSE 心跳间隔 |
| `WEB_ORIGIN` | 未设置 | Web/API 不同源时精确匹配的 CORS 来源；同源部署无需设置 |
| `RATE_LIMIT_ENABLED` | `true` | 进程内固定窗口限流（注册、会话、认领、兑换、生成配对码） |
| `LOGGER` / `LOG_LEVEL` | 非 test 环境开启 / `info` | Fastify 结构化日志；已脱敏 Authorization、Cookie、Idempotency-Key |

## 已实现的 API（前缀 `/api/v1`）

请求、响应、SSE 事件与错误码全部在 `packages/contracts` 以 Zod 声明，生成 `openapi.json` 与 `openapi-typescript` 类型；Web 通过 `GameApi` 类型化客户端调用，不手写第二套 DTO。

| 方法与路径 | 鉴权 | 说明 |
| --- | --- | --- |
| `POST /devices` | 无 | 注册未绑定浏览器设备（绑定到 `gameId`），返回只显示一次的随机凭证；服务端只存 SHA-256 |
| `POST /sessions` | 无 | 设备凭证换短期会话令牌与当前绑定玩家（未绑定为 `null`） |
| `GET /games/{gameId}/public` | 无 | 公开游戏信息、主题表现子集清单与认领精度/新鲜度策略 |
| `POST /games/{gameId}/claim` | 设备会话 | 原子围栏认领；已绑定设备幂等返回本人且不读取围栏；失败统一 `409 CLAIM_UNAVAILABLE`；支持 `Idempotency-Key` |
| `GET /games/{gameId}/state` | 已绑定 | 完整快照：我、全部实体、`current_state`、history 分页（`historyLimit`/`historyBeforeTurn`）、回合/确认计数、阶段、`deadlineAt`、`serverTime`、`stateVersion`、主题清单 |
| `GET /games/{gameId}/events` | 已绑定 | SSE 流：`Authorization: Bearer` + `Last-Event-ID` 重放；缺口/服务重启返回 `resync`；会话到期断开 |
| `GET /games/{gameId}/me/devices` | 已绑定 | 列出当前玩家的可信设备（不含凭证/哈希） |
| `POST /games/{gameId}/me/device-pairings` | 已绑定 | 签发一次性短时配对码（默认 10 分钟，Crockford Base32 `XXXX-XXXX`）；支持幂等键；明文不落库，由服务端密钥与记录 id 确定性派生 |
| `POST /games/{gameId}/device-pairings/{code}/redeem` | 设备会话 | 新浏览器兑换配对码成为同一玩家可信设备；错误/过期/已用/签发设备已撤销统一 `400 PAIRING_CODE_INVALID` |
| `DELETE /games/{gameId}/me/devices/{deviceId}` | 已绑定 | 撤销设备并立即吊销其全部会话与 SSE 连接；最后一台返回 `409 LAST_DEVICE` |
| `GET /health` | 无 | 存活检查 |

错误采用 RFC 9457 `application/problem+json`，带稳定业务码：`VALIDATION_ERROR`、`UNAUTHENTICATED`、`SESSION_EXPIRED`、`DEVICE_REVOKED`、`GAME_NOT_FOUND`、`DEVICE_NOT_FOUND`、`DEVICE_UNBOUND`、`DEVICE_ALREADY_BOUND`、`CLAIM_UNAVAILABLE`、`PAIRING_CODE_INVALID`、`LAST_DEVICE`、`IDEMPOTENCY_CONFLICT`、`RATE_LIMITED`、`PAYLOAD_TOO_LARGE`、`NOT_FOUND`、`INTERNAL_ERROR`（以及 P1 预留的 `TURN_CLOSED`、`REVISION_CONFLICT`）。

### 关键行为

- **认领**：事务内先锁游戏行，再校验定位精度（≤ `claimMaxAccuracyMeters`，默认 50 m）、新鲜度（`capturedAt` 不早于 30 s 且不超前 5 s），锁定未消耗围栏并按多边形包含判定（边界算命中）。玩家 `unclaimed → active`、消耗围栏、建立唯一设备绑定、`stateVersion + 1` 在同一事务提交。并发/重复访问同一围栏只有一个成功。
- **离开围栏**：绑定一旦建立只按设备识别，不再读取围栏或位置。
- **配对**：新设备注册自身未绑定身份后兑换配对码；签发设备被撤销后其未使用配对码立即失效；同一设备已绑定其他玩家返回 `DEVICE_ALREADY_BOUND`，已绑定同一玩家时幂等成功且不重复绑定。
- **撤销**：更新设备与绑定 `revokedAt`，`stateVersion + 1`，先广播 `device.revoked` 再关闭被撤销设备的 SSE 连接；其后续 HTTP 请求与重新换会话均返回 `401 DEVICE_REVOKED`。
- **幂等**：`claim`、`pairing create`、`redeem` 在游戏行锁事务内检查/写入 `idempotency_keys`；相同键+相同请求重放原结果且不重复产生副作用；相同键不同请求体返回 `409 IDEMPOTENCY_CONFLICT`。
- **SSE**：事件只用于通知前端重拉快照，不承载指令正文。`player.joined`、`device.paired`、`device.revoked` 已由 P0 操作产生；`turn.*` / `orders.confirmed` 契约已定义待 P1 发出。事件 id 为 `<进程 epoch>-<序号>`，每局保留最近 256 条环形缓冲；`Last-Event-ID` 属于旧 epoch 或已被缓冲淘汰时下发 `resync`。
- **隐私**：围栏几何、设备凭证/哈希、配对码哈希永不出现在快照、SSE 事件或公开接口中；日志不记录原始坐标与令牌。

## 主题包（P0 最小清单）

`packages/themes` 注册两套带版本主题，由 `ThemeRegistry` 按 `(themeId, themeVersion)` 解析；`@geo/themes/public` 是浏览器安全入口，只导出公开清单。

| 主题 | 术语 / 历法 | 单位类型 / 稀有度 | 属性示例 | 地图皮肤 |
| --- | --- | --- | --- | --- |
| `three-kingdoms` `0.1.0` | 诸侯、城池、部队、物资；`190-01-01` → 初平元年 · 春，每回合 +3 月 | 主将/骑兵/步兵/弓兵；普通/精良/传世 | 兵力、忠诚、武力、城防、粮草、民心 | 宣纸色 + CARTO Positron + 暖色滤镜 |
| `zombie-outbreak` `0.1.0` | 幸存者领袖、据点、小队、物资；`2026-01-01` → 爆发后第 0 天，每回合 +7 天 | 首领/搜救队/民兵/工程组；常见/稀缺/军用 | 防御、弹药、燃料、食物、感染风险、士气 | 夜间冷青 + CARTO Dark Matter + 青色滤镜 |

公开清单包含术语、单位类型、稀有度、属性显示名/单位、地图样式 URL、配色与皮肤；服务端另有 L1 规则 Prompt、属性默认值/范围/整数约束、日历与不变量占位。测试保证公开清单不含 Prompt/不变量/操作白名单，且公开属性标签与服务端规则一致。引擎核心无主题分支；`seed-demo --theme zombie-outbreak` 可直接用同一套 API 与前端跑通。

## Web 前端（竖屏触控）

- **定位门禁**：检查安全上下文（HTTPS 或 localhost）与 Geolocation 权限；拒绝时展示逐步授权引导与重试，**不使用 IP 粗定位降级**，未授权前不渲染地图/游戏内容；已绑定设备权限已授权但室内无 fix 仍可进入（Chromium 通过 Permissions API 判定；Safari 无该 API 时在显式尝试后提供“已授权但无信号，直接进入”）。
- **设备身份**：设备凭证存 IndexedDB；会话令牌只在内存（Zustand，不持久化）。普通 HTTP 401 自动用设备凭证换新会话并重试一次；`DEVICE_REVOKED` 或收到针对本设备的 `device.revoked` 事件时立即清空会话、删除已撤销凭证、注册新的未绑定设备并退回认领/配对页。
- **认领 / 配对页**：门禁通过后自动用已有的新鲜高精度定位尝试一次认领；否则按钮获取一次新定位。精度/新鲜度本地预检，服务端失败只展示统一文案；配对码输入自动格式化并在服务端做同形字符归一化（O→0、I/L→1）。
- **全屏地图壳**：MapLibre GL JS 占满 `100dvh`；`dragRotate`/旋转手势关闭；支持单指拖动、双指缩放；底图样式 URL 来自主题清单，底图加载失败时保留主题化 CSS 地图纹理与全部覆盖层。城池/部队用 44×44 可点击 DOM Marker 绘制（都城徽标、势力色、我方高亮、选中高亮；驻城部队呈扇形排布避免遮挡城池；野外单位按经纬度落点）。顶部显示游戏内时间/回合/阶段、连接状态与当前玩家，提供“回到我的位置”（请求新定位，失败时可回退上次定位）与“设备”入口。所有动态文本均以文本节点渲染，不使用 `innerHTML`。
- **底部抽屉**：可拖动/点击把手的三个停靠位（收起/半开/全开）；默认展示世界概览（我的玩家卡、`current_state` 叙事/关键事实/未决之事、城池目录）；点击地图或列表中的城池/部队/物品展示主题化属性、归属、驻扎/携带关系与跳转；只有自己的部队出现“下达指令”（当前显示 P1 开放说明，不伪造可编辑状态）。地图空白处轻点收起抽屉并取消选中。遵守 `safe-area-inset-*`。
- **设备管理**：生成/重新生成一次性配对码并显示基于服务器时钟的倒计时；列出可信设备（当前设备、绑定方式、绑定/最近活跃时间）；撤销需二次确认，最后一台禁用撤销；撤销当前设备后立即退出。
- **横屏/宽屏**：仅显示“请竖屏使用”覆盖层，不维护第二套桌面布局。
- **实时同步**：`fetch()` 流式读取 SSE（携带 `Authorization`，不把令牌放 URL），`Last-Event-ID` 重连与指数退避；任何事件/`resync`/重连成功都只触发快照与设备列表失效重拉，不做世界状态乐观更新；所有倒计时使用 `serverTime` 偏移。

## 测试与验收

```powershell
pnpm test          # 构建 + 全部单元/集成测试
pnpm typecheck
```

- `packages/contracts`：SSE 帧/解析（任意分片、多行 data、CRLF）、事件契约、Problem Details、OpenAPI 生成漂移检查。
- `packages/core`：UUIDv7、会话令牌签名/过期/篡改、配对码派生/归一化/哈希、圆形/多边形围栏边界、重叠/包含/接触检测、Haversine。
- `packages/themes`：注册表版本解析与深拷贝、公开清单不泄露服务端内容、两套历法格式化/步进/月末/闰年、属性默认值填充与无截断校验。
- `apps/api`（内存 PGlite，真实 SQL 迁移与 HTTP/SSE）：设备哈希存储与会话、未绑定拦截、围栏认领成功/重复/失败（精度、过期、未来时间、围栏外）、已绑定离场识别、幂等重放与冲突、快照字段与秘密排除、history 分页、SSE 事件/重放/resync/连接关闭、配对码一次性/过期/签发者撤销/幂等/异玩家设备、最后一台保护与即时撤销、不重叠围栏与属性校验、history 只追加触发器、DB CHECK 约束、限流、僵尸主题端到端。
- `scripts/e2e-p0.mjs`（Playwright，系统 Chrome，390×844 ×2 触控模拟定位）：完整跑通“GPS 认领 → 地图/抽屉/部队指令占位 → 设备页生成配对码 → 第二个新浏览器认领失败 → 配对成功 → SSE 更新设备列表 → 撤销 → 被撤销浏览器自动退回配对页并提示 → 主设备刷新后仍被识别 → 拒绝定位门禁页”，并输出截图供人工检查。

真机/部署时建议再把 `pnpm --filter @geo/web build` 产物经同源反代 `/api` 提供，并在 HTTPS 下复核定位授权。

## P0 边界与已知限制

- 回合令、指令草稿/确认、结算 Worker、LLM 裁决属于 P1/P2：对应数据库表已建好，API 尚未暴露相关写接口；“下达指令”只是 P1 占位说明。
- SSE 事件总线、事件缓冲与限流器是单 API 实例进程内实现；多实例部署需替换为数据库/消息广播（架构文档已列为后续方向）。
- 管理操作目前只有 CLI 的 `migrate` / `seed-demo` / `init-game` / `list-games`；失败回合重试、重置设备等管理 CLI 随 P1/P4 补齐。
- 前端不包含 PWA Service Worker（路线图可选项）与桌面布局；横屏/宽屏仅提示竖屏使用。
- 围栏匹配是朋友局默认分配机制，不能防开发者工具伪造定位；未包含原生证明。
