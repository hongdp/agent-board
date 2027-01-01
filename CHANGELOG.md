# Changelog

All notable changes to Agent Board will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.1] - 2027-01-01

### Added
- **Safe Zero-Dependency Markdown Rendering (`src/ui/markdown-parser.ts`, `src/ui/Markdown.tsx`)**:
  - Ticket descriptions, resolution summaries (including `external_summary` and `verification_evidence`), and discussion thread comments now render rich Markdown via pure React JSX (no `dangerouslySetInnerHTML`, no `innerHTML`, no inline `style` attributes, no external runtime dependencies).
  - Supports headings (mapped to `h4`–`h6` to preserve dialog semantics), bold/italic/strikethrough, inline code (adjacent to CJK text and slashes), fenced code blocks (```` ``` ```` / `~~~` with language header), blockquotes, horizontal rules, nested ordered/unordered lists (2/3/4-space indents), GFM task lists, GFM pipe tables (alignments + `` `a | b` `` and `\|` handling inside accessible scrollable regions with `scope="col"`), and safe `http(s)` links (`target="_blank" rel="noopener noreferrer"`).
  - Protects `snake_case` identifiers (`config_gen.py`, `allow_home`, `_validate_config()`) with strict word-boundary guards so underscores never turn into accidental italics.
  - Added localized table and task-checkbox accessibility labels across `en`, `zh-CN`, and `ja`.
- **Tests**:
  - Added `tests/markdown.test.ts` (8 unit/security tests) and expanded `tests/e2e/board_ui_e2e.py` to assert real Chromium Markdown rendering, XSS safety, `snake_case` preservation, and zero horizontal overflow at `380px`.

### Changed
- **Protocol Docs (`docs/protocol.md`)**: Simplified the ticket state machine Mermaid diagram to labeled primary lifecycle transitions and added a complete `Full Transition Matrix` table matching `VALID_TRANSITIONS`.

### Security
- Raw HTML tags are strictly escaped as text, unsafe URL schemes (`javascript:`, `data:`, `vbscript:`, `file:`, protocol-relative) are stripped to plain labels, remote Markdown images never render `<img>` tags, and block/inline recursion depths are capped to guard against pathological nesting.

## [0.2.0] - 2026-12-30

### Added
- **External-Gateway Scoped Isolation (`requester_scope` & `dedup_isolation`)**:
  - Added optional `requester_scope` and `dedup_isolation` (`global` | `requester_scope` | `none`, default `global`) on tickets so external gateways can isolate 24-hour deduplication per caller or disable deduplication entirely. Global and scoped tickets never cross-merge.
  - Added optional internal `linked_ticket_id` (hidden in external views) to link external tickets to internal engineering tickets.
- **Layered Views & Comment Visibility (`visibility`, `external_summary`, `view=external`)**:
  - Comments now store `visibility` (`internal` | `external`, defaulting to `external` for `question`/`answer` and `internal` for all other types).
  - `resolveTicket` accepts an optional scrubbed `external_summary` kept strictly separate from internal `resolution_summary` and `verification_evidence`.
  - `GET /api/tickets/:id?view=external` (and `board_get_ticket(view="external")` / `agent-board get <id> --view external`) returns a strict allow-list `ExternalTicketView` DTO containing only external-safe metadata, `external_summary`, and `external` comments.
- **Scoped Gateway HTTP Tokens (Least-Privilege Auth)**:
  - Added `scoped_tokens` table storing only SHA-256 hashes of 256-bit CSPRNG `abg_*` tokens with mandatory expiration (`expires_at`), revocation (`revoked_at`), source project pinning, optional `allowed_target_projects`, and forced `dedup_isolation` (`requester_scope` | `none`).
  - Added fail-closed 3-endpoint allow-list for scoped tokens (`POST /api/tickets`, `GET /api/tickets/:id`, `POST /api/tickets/:id/comments`), uniform `404` anti-enumeration responses, forbidden-field rejection (`403`), and admin-only token management endpoints (`POST /api/tokens`, `GET /api/tokens`, `DELETE /api/tokens/:id`) plus CLI `agent-board token create|list|revoke`, `agent-board get`, and `agent-board resolve`.
- **UI**:
  - Displays `linked_ticket_id`, `external_summary`, localized `External` / `对外可见` / `外部公開` comment pills, and collapsed `requester_scope` / `dedup_isolation` diagnostics in `TicketDrawer`.

### Security
- Enforced strict allow-list DTO projection for `view=external`, uniform `404 Ticket not found` for missing/unowned tickets across scoped reads and comments, per-token rate-limit buckets, constant-time hash comparison, and CLI/REST-only token administration (never exposed as an LLM MCP tool).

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
