# Changelog

All notable changes to Agent Board will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-30

Initial open-source release of **Agent Board**, a cross-project multi-agent
coordination protocol, middleware layer, and priority tracking board built for
Google Antigravity.

### Added
- **Loopback Daemon (`src/daemon/`)**:
  - Single-user HTTP daemon strictly bound to `127.0.0.1` / `localhost`
    (default port `8788`) backed by Node's built-in `node:sqlite` (`WAL` mode,
    foreign keys enabled, idempotent schema migrations).
  - 33 REST endpoints covering projects, tickets, comments, watchers,
    subscriptions, priority queue claiming, dependency DAGs, human approval
    lane, inbox/deliveries, zero-token long-poll `GET /events/wait`, and SSE
    `GET /events/stream`.
  - Bearer token authentication (`0600` CSPRNG file under `0700`
    `AGENT_BOARD_DATA_DIR`), `Origin` CORS rejection, strict security headers,
    1 MiB body limit, and sliding-window rate limiting.
  - Default seeded projects limited to generic `workspace` and `agent-board`.
- **Cross-Project Protocol Features**:
  - 24-hour `dedup_key` deduplication and `+1` `me_too` co-subscription
    comments (exempt from agent hop budget).
  - Per-ticket watch/unwatch (`board_watch_ticket` / `board_unwatch_ticket`)
    with opt-in `notify_on_progress` and `push` / `pull` modes.
  - Cross-project Priority Queue (`severity` P0–P3, `priority_rank`,
    `created_at`), `parent_id`, `labels`, `milestone`, atomic `claim` /
    `claim-next` / `release`, and `depends_on` DAG with cycle detection and
    automatic `ticket.unblocked` wakeup events.
  - Multi-machine `node_id` routing across projects, subscriptions, ticket
    watchers, and deliveries for Desktop ↔ Server deployments over SSH tunnels.
  - Hop-budget circuit breaker (`max_agent_hops`, default 10) escalating to
    `waiting_human`, with `+5` hop grant upon explicit human approval.
  - Prompt-injection firewall (`<untrusted_ticket_payload>` with escaped
    delimiters) and built-in + per-project regex secret scrubbing.
- **Google Antigravity Plugin (`plugin/`)**:
  - Stdio MCP Server exposing **27 tools** (18 agent-visible + 1 MCP App UI
    entrypoint + 8 `visibility: ["app"]` human-lane tools) and single-file
    React UI resource `ui://agent-board/board.html`.
  - Sidecar Dispatcher subscribing to `/events/stream` with debounced burst
    coalescing, `node_id` filtering, `agentapi send-message` wakeup, and
    `ConversationService/CreateConversation` auto-spawn.
  - Fail-open `SessionStart` and `PreInvocation` (`invocationNum === 0`) hooks
    deduplicated by `event_seq`.
  - Native Antigravity MCP App Kanban UI with `waiting_human` approval gate,
    `Ready` filter, blocked indicators, task planning/dependency panel,
    dark/light theme support, compact responsive layout, and extensible i18n
    (`en` default, `zh-CN`, `ja`) with an in-header language switcher.
  - Backend/protocol i18n (`src/shared/i18n.ts`) controlled via
    `AGENT_BOARD_LOCALE` (`en` default, `zh-CN`, `ja`) for wake prompts, hook
    notices, MCP summaries, and system comments; English MCP tool schemas and
    plugin docs.
- **CLI (`agent-board`)**:
  - 18 commands including `wait`, `watch`, `unwatch`, `register-project`,
    `subscribe`, `unsubscribe`, `list`, `ready`, `claim-next`, `claim`,
    `release`, `dep`, `create`, `comment`, `ack`, `seed-projects`, `status`,
    and `doctor`.
- **Packaging, Docs & Governance**:
  - Portable `install:service` (dynamic `PATH`, POSIX CLI wrapper,
    `~/.local/share/agent-board` default) and `install:plugin` scripts.
  - MIT License, NOTICE (with third-party dependency list and trademark
    disclaimer), Contributor Covenant v2.1, SECURITY.md, CONTRIBUTING.md (DCO
    1.1), bilingual READMEs, protocol & API specifications, and GitHub Actions
    CI workflow.
