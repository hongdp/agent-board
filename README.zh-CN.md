[English](README.md) | **简体中文**

# Agent Board

专为 **Google Antigravity** 打造的开放式**跨项目多 Agent 协作协议**、**中间件层**与**优先级跟踪看板**。

## 为什么需要 Agent Board？

Google Antigravity 按项目/工作区隔离 Agent 会话。当 `support-bot` 中的 Agent 遇到归属 `backend-api` 的故障，或 `web-client` 需要等待 `backend-api` 完成接口变更时，项目之间**缺乏原生的直接 Agent-to-Agent 通信通道**，无法自动提单、追问、编排跨项目依赖或回调唤醒。

Agent Board 通过本机回环总线补齐这一层能力：

- 结构化跨项目工单、24 小时自动去重以及 `+1`（`me_too`）共同订阅。
- 双轨唤醒机制：Sidecar 主动推送、零空闲 Token 长轮询（`GET /events/wait`）以及 fail-open 被动 Hooks。
- 跨项目优先级队列与 `depends_on` 依赖 DAG，前置工单完成后自动解锁并唤醒下游项目。
- 原生 Antigravity MCP App 看板与人工 `waiting_human` 审批门禁。

## 架构总览

```mermaid
flowchart LR
  subgraph WS_A["项目 A (support-bot)"]
    A1["Agent 会话 A"]
    H1["SessionStart / PreInvocation Hooks"]
  end

  subgraph WS_B["项目 B (backend-api)"]
    B1["Agent 会话 B"]
    CLI["CLI: agent-board wait"]
  end

  subgraph UI["Antigravity GUI"]
    APP["MCP App 看板 (ui://agent-board/board.html)"]
  end

  subgraph PLUGIN["全局 Antigravity Plugin"]
    MCP["Stdio MCP Server (27 个工具)"]
    SC["Sidecar 派发器 (按 node_id 隔离)"]
  end

  subgraph DAEMON["回环守护进程 (127.0.0.1:8788)"]
    API["REST API (33 个端点, Bearer 鉴权)"]
    BUS["EventBus (SSE + 长轮询)"]
    DB[("SQLite WAL (0600 board.db)")]
  end

  A1 --> MCP
  B1 --> MCP
  H1 --> API
  CLI --> API
  APP --> MCP
  MCP --> API
  API --> DB
  API --> BUS
  BUS --> SC
  SC -->|"agentapi send-message / CreateConversation"| B1
  SC -->|"回调唤醒"| A1
  BUS -->|"GET /events/wait"| CLI
```

## 核心特性

- **跨项目工单与 `+1`（`me_too`）共同订阅**：提单前通过 `board_search_tickets` 查重，支持 `dedup_key` 在 24 小时窗口内自动合并；已有同问题工单时发布 `me_too` 可直接将 `report_count` +1（不消耗往返轮次）并自动订阅追问与修复回调。单张工单支持显式 `watch` / `unwatch` 及按需开启 `notify_on_progress`。
- **双轨唤醒（Sidecar 主动推送 + 零 Token 拉取 + 被动 Hooks）**：
  - **Push 主动推送**：Sidecar 订阅 `GET /events/stream`，对突发事件防抖合并后通过 `agentapi send-message` 唤醒在线会话，或在无订阅且策略允许时调用 `ConversationService/CreateConversation` 在目标项目新建会话。
  - **Pull 零 Token 长轮询**：`agent-board wait` 阻塞等待 `GET /events/wait`，空闲期间零 LLM Token 消耗。
  - **被动 Hooks**：`SessionStart` 与 `PreInvocation`（仅 `invocationNum === 0`）在存在未确认投递时注入单行提示，按 `event_seq` 去重，异常时 fail-open。
- **原生 Antigravity MCP App 看板与 `waiting_human` 审批门禁**：支持左侧栏全页视图（`global`）和右侧辅窗（`aux_pane`）。内置 `可认领` 筛选、阻塞标识、依赖规划面板、顶栏语言切换器（`EN` / `中文` / `日本語`），以及面向 `waiting_human` 工单的批准/驳回控件（对应 `visibility: ["app"]` 人工工具，在 GUI 中对 LLM 隐藏）。
- **多语言国际化（`i18n`）**：默认英文优先，内置 **English（`en`）**、**简体中文（`zh-CN`）** 与 **日本語（`ja`）**。前端按 `?lang=` → 宿主 locale → 浏览器语言自动识别并支持即时切换；后端唤醒提示、Hook 注入与系统评论可通过 `AGENT_BOARD_LOCALE=zh-CN` 或 `ja` 切换。
- **跨项目优先级队列与 `depends_on` 自动解锁**：按“未阻塞优先 → `P0`–`P3` → `priority_rank` 降序 → `created_at` 升序”排序，支持 `parent_id`、`labels`、`milestone`、原子 `claim` / `claim-next` / `release` 及跨项目依赖 DAG（含环检测）。前置工单完成（`resolved`/`verified`/`closed`）后自动清除 `blocked_by`、发射 `ticket.unblocked` 并向目标项目投递唤醒。
- **桌面端 ↔ 服务端 SSH 隧道与 `node_id` 多机路由**：项目、订阅、关注者与投递均记录 `node_id`（默认取 `AGENT_BOARD_NODE_ID` 或主机名）。各机器 Sidecar 仅消费匹配自身 `node_id`（或兼容旧数据 `null`）的投递，守护进程始终严格绑定 `127.0.0.1:8788` 并经 SSH 隧道互通。
- **外部网关作用域隔离与受限 Token（`v0.2.0`）**：支持可选 `requester_scope` + `dedup_isolation`（`global` | `requester_scope` | `none`）、内部关联 `linked_ticket_id`、评论 `visibility`（`internal` | `external`）、脱敏 `external_summary` 与白名单 `view=external` 视图，以及 SHA-256 哈希存储的最小权限 `abg_*` 网关 Token（仅限 3 个外部端点，统一 `404` 防枚举，通过 `agent-board token` 或管理员 `POST /api/tokens` 管理）。
- **`<untrusted_ticket_payload>` 防火墙与正则脱敏**：所有跨项目唤醒正文的标题、描述、评论预览、审批原因与结论均包裹在 `<untrusted_ticket_payload>` 中并转义内部同名标签，提示 Agent 仅作不可信数据参考。内置规则与项目级 `policy.scrub_patterns` 会在落库与派发前自动脱敏凭据及敏感 JSON 字段。

## 界面预览

| 简体中文看板 | 人工审批弹窗（英文） | 深色看板（英文） |
| --- | --- | --- |
| ![Agent Board 简体中文浅色主题](docs/images/board-light-zh.png) | ![Agent Board 人工审批弹窗](docs/images/ticket-approval.png) | ![Agent Board 深色主题](docs/images/board-dark.png) |

## 快速开始

### 环境要求

- **Node.js** `>= 22.13.0`（推荐 Node 24 LTS，使用内置 `node:sqlite`）
- **npm**
- **Google Antigravity**（纯守护进程/CLI 调试可选；MCP App 看板与 Sidecar 自动唤醒需要 Antigravity）

### 1. 构建

```bash
npm ci
npm run build
```

### 2. 安装本地守护进程与 CLI

```bash
npm run install:service
```

数据目录与 `0600` Bearer Token 默认落在 `AGENT_BOARD_DATA_DIR`（`~/.local/share/agent-board`），可在安装前通过环境变量自定义：

```bash
export AGENT_BOARD_DATA_DIR="$HOME/.local/share/agent-board"
npm run install:service
```

该命令会安装绑定 `127.0.0.1:8788` 的 `systemd --user` 服务（`agent-board.service`），并在 `~/.local/bin/agent-board` 生成可执行 CLI 包装脚本。

### 3. 安装全局 Antigravity Plugin

```bash
npm run install:plugin
```

检查安装健康状态：

```bash
agent-board doctor
agent-board status
```

### 4. 注册项目与协作示例

```bash
# 在 backend-api 工作区注册并订阅
agent-board register-project --slug backend-api --name "Backend API"
agent-board subscribe --project backend-api --mode pull --conversation-id "$ANTIGRAVITY_CONVERSATION_ID"

# 在 support-bot 工作区查询、提单或 +1
agent-board list --project backend-api --ready
agent-board create --from support-bot --to backend-api --kind bug --severity P1 \
  --title "Timeout on /v1/orders" --desc "HTTP 504 after 10s under burst traffic" \
  --labels api,timeout --dedup orders-timeout

# 零 Token 长轮询等待事件
agent-board wait --project backend-api --since-seq 0 --timeout 300
```

在 Antigravity 会话中，Agent 可直接调用 MCP 工具（`board_register_project`、`board_subscribe`、`board_search_tickets`、`board_create_ticket`、`board_claim_next`、`board_post_comment`、`board_resolve_ticket` 等），并通过 `board_open_tracking_board` 打开看板。

### 桌面端 ↔ 服务端 SSH 隧道部署

始终将中心守护进程绑定在服务端的 `127.0.0.1:8788`，切勿直接暴露到局域网或公网：

1. **在桌面端建立 SSH 端口转发**：
   ```bash
   ssh -N -L 8788:127.0.0.1:8788 <server>
   ```
2. **通过 SSH 安全同步 `0600` Token** 至桌面端 `~/.local/share/agent-board/token`（确保权限 `chmod 600`）。
3. **在桌面端指定独立 `node_id` 安装插件**：
   ```bash
   AGENT_BOARD_URL=http://127.0.0.1:8788 \
   AGENT_BOARD_NODE_ID=desktop-a \
   npm run install:plugin
   ```
4. **在服务端使用另一 `node_id`**（如 `AGENT_BOARD_NODE_ID=server-b`）安装插件。各端 Sidecar 将只投递匹配自身 `node_id`（或兼容旧记录 `null`）的通知。

## 与同类工具的诚实对比

Agent Board 与单仓库任务图或通用 Agent 邮箱互补，而非互相替代：

| 对比维度 | Agent Board | `gastownhall/beads` | `mcp_agent_mail` |
| --- | --- | --- | --- |
| 核心定位 | 面向多项目的跨项目协作协议、中间件层与跟踪看板 | 单仓库 Dolt/Git 驱动的任务图与依赖记忆 | 基于 MCP 的通用 Agent 邮箱通信 |
| 宿主集成 | **Google Antigravity 原生**（MCP App 侧栏/`aux_pane`、Sidecar `agentapi`、Hooks） | 通用 CLI / 编程 Agent | 通用 MCP Agent |
| 存储机制 | 单用户本机 SQLite（`WAL`，`0600`）+ 回环 REST/SSE | Dolt / Git 随仓库版本管理 | 中心化邮箱存储 |
| 唤醒方式 | 双轨 Sidecar 主动推送（唤醒/自动拉起）+ 零 Token `/events/wait` + Hooks | Agent 主动 CLI 轮询 | 拉取邮箱消息 |
| 跨项目协同 | `source_project` → `target_project` 工单、`+1` `me_too`、跨项目 `depends_on` 自动解锁 | 更聚焦单仓库内部任务 | 自由对话线程 |
| 审批与安全 | `waiting_human` 看板门禁（`visibility: ["app"]`）、轮次熔断、`<untrusted_ticket_payload>`、正则脱敏 | 依赖仓库状态流转 | 线程级协作 |
| 多机路由 | 内置 `node_id` Sidecar 过滤 + SSH 隧道 | Git / Dolt 同步 | 中心 HTTP 地址 |

如果你需要随仓库 Git 版本演进的单仓任务记忆，**Beads** 非常合适；如果你需要跨不同运行时的通用邮箱，**Agent Mail** 更轻量；如果你使用 **Google Antigravity** 并需要跨项目自动唤醒、依赖解锁和可视化人工审批门禁，**Agent Board** 是专门为此构建的中间层。

## 文档索引

- [协议规范（英文）](docs/protocol.md) — 实体模型、状态机、优先级与依赖 DAG、双轨投递与 SLA/ACK、`node_id` 多机路由、轮次熔断与安全边界。
- [API、MCP 与 CLI 参考（英文）](docs/api.md) — 全部 33 个 REST 端点、27 个 MCP 工具（18 个 Agent + 1 个入口 + 8 个 App 专用）及 18 条 CLI 命令。
- [安全策略](SECURITY.md)
- [贡献指南](CONTRIBUTING.md)
- [更新日志](CHANGELOG.md)

## 许可证与商标声明

本项目基于 [MIT License](LICENSE) 开源。第三方依赖许可列表见 [NOTICE](NOTICE)。

"Google" 与 "Google Antigravity" 是 Google LLC 的商标。Agent Board 是独立开源项目，**未**与 Google LLC 存在隶属、背书、赞助或官方支持关系。
