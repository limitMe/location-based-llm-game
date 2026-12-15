# 一图，一令，一回合 · P2 真实 LLM 裁决实现

基于位置的回合制 LLM 游戏框架。需求与架构基线见 `docs/initial_prompt.txt` 与 `docs/architecture-review.html`；本仓库按其中推荐的默认技术栈实现了 **P0：身份与地图**、**P1：回合闭环** 与 **P2：真实 LLM 裁决** 的垂直切片。

- 设计基线：模块化单体 API + 独立 Worker + PostgreSQL（Drizzle ORM）+ pg-boss + React/Vite/MapLibre Web
- 当前完成：**P0**（monorepo 与契约包、数据库迁移、ThemeRegistry 最小清单、设备/会话、围栏认领、可信设备配对/撤销、状态快照与 SSE、定位门禁、全屏地图壳、底部抽屉、设备管理）
- 当前完成：**P1**（`FROZEN → COLLECTING → RESOLVING → FAILED/下一回合` 状态机、草稿乐观锁 `revision`、待命/全确认提前结算/截止封存、pg-boss 截止与裁决任务、输入快照哈希与幂等、Validator + Reducer + FakeModelProvider、失败不落库与同快照重试、前端指令面板/倒计时/战报/历史/`current_state` 展示）
- 当前完成：**P2**（OpenAI-compatible Provider 适配器（OpenAI / DeepSeek / OpenRouter / 自定义兼容服务，JSON Schema strict 优先、自动回退 JSON 模式）、ModelProfile 与 AES-256-GCM 密钥托管（`env:`/`vault:` secretRef，查询接口只返回脱敏元数据）、增强的 L0–L4 ContextBuilder（token 估算与按预算从最旧 history 截断，保留 `current_state`/全部指令/实体）、结构化输出解析与有限修复循环、每次尝试完整审计（Prompt/原始响应/解析结果/校验错误/修复轮次/请求 ID/token/成本/耗时）、同一快照重试与重放跳过、`GET /games/{gameId}/model` 脱敏配置与用量指标、CLI `model-profile`/`model-secret`/`audit`/`metrics`）
- 尚未实现（按路线图留给后续）：完整主题与部署加固（P3/P4）

P2 仍默认向后兼容零成本 `FakeModelProvider`：`modelProfileId` 为空或 `fake-*` 时使用确定性假模型；在数据库注册 ModelProfile 并绑定到游戏（`seed-demo --model-profile <id>`、`set-model-profile` 或 `init-game` 的 `config.modelProfileId`）后，Worker 会按该 Profile 发起真实 OpenAI-compatible HTTP 请求。

## 目录结构

```
.
├─ apps/
│  ├─ api/                 Fastify API：身份、认领、配对/撤销、回合指令/确认、快照、SSE、CLI、PGlite 测试
│  ├─ worker/              独立 Worker 进程入口：消费 pg-boss 截止/裁决队列（真实 PostgreSQL 部署）
│  └─ web/                 React + Vite + TypeScript + MapLibre GL JS 竖屏 Web 客户端
├─ packages/
│  ├─ contracts/           Zod 契约（请求/响应/回合草案/模型裁决提案/SSE/Problem Details）→ OpenAPI + 生成 TS 类型/客户端
│  ├─ core/                UUIDv7、会话令牌、配对码、围栏几何（点包含/圆转多边形/重叠检测）
│  ├─ themes/              ThemeRegistry + 两套主题最小清单（三国割据 / 余烬据点）与历法/属性校验
│  ├─ engine/              回合引擎领域包：输入快照冻结、L0–L4 ContextBuilder、Fake/OpenAI-compatible Provider、ModelProfile 与密钥托管、Validator、Reducer、审计与 token/成本指标、pg-boss 队列与本地 runner、outbox
│  └─ db/                  Drizzle schema + SQL 迁移 + PostgreSQL/PGlite 适配
├─ examples/               init-game JSON 示例（可直接用于自定义真实围栏）
├─ scripts/e2e-p0.mjs      Playwright 真实 Chrome 390×844 竖屏 P0 验收脚本
├─ docs/                   需求与架构审阅文档
└─ data/                   本地 PGlite 数据目录（已 gitignore）
```

## 快速开始（本地，零外部依赖）

要求：Node.js ≥ 22.12（pg-boss 12 要求）、pnpm ≥ 10；依赖安装已通过 `pnpm-workspace.yaml` 的 `allowBuilds` 放行 esbuild。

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
- 使用真实 PostgreSQL：在 `.env` 设置 `DATABASE_URL=postgres://user:pass@host:5432/db`；API 启动与 CLI 都会幂等执行 `packages/db/migrations/*.sql`。此时请另开终端运行独立 Worker：`pnpm dev:worker`（pg-boss 队列 `turn-deadline` / `turn-resolve`；也可临时设 `INLINE_WORKER=true` 在 API 进程内联运行）。
- P1 默认使用本地零依赖的 PGlite + pg-boss PGlite 后端：API 进程默认同时内联运行 pg-boss Worker，首次含指令确认后自动开启倒计时并执行 FakeModelProvider 裁决，无需额外进程。想观察截止调度，可把 init-game 中 `config.realTurnCapSeconds` 调小。

### 接入真实 LLM（P2）

P2 默认仍使用假模型，不配置即可零成本运行。接入真实 OpenAI-compatible 服务（如 DeepSeek、OpenAI、OpenRouter 或本地兼容网关）只需三步：

```powershell
# 1) 提供 API Key（推荐放在环境变量或 .env，profile 只保存 secretRef，不落库明文）
#    在 .env 中设置 DEEPSEEK_API_KEY=...；如需加密保管到数据库，设置 MODEL_SECRET_KEY 后执行：
#    pnpm --filter @geo/api cli -- model-secret set vault:deepseek-main --from-env DEEPSEEK_API_KEY
#    （也可以 --stdin 从标准输入读取，避免进入 shell 历史）

# 2) 注册 ModelProfile（每局通过 config.modelProfileId 绑定）
pnpm --filter @geo/api cli -- model-profile set `
  --id deepseek-default --provider deepseek --model deepseek-chat `
  --secret-ref env:DEEPSEEK_API_KEY `
  --params '{"temperature":0.3,"maxInputTokens":12000,"maxOutputTokens":2048,"pricing":{"inputPerMillion":0.27,"outputPerMillion":1.1}}'

# 3) 新建演示局并绑定该 Profile（已有局可用 set-model-profile <gameId> deepseek-default）
pnpm --filter @geo/api cli -- seed-demo --model-profile deepseek-default

# 注册时可显式指定 --base-url；OpenAI / DeepSeek / OpenRouter 有内置默认地址。
# JSON Schema strict 优先：OpenAI/OpenRouter/兼容服务先请求 response_format=json_schema(strict)，
# 若供应方以 400/422 拒绝 response_format 会自动回退 json_object，并仍走同一套 Zod 校验。
# 本地无鉴权兼容网关可加 --provider openai-compatible --base-url http://127.0.0.1:11434/v1 且不设 secretRef。
```

审计与指标：

```powershell
pnpm --filter @geo/api cli -- model-profile list        # 脱敏元数据，不含 Key
pnpm --filter @geo/api cli -- model-secret list         # 仅 ref / last4 / 时间，不含密文与明文
pnpm --filter @geo/api cli -- audit <gameId> [turn]     # 完整尝试审计：Prompt、原始输出、解析、校验错误、修复轮次、用量与成本
pnpm --filter @geo/api cli -- metrics <gameId> --days 14 # 每局/全局 token 与估算成本、尝试/修复/失败计数
```

结算时 Worker 仍把模型当不可信输入：L0–L4 分层 Prompt（L4 玩家文本明确标记为不可信数据）→ Provider 结构化输出 → Validator 校验结构与主题不变量 → 失败把错误列表与上次输出回喂模型做有限修复（`config.maxRepairAttempts`）→ 仍失败进入 `FAILED` 且世界零改动 → 管理员 `retry-turn` 复用同一冻结快照重试；重复任务/已结算回合直接跳过。`GET /api/v1/games/{gameId}/model` 对已绑定设备返回该局脱敏 ModelProfile（provider/model/baseUrl/secretSource/secretConfigured 等）、token/估算成本汇总与最近 14 天按日指标，永不返回 API Key、完整 Prompt 或原始响应。

### 自定义游戏（真实围栏）

```powershell
pnpm --filter @geo/api cli -- init-game ..\..\examples\init-game.example.json
pnpm --filter @geo/api cli -- list-games
```

`examples/init-game.example.json` 展示完整格式：玩家席位（`unclaimed` 必须有围栏，支持 `circle` 或 `polygon` GeoJSON；允许不同未认领席位的围栏重叠，方便同地好友在认领页选择身份）、城池、单位、物品（用 `ownerKey` 直接归属玩家，`null` 表示无归属）、初始属性与 `currentState`。种子中的属性字典按键校验：缺省键取主题默认值，未知键、越界、小数、非有限数字一律拒绝（不静默截断）。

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
| `pnpm dev:worker` | 启动独立 Worker（需要 `DATABASE_URL` 指向 PostgreSQL） |
| `pnpm --filter @geo/api cli -- retry-turn <gameId> [turn]` | 用冻结的同一输入快照重试 `FAILED` 回合，回到 `RESOLVING` 并重新入队裁决任务 |
| `pnpm --filter @geo/api cli -- model-profile ...` | 管理 ModelProfile（set/list/show/delete），参数自动剔除疑似密钥字段，输出脱敏 |
| `pnpm --filter @geo/api cli -- model-secret ...` | 管理加密密钥库（set/rotate/list/delete）；`env:` 引用直接读环境变量，`vault:` 用 `MODEL_SECRET_KEY` 做 AES-256-GCM 加密 |
| `pnpm --filter @geo/api cli -- audit <gameId> [turn]` | 输出 `turn_resolutions` 与每次 `resolution_attempts` 完整审计 |
| `pnpm --filter @geo/api cli -- metrics [gameId] [--days N]` | 输出 token 用量、估算成本、尝试/修复/成功/失败计数与按日汇总 |
| `pnpm --filter @geo/api cli -- set-model-profile <gameId> <id|none>` | 修改已有游戏绑定的 ModelProfile（`none` 回退到假模型） |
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
| `OUTBOX_POLL_MS` | `250` | API 轮询 `event_outbox` 并把 Worker 产生的 `turn.*` 事件转发到 SSE 的间隔 |
| `INLINE_WORKER` | PGlite 下 `true`，PostgreSQL 下 `false` | 是否让 API 进程内联运行 pg-boss Worker；PostgreSQL 独立进程用 `pnpm dev:worker` |
| `WORKER_POLL_SECONDS` | `1` | 独立 Worker 轮询 pg-boss 队列的基础间隔（≥ 0.5） |
| `WORKER_RECONCILE_MS` | `10000` | 独立 Worker 对账间隔：补偿提交后未入队/失败重试等遗漏，并扫描到期收集回合 |
| `WEB_ORIGIN` | 未设置 | Web/API 不同源时精确匹配的 CORS 来源；同源部署无需设置 |
| `RATE_LIMIT_ENABLED` | `true` | 进程内固定窗口限流（注册、会话、认领、兑换、生成配对码） |
| `LOGGER` / `LOG_LEVEL` | 非 test 环境开启 / `info` | Fastify 结构化日志；已脱敏 Authorization、Cookie、Idempotency-Key |
| `MODEL_SECRET_KEY` | 未设置 | `vault:` 密钥条目的 AES-256-GCM 主密钥（≥16 字符或 32 字节 hex/base64）；仅在使用加密保管密钥时需要 |
| `OPENAI_API_KEY` / `DEEPSEEK_API_KEY` / `OPENROUTER_API_KEY` 等 | 未设置 | 供 ModelProfile `secretRef=env:NAME` 引用的供应方 API Key，不写入数据库 |

## 已实现的 API（前缀 `/api/v1`）

请求、响应、SSE 事件与错误码全部在 `packages/contracts` 以 Zod 声明，生成 `openapi.json` 与 `openapi-typescript` 类型；Web 通过 `GameApi` 类型化客户端调用，不手写第二套 DTO。

| 方法与路径 | 鉴权 | 说明 |
| --- | --- | --- |
| `POST /devices` | 无 | 注册未绑定浏览器设备（绑定到 `gameId`），返回只显示一次的随机凭证；服务端只存 SHA-256 |
| `POST /sessions` | 无 | 设备凭证换短期会话令牌与当前绑定玩家（未绑定为 `null`） |
| `GET /games/{gameId}/public` | 无 | 公开游戏信息、主题表现子集清单与认领精度/新鲜度策略 |
| `POST /games/{gameId}/claim/candidates` | 设备会话 | 用一次新鲜高精度定位查询命中的未认领玩家身份列表（不消耗围栏、不返回围栏几何）；命中多个时供认领页选择 |
| `POST /games/{gameId}/claim` | 设备会话 | 原子围栏认领；可带 `playerId` 指定命中多个身份时认领哪一个；已绑定设备幂等返回本人且不读取围栏；失败统一 `409 CLAIM_UNAVAILABLE`；支持 `Idempotency-Key` |
| `GET /games/{gameId}/state` | 已绑定 | 完整快照：我、全部实体、`current_state`、history 分页（含公开指令原文与逐条裁定）、回合/确认计数、**我的草稿 `revision`/指令、`maxOrderChars`**、阶段、`deadlineAt`、`serverTime`、`stateVersion`、主题清单 |
| `GET /games/{gameId}/model` | 已绑定 | 该局 ModelProfile 的脱敏元数据（provider/model/baseUrl/secretRef/secretSource/secretConfigured/params）与 token/估算成本指标、最近 14 天按日用量；永不返回 Key、Prompt 或原始响应 |
| `PUT /games/{gameId}/turns/{turn}/orders/me` | 已绑定 | 整体替换我的草稿指令集合；必须带 `If-Match: <revision>` 乐观锁；只允许自己的单位、每单位最多一条、非空文本且不超过 `maxOrderChars`；草稿保存不递增 `stateVersion`、不发 SSE |
| `POST /games/{gameId}/turns/{turn}/orders/me/confirm` | 已绑定 | 原子确认当前草稿版本（`{revision}` + 必填 `Idempotency-Key`）；空集合=待命不启动时钟；首份含指令确认进入 `COLLECTING` 并设置 `deadlineAt`；全员确认或到截止时间立即封存输入快照进入 `RESOLVING` |
| `GET /games/{gameId}/events` | 已绑定 | SSE 流：`Authorization: Bearer` + `Last-Event-ID` 重放；缺口/服务重启返回 `resync`；会话到期断开；`orders.confirmed` 只含计数/类型，绝不含指令正文 |
| `GET /games/{gameId}/me/devices` | 已绑定 | 列出当前玩家的可信设备（不含凭证/哈希） |
| `POST /games/{gameId}/me/device-pairings` | 已绑定 | 签发一次性短时配对码（默认 10 分钟，Crockford Base32 `XXXX-XXXX`）；支持幂等键；明文不落库，由服务端密钥与记录 id 确定性派生 |
| `POST /games/{gameId}/device-pairings/{code}/redeem` | 设备会话 | 新浏览器兑换配对码成为同一玩家可信设备；错误/过期/已用/签发设备已撤销统一 `400 PAIRING_CODE_INVALID` |
| `DELETE /games/{gameId}/me/devices/{deviceId}` | 已绑定 | 撤销设备并立即吊销其全部会话与 SSE 连接；最后一台返回 `409 LAST_DEVICE` |
| `GET /health` | 无 | 存活检查 |

错误采用 RFC 9457 `application/problem+json`，带稳定业务码：`VALIDATION_ERROR`、`UNAUTHENTICATED`、`SESSION_EXPIRED`、`DEVICE_REVOKED`、`GAME_NOT_FOUND`、`DEVICE_NOT_FOUND`、`DEVICE_UNBOUND`、`DEVICE_ALREADY_BOUND`、`CLAIM_UNAVAILABLE`、`PAIRING_CODE_INVALID`、`LAST_DEVICE`、`IDEMPOTENCY_CONFLICT`、`TURN_CLOSED`、`REVISION_CONFLICT`、`RATE_LIMITED`、`PAYLOAD_TOO_LARGE`、`NOT_FOUND`、`INTERNAL_ERROR`。

### 关键行为

- **认领**：事务内先锁游戏行，再校验定位精度（≤ `claimMaxAccuracyMeters`，默认 1000 m）、新鲜度（`capturedAt` 不早于 30 s 且不超前 5 s），锁定未消耗围栏并按多边形包含判定（边界算命中）。先用候选接口把命中的未认领身份展示在认领页；仅命中一个时确认该身份，命中多个时用户通过 `playerId` 选择其中之一。玩家 `unclaimed → active`、消耗围栏、建立唯一设备绑定、`stateVersion + 1` 在同一事务提交。并发/重复访问同一围栏只有一个成功。
- **离开围栏**：绑定一旦建立只按设备识别，不再读取围栏或位置。
- **配对**：新设备注册自身未绑定身份后兑换配对码；签发设备被撤销后其未使用配对码立即失效；同一设备已绑定其他玩家返回 `DEVICE_ALREADY_BOUND`，已绑定同一玩家时幂等成功且不重复绑定。
- **撤销**：更新设备与绑定 `revokedAt`，`stateVersion + 1`，先广播 `device.revoked` 再关闭被撤销设备的 SSE 连接；其后续 HTTP 请求与重新换会话均返回 `401 DEVICE_REVOKED`。
- **幂等**：`claim`、`pairing create`、`redeem`、`confirm` 在游戏行锁事务内检查/写入 `idempotency_keys`；相同键+相同请求重放原结果且不重复产生副作用；相同键不同请求体返回 `409 IDEMPOTENCY_CONFLICT`。
- **回合状态机（P1）**：
  - `FROZEN`：可写草稿；空确认=待命，不启动时钟、无 `deadlineAt`；全员仅待命仍保持冻结；冻结期可修改草稿并重新确认替换待命（保存草稿会清除旧的待命确认）。
  - `COLLECTING`：首份“至少含一条指令”的确认在同一事务中固定本回合参与者（仅 `active` 玩家；此后认领者从下一回合参与）、设置 `deadlineAt = now + realTurnCapSeconds` 并锁定所有确认；未确认玩家仍可保存草稿/待命/确认，时区与时间均由服务端驱动。
  - `RESOLVING`：全员确认（待命或含指令）或 pg-boss 到期任务触发封存：生成唯一 `turn_resolutions` 输入快照（实体、`current_state`、history 窗口、全部已确认非空指令）及 SHA-256 哈希，再入队 `turn-resolve`；不接收新指令。
  - `FAILED`：Validator 修复轮次耗尽仍不合法时进入；实体、history、`current_state`、游戏时间与回合号全部不变；管理员用 `retry-turn` 复用同一输入快照回到 `RESOLVING`，成功后 `turn + 1`、游戏时间按主题历法前进一步并回到 `FROZEN`。
  - 所有确认与截止封存以游戏行锁串行化；`(gameId, turnNumber)` 唯一结算记录 + 提交事务内“已结算/回合已变化”短路，重复任务/Worker 崩溃重试不会重复推进。
- **裁决管线（P1/P2）**：Worker 组装 L0 平台契约（含输出 JSON Schema）/ L1 主题规则 / L2 剧本设定 / L3 世界记忆 / L4 本回合指令，按预算估算 token 并从最旧 history 开始降级/截断（`current_state`、全部已确认指令与所有实体永不裁剪）→ 解析该局绑定的 ModelProfile（`FakeModelProvider` 或 OpenAI-compatible Provider；密钥只在服务端内存解析，不进入 Prompt/日志/审计）→ 结构化输出（JSON Schema strict 优先、失败自动回退 JSON 模式）→ Validator 校验结构、覆盖、引用、归属/字段白名单、属性 key 与边界（越界不截断）、操作顺序与主题不变量 → 失败时把错误列表与上次原始输出回喂模型做有限修复（`maxRepairAttempts`）→ 仍失败进入 `FAILED` 且不落任何世界改动 → 管理员 `retry-turn` 复用同一冻结快照。Reducer 将合法操作原子应用到实体、追加只增 history（含公开指令原文/玩家/单位/逐条裁定）、整体替换 `current_state`、推进时间与回合。每次模型尝试（完整 Prompt、原始输出、解析结果、校验错误、修复轮次、模型/参数/Prompt 版本、请求 ID、token 用量与估算成本、耗时）写入 `resolution_attempts`，并按 `gameId`/日期聚合为指标。
- **调度与事件（P1）**：pg-boss 队列 `turn-deadline`（`startAfter` 持久化延迟任务）与 `turn-resolve` 与游戏状态同库；`packages/engine` 同时支持 PostgreSQL 连接串和 PGlite 适配器。Worker 提交时把 `turn.resolved` / `turn.failed`（以及截止触发的 `turn.resolving`）写入 `event_outbox`，API 进程 relay 到 SSE hub，事件只通知客户端重拉快照，不承载指令正文。
- **SSE**：`player.joined`、`device.paired`、`device.revoked` 由 P0 操作产生；`orders.confirmed`（仅玩家、计数与 `standby|orders` 类型）、`turn.collecting`、`turn.resolving`、`turn.resolved`、`turn.failed` 由 P1 产生。事件 id 为 `<进程 epoch>-<序号>`，每局保留最近 256 条环形缓冲；`Last-Event-ID` 属于旧 epoch 或已被缓冲淘汰时下发 `resync`。
- **隐私**：围栏几何、设备凭证/哈希、配对码哈希永不出现在快照、SSE 事件或公开接口中；日志不记录原始坐标与令牌；`resolution_attempts` 仅保存在服务端。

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
- **认领 / 配对页**：门禁通过后自动用已有的新鲜高精度定位查询命中的可认领身份；否则按钮获取一次新定位。页面先展示“你的身份”；同时命中多个身份时显示身份列表供玩家选择并确认认领。精度/新鲜度本地预检，失败只展示统一文案；配对码输入自动格式化并在服务端做同形字符归一化（O→0、I/L→1）。
- **全屏地图壳**：MapLibre GL JS 占满 `100dvh`；`dragRotate`/旋转手势关闭；支持单指拖动、双指缩放；底图样式 URL 来自主题清单，底图加载失败时保留主题化 CSS 地图纹理与全部覆盖层。城池/部队用 44×44 可点击 DOM Marker 绘制（都城徽标、势力色、我方高亮、选中高亮；驻城部队呈扇形排布避免遮挡城池；野外单位按经纬度落点）。顶部显示游戏内时间/回合/阶段、连接状态与当前玩家，提供“回到我的位置”（请求新定位，失败时可回退上次定位）与“设备”入口。所有动态文本均以文本节点渲染，不使用 `innerHTML`。
- **底部抽屉**：可拖动/点击把手的三个停靠位（收起/半开/全开）；未选中实体时提供「世界 / 指令 / 战报」三个页签。
  - 「世界」展示我的玩家卡、`current_state` 叙事/关键事实/未决之事（标注截至回合）、城池目录；点击城池/部队/物品展示主题化属性、归属、驻扎关系与跳转；物资直接归属玩家（阵营），`ownerPlayerId` 为 `null` 表示尚未归属；自己的部队出现“下达指令”，点击后跳到指令页签并聚焦该单位。地图空白处轻点收起抽屉并取消选中。遵守 `safe-area-inset-*`。
  - 「指令」按自己的单位逐条填写自然语言指令，显示字数/上限与草稿保存状态；输入防抖保存草稿（`If-Match: revision`），409 冲突自动重取最新版本；提供“本回合待命”和带锁定警告确认弹窗的“确认全部指令”；确认后锁定，展示全员确认进度（X/Y）、阶段说明与基于 `serverTime` 的现实倒计时；`resolving` 展示裁决等待态，`failed` 明确提示“等待管理员重试，世界未变化”。
  - 「战报」展示 `history` 时间线：最新战报高亮，逐条展示指令原文、玩家/单位、完全执行/部分实现/不可行裁定与理由、事件列表与完整叙事；支持“加载更早历史”分页。
- **设备管理**：生成/重新生成一次性配对码并显示基于服务器时钟的倒计时；列出可信设备（当前设备、绑定方式、绑定/最近活跃时间）；撤销需二次确认，最后一台禁用撤销；撤销当前设备后立即退出。
- **横屏/宽屏**：仅显示“请竖屏使用”覆盖层，不维护第二套桌面布局。
- **实时同步**：`fetch()` 流式读取 SSE（携带 `Authorization`，不把令牌放 URL），`Last-Event-ID` 重连与指数退避；任何事件/`resync`/重连成功都只触发快照与设备列表失效重拉，不做世界状态乐观更新；所有倒计时使用 `serverTime` 偏移。

## 测试与验收

```powershell
pnpm test          # 构建 + 全部单元/集成测试
pnpm typecheck
```

- `packages/contracts`：SSE 帧/解析（任意分片、多行 data、CRLF）、事件契约、Problem Details、模型裁决提案/操作契约、OpenAPI 生成漂移检查（含回合指令端点）。
- `packages/core`：UUIDv7、会话令牌签名/过期/篡改、配对码派生/归一化/哈希、圆形/多边形围栏边界、重叠/包含/接触检测、Haversine。
- `packages/themes`：注册表版本解析与深拷贝、公开清单不泄露服务端内容、两套历法格式化/步进/月末/闰年、属性默认值填充与无截断校验。
- `packages/engine`：Validator（覆盖/未知 order/非法操作/越界不截断/权限与字段白名单/临时引用创建/非法删除等）、Reducer（实体增删改移/归属/物品数量归零移除/历史裁定回填）、FakeModelProvider 确定性输出与脚本化非法输出、ContextBuilder 分层与 token 预算裁剪（保留 `current_state`/全部指令/实体）、OpenAI-compatible Provider（strict JSON Schema 请求与 400/422 自动回退 JSON 模式、宽松 JSON 解析、超时、密钥脱敏、usage/成本归一化）、ModelProfile 持久化/脱敏与 `env:`/`vault:` 密钥解析、AES-256-GCM 加解密与轮换、输入快照与 pg-boss 队列。
- `apps/api`（内存 PGlite，真实 SQL 迁移与 HTTP/SSE/pg-boss）：P0 全部用例 + 草稿乐观锁/归属校验/字数控/幂等确认与冲突、全待命保持冻结、待命替换、全员确认提前结算并推送 SSE、到期按已确认非空指令结算、并发确认只产生一次结算、非法模型提案不落库进入 `FAILED`、同快照重试成功且重放不重复推进、输入快照/尝试审计记录；P2 本地 OpenAI-compatible Mock HTTP 服务用例：连续两回合真实 HTTP 裁决并推进时间、第二回合 Prompt 正确引用第一回合 history/`current_state`、JSON Schema strict 请求与审计记录（token/成本/请求 ID/版本）、语义错误回喂修复轮次、修复耗尽进入 `FAILED` 后同快照重试成功且重放跳过、`GET /model` 脱敏且不含 Key/Prompt/原始输出。
- `scripts/e2e-p0.mjs`（Playwright，系统 Chrome，390×844 ×2 触控模拟定位）：完整跑通“GPS 认领 → 地图/抽屉/部队指令占位 → 设备页生成配对码 → 第二个新浏览器认领失败 → 配对成功 → SSE 更新设备列表 → 撤销 → 被撤销浏览器自动退回配对页并提示 → 主设备刷新后仍被识别 → 拒绝定位门禁页”，并输出截图供人工检查。

真机/部署时建议再把 `pnpm --filter @geo/web build` 产物经同源反代 `/api` 提供，并在 HTTPS 下复核定位授权。

## 当前边界与已知限制

- P2 已接入真实的 OpenAI-compatible HTTP Provider 与密钥托管；如果 `modelProfileId` 为空或 `fake-*` 仍默认使用零成本确定性 `FakeModelProvider`。本仓库自动化测试用本地 OpenAI-compatible Mock HTTP 服务覆盖两回合连续结算、修复循环、失败重试与审计指标；实际外部模型效果取决于所配置服务与 Key（请按“接入真实 LLM（P2）”配置真实 Provider 后验收）。同一回合的 `maxRepairAttempts` 包含供应方超时/网络错误在内的重试上限；修复耗尽后回合进入 `FAILED`，由管理员用同一冻结快照 `retry-turn`。成本为基于 Profile `params.pricing`（每百万 token 单价）的估算值，未配置单价时为 `null`；OpenRouter 返回的 `usage.cost` 会优先采用。
- 真实 PostgreSQL 部署下 API 与 Worker 为两个进程：API 负责回合写入/确认与 SSE hub，Worker 消费 pg-boss 并写 `event_outbox`；API 进程的 outbox relay 负责把事件转发到 SSE。内嵌 PGlite 无法跨进程共享，因此 API 进程默认内联运行同一套 pg-boss Worker；PGlite 模式下 `retry-turn` CLI 需注意不要与运行中的 API 并发写同一数据目录（PostgreSQL 无此限制）。
- SSE 事件总线、事件缓冲与限流器是单 API 实例进程内实现；多实例部署需补充数据库/消息广播与 outbox 去重锁（架构文档已列为后续方向）。
- 管理操作目前有 CLI 的 `migrate` / `seed-demo` / `init-game` / `list-games` / `retry-turn`；重置设备等管理 CLI 随后续补齐。
- 前端不包含 PWA Service Worker（路线图可选项）与桌面布局；横屏/宽屏仅提示竖屏使用。
- 围栏匹配是朋友局默认分配机制，不能防开发者工具伪造定位；未包含原生证明。
