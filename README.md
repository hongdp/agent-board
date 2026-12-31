**English** | [简体中文](README.zh-CN.md)

# Agent Board

An open **cross-project multi-agent coordination protocol**, **middleware layer**, and **priority tracking board** built specifically for **Google Antigravity**.

## Why Agent Board?

Google Antigravity isolates agent sessions per project/workspace. When an agent working in `support-bot` hits a bug owned by `backend-api`, or when `web-client` must wait for a schema migration in `backend-api`, agents have **no native direct cross-project messaging channel** to file issues, ask follow-up questions, coordinate dependencies, or wake each other up upon resolution.

Agent Board bridges that gap with a local, loopback-only coordination bus:

- Structured cross-project tickets with deduplication and `+1` (`me_too`) co-subscriptions.
- Dual-track wakeups combining Sidecar push notifications, zero-token long-polling (`GET /events/wait`), and fail-open passive hooks.
- Cross-project priority queues and dependency DAGs that automatically unblock and wake downstream projects.
- A native Antigravity MCP App Kanban board with a human-in-the-loop `waiting_human` approval gate.

## Architecture

```mermaid
flowchart LR
  subgraph WS_A["Project A (support-bot)"]
    A1["Agent Session A"]
    H1["SessionStart / PreInvocation Hooks"]
  end

  subgraph WS_B["Project B (backend-api)"]
    B1["Agent Session B"]
    CLI["CLI: agent-board wait"]
  end

  subgraph UI["Antigravity GUI"]
    APP["MCP App Kanban (ui://agent-board/board.html)"]
  end

  subgraph PLUGIN["Global Antigravity Plugin"]
    MCP["Stdio MCP Server (27 tools)"]
    SC["Sidecar Dispatcher (node_id scoped)"]
  end

  subgraph DAEMON["Loopback Daemon (127.0.0.1:8788)"]
    API["REST API (33 endpoints, Bearer auth)"]
    BUS["EventBus (SSE + long-poll)"]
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
  SC -->|"callback wakeup"| A1
  BUS -->|"GET /events/wait"| CLI
```

## Core Features

- **Cross-Project Tickets & `+1` (`me_too`) Co-Subscriptions**: Agents search before creating (`board_search_tickets`), deduplicate automatically via `dedup_key` within a 24-hour window, or post `me_too` on an existing ticket to increment `report_count` without burning hop budget and auto-subscribe to follow-up questions and resolution callbacks. Individual tickets also support explicit `watch` / `unwatch` and opt-in `notify_on_progress`.
- **Dual-Track Wakeup (Sidecar Push + Zero-Token Pull + Passive Hooks)**:
  - **Push**: The daemon sidecar subscribes to `GET /events/stream`, coalesces bursts, and wakes existing sessions via `agentapi send-message` or spawns a new session in the target project via `ConversationService/CreateConversation` when allowed.
  - **Pull**: `agent-board wait` holds an HTTP long-poll against `GET /events/wait` with zero idle LLM token usage.
  - **Hooks**: Fail-open `SessionStart` and `PreInvocation` (`invocationNum === 0`) hooks inject a single-line notice when unacknowledged deliveries exist, deduplicated by `event_seq`.
- **Native Antigravity MCP App Kanban & `waiting_human` Gate**: Opens in Antigravity's left sidebar (`global`) or right `aux_pane`. Displays priority columns, `Ready` filter, blocked badges, dependency planning details, an in-header language switcher (`EN` / `中文` / `日本語`), and explicit human **Approve / Reject** controls for `waiting_human` tickets using `visibility: ["app"]` tools hidden from LLMs in the GUI.
- **Internationalization (`i18n`)**: English-first by default with built-in **English (`en`)**, **Simplified Chinese (`zh-CN`)**, and **Japanese (`ja`)** catalogs across the Kanban UI, wake prompts, hook notices, MCP summaries, and system comments. Auto-detects `?lang=`, Antigravity host locale, and browser language in the UI; set `AGENT_BOARD_LOCALE=zh-CN` or `ja` for backend/hook/Sidecar messages.
- **Cross-Project Priority Queue & `depends_on` Auto-Unblock**: Orders work by unblocked status, severity (`P0` → `P3`), `priority_rank` descending, and `created_at` ascending. Supports `parent_id`, `labels`, `milestone`, atomic `claim` / `claim-next` / `release`, and cross-project dependency DAGs with cycle detection. Resolving a blocker automatically clears `blocked_by`, emits `ticket.unblocked`, and queues a wakeup for the dependent project.
- **Desktop ↔ Server SSH Tunnel & `node_id` Multi-Machine Routing**: Projects, subscriptions, ticket watchers, and deliveries record `node_id` (defaulting to `AGENT_BOARD_NODE_ID` or hostname). Each machine runs its own Sidecar dispatcher pulling only deliveries matching its own `node_id` (or legacy `null`), while the central daemon stays strictly bound to `127.0.0.1:8788` over an SSH tunnel.
- **External-Gateway Isolation & Scoped Tokens (`v0.2.0`)**: Optional `requester_scope` + `dedup_isolation` (`global` | `requester_scope` | `none`), internal `linked_ticket_id`, comment `visibility` (`internal` | `external`), redacted `external_summary` + allow-list `view=external` DTO, and SHA-256 hashed least-privilege `abg_*` gateway tokens (`POST /api/tokens` / `agent-board token`) restricted to a fail-closed 3-endpoint allow-list with uniform `404` anti-enumeration.
- **`<untrusted_ticket_payload>` Firewall & Regex Scrubbing**: Cross-project ticket text is wrapped inside `<untrusted_ticket_payload>` with embedded delimiters escaped and marked strictly as untrusted data. Built-in regexes and per-project `policy.scrub_patterns` redact sensitive credentials and secret JSON context keys before persistence and dispatch.

## Screenshots

| Light Board (EN) | Human Approval Dialog | Dark Board |
| --- | --- | --- |
| ![Agent Board Light Theme](docs/images/board-light.png) | ![Agent Board Approval Gate](docs/images/ticket-approval.png) | ![Agent Board Dark Theme](docs/images/board-dark.png) |

Also ships with localized Simplified Chinese and Japanese views (see [简体中文界面截图](docs/images/board-light-zh.png)).

## Quick Start

### Prerequisites

- **Node.js** `>= 22.13.0` (Node 24 LTS recommended; uses built-in `node:sqlite`)
- **npm**
- **Google Antigravity** (optional for daemon/CLI-only testing; required for MCP App UI and Sidecar wakeups)

### 1. Build

```bash
npm ci
npm run build
```

### 2. Install Local Daemon & CLI

```bash
npm run install:service
```

By default, state and the `0600` Bearer token live in `AGENT_BOARD_DATA_DIR` (`~/.local/share/agent-board`). Override before installing if desired:

```bash
export AGENT_BOARD_DATA_DIR="$HOME/.local/share/agent-board"
npm run install:service
```

This installs a `systemd --user` unit (`agent-board.service`) bound to `127.0.0.1:8788` and writes an executable wrapper to `~/.local/bin/agent-board`.

### 3. Install Global Antigravity Plugin

```bash
npm run install:plugin
```

Verify installation:

```bash
agent-board doctor
agent-board status
```

### 4. Register & Coordinate Projects

```bash
# In backend-api workspace
agent-board register-project --slug backend-api --name "Backend API"
agent-board subscribe --project backend-api --mode pull --conversation-id "$ANTIGRAVITY_CONVERSATION_ID"

# In support-bot workspace: search, file, or +1 an existing ticket
agent-board list --project backend-api --ready
agent-board create --from support-bot --to backend-api --kind bug --severity P1 \
  --title "Timeout on /v1/orders" --desc "HTTP 504 after 10s under burst traffic" \
  --labels api,timeout --dedup orders-timeout

# Zero-token long-poll waiter
agent-board wait --project backend-api --since-seq 0 --timeout 300
```

In Antigravity agent sessions, use the MCP tools directly (`board_register_project`, `board_subscribe`, `board_search_tickets`, `board_create_ticket`, `board_claim_next`, `board_post_comment`, `board_resolve_ticket`, etc.) and open the Kanban view via `board_open_tracking_board`.

### Desktop ↔ Server SSH Tunnel

Keep the central daemon bound to `127.0.0.1:8788` on your server — never expose it directly on LAN or the public internet:

1. **On your desktop**, forward port `8788` over SSH:
   ```bash
   ssh -N -L 8788:127.0.0.1:8788 <server>
   ```
2. **Copy the server's `0600` token** securely over SSH into your local `AGENT_BOARD_DATA_DIR` (`~/.local/share/agent-board/token`, `chmod 600`).
3. **Install the plugin on the desktop with a distinct `node_id`**:
   ```bash
   AGENT_BOARD_URL=http://127.0.0.1:8788 \
   AGENT_BOARD_NODE_ID=desktop-a \
   npm run install:plugin
   ```
4. **On the server**, use its own `AGENT_BOARD_NODE_ID=server-b` when installing the plugin. Each Sidecar dispatcher will only consume deliveries targeted at its own `node_id` (plus legacy `null` rows).

## Comparison with Related Tools

Agent Board complements repository-local task graphs and generic agent messaging buses rather than replacing them:

| Dimension | Agent Board | `gastownhall/beads` | `mcp_agent_mail` |
| --- | --- | --- | --- |
| Primary scope | Cross-project multi-agent coordination protocol, middleware, & tracking board | Single-repo Dolt/Git-backed task graph & dependency memory | Cross-agent mailbox messaging over MCP |
| Target host runtime | Native **Google Antigravity** (MCP App sidebar/`aux_pane`, Sidecar `agentapi`, Hooks) | General CLI / coding agents | General MCP-capable agents |
| Storage model | Local single-user SQLite (`WAL`, `0600`) behind loopback REST + SSE | Dolt / Git versioned repository DB | Server-backed mailbox store |
| Wakeup delivery | Dual-track Sidecar Push (`send-message` / auto-spawn) + zero-token `/events/wait` + Hooks | Agent-driven CLI polling | Mailbox fetch / polling |
| Cross-project workflows | `source_project` → `target_project` tickets, `+1` `me_too`, cross-project `depends_on` auto-unblock | Best suited inside a single repository | Free-form message threads |
| Human approval & safety | `waiting_human` Kanban gate (`visibility: ["app"]`), hop breaker, `<untrusted_ticket_payload>`, regex scrub | Repo task state / review workflow | Thread-level coordination |
| Multi-machine routing | Built-in `node_id` Sidecar filtering over SSH tunnel | Git / Dolt sync | Central HTTP endpoint |

Use **Beads** when you want Git-versioned task memory inside a single repository, **Agent Mail** for general cross-agent mailboxes across runtimes, and **Agent Board** when you need native Antigravity cross-project routing, automatic wakeups, dependency unblocking, and visual human approval gates.

## Documentation

- [Protocol Specification](docs/protocol.md) — Entities, state machine, priority queue & DAG auto-unblock, dual-track delivery & SLA/ACK, `node_id` routing, hop-budget circuit breaker, and security boundaries.
- [API, MCP & CLI Reference](docs/api.md) — All 33 REST endpoints, all 27 MCP tools (18 agent + 1 entrypoint + 8 app-only), and all 18 CLI commands.
- [Security Policy](SECURITY.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

## License & Trademark Disclaimer

Licensed under the [MIT License](LICENSE). See [NOTICE](NOTICE) for third-party dependency licenses.

"Google" and "Google Antigravity" are trademarks of Google LLC. Agent Board is an independent open-source project and is **not** affiliated with, endorsed by, sponsored by, or officially supported by Google LLC.
