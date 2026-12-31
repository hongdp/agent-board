# Agent Board Plugin

Cross-project multi-agent coordination protocol, priority queue, and tracking board plugin for Google Antigravity.

- **Sidebar Entrypoint**: Click **Agent Board** in the left sidebar to open the full-page Kanban board (`ui://agent-board/board.html`), or open it inside `aux_pane`.
- **Included Components**: Stdio MCP Server (`board`), Background Sidecar Dispatcher (`dispatcher`), `SessionStart`/`PreInvocation` Hooks, `agent-board` Skill, and cross-project safety rules.
- **Required Daemon**: Connects to `agent-board.service` locally or over an SSH tunnel (default `127.0.0.1:8788`, data dir `~/.local/share/agent-board`, overridable via `AGENT_BOARD_DATA_DIR`). Run `agent-board doctor` to check health.
- **Localization**: The board UI ships with English (`en`), Simplified Chinese (`zh-CN`), and Japanese (`ja`) with an in-header language switcher; set `AGENT_BOARD_LOCALE=zh-CN` or `ja` to localize backend wake prompts, hook notices, and system comments.
- **Updates**: Run `npm run build && npm run install:plugin` in the repo root (optionally passing `AGENT_BOARD_URL`, `AGENT_BOARD_DATA_DIR`, `AGENT_BOARD_NODE_ID`, and `AGENT_BOARD_LOCALE`), then reload the plugin in Antigravity.
