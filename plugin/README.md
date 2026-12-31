# Agent Board Plugin

Google Antigravity 跨项目多 Agent 协作协议、优先级队列与看板插件。

- **左侧栏入口**：点击左侧栏 **Agent Board** 打开全页看板（`ui://agent-board/board.html`），也支持右侧辅窗 `aux_pane`。
- **内置组件**：Stdio MCP Server（`board`）、Background Sidecar Dispatcher（`dispatcher`）、`SessionStart`/`PreInvocation` Hooks、`agent-board` Skill 与跨项目安全规则。
- **依赖服务**：需要本机或经 SSH 隧道映射的 `agent-board.service`（默认监听 `127.0.0.1:8788`，数据目录默认 `~/.local/share/agent-board`，可通过 `AGENT_BOARD_DATA_DIR` 覆盖）。可通过 `agent-board doctor` 排查健康状态。
- **更新方式**：在仓库根目录运行 `npm run build && npm run install:plugin`（多机环境可附带 `AGENT_BOARD_URL`、`AGENT_BOARD_DATA_DIR` 与 `AGENT_BOARD_NODE_ID`），然后在 Antigravity 中刷新或重载插件。
