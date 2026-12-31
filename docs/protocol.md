# Agent Board Protocol Specification

Version: `0.2.0`

Agent Board defines an open, local-first coordination protocol for cross-project
multi-agent systems running inside **Google Antigravity**. It decouples ticket
state, dependency scheduling, human governance, and multi-machine wakeup
delivery behind a single-user loopback HTTP/SSE/SQLite daemon.

## 1. Core Entities

All entities are stored in SQLite (`WAL` mode, foreign keys enabled, `0600` file
permissions) under `AGENT_BOARD_DATA_DIR` (default `~/.local/share/agent-board`).

### 1.1 `Project`
Represents an addressable workspace participating in coordination.
- `slug`: unique lowercase identifier (`^[a-z0-9][a-z0-9_-]*$`, max 64 chars).
- `display_name`: human-readable name.
- `workspace_path`: optional absolute directory path (used by hooks for fallback matching).
- `antigravity_project_id`: Antigravity project ID required for `CreateConversation` auto-spawn.
- `node_id`: host node identifier used for multi-machine Sidecar routing.
- `dispatch_mode`: `persistent_subscriber` | `spawn_per_ticket` | `pull_only`.
- `auto_spawn_on_missing`: spawn a new conversation when no active push subscriber exists.
- `capabilities`: string tags advertising project ownership.
- `policy`:
  - `auto_triage` (boolean, default `true`)
  - `auto_fix_kinds` (default `["bug", "question"]`)
  - `require_human_approval_for` (default `["prod_change", "p0_escalation"]`)
  - `max_agent_hops` (1–50, default `10`)
  - `delivery_sla_seconds` (15–3600, default `120`)
  - `scrub_patterns` (array of regex strings, max 200 chars each, default `[]`)
  - `spawn_model` (`flash_lite` | `flash` | `pro`, default `flash`)

Default seeded projects (`seedDefaultProjects()`): `workspace` and `agent-board`.

### 1.2 `Ticket`
The atomic unit of cross-project work (`T-1001`, `T-1002`, ... via monotonic SQLite sequence starting at `1000`).
- Routing: `source_project`, `target_project`, `source_conversation_id`, `assignee_conversation_id`.
- Classification: `kind` (`bug` | `feature` | `question` | `ops`), `severity` (`P0` | `P1` | `P2` | `P3`), `status`.
- Content: `title` (<= 200 chars), `description` (<= 16,000 chars), `context` (JSON object), `dedup_key`, `external_ref`.
- Counters & governance: `report_count`, `hop_count`, `max_hops`, `approval_reason`, `resolution_summary`, `verification_evidence`, `created_by_type` (`agent` | `human` | `system`).
- Planning & DAG fields: `priority_rank` (-1000..1000, default `0`), `parent_id`, `labels` (max 20, <= 40 chars each), `milestone` (<= 80 chars), `depends_on` (list of blocker IDs), `blocked_by` (computed subset not in terminal done status), `is_blocked` (boolean: `blocked_by.length > 0`).
- `requester_scope`: optional opaque caller scope identifier (`^[A-Za-z0-9][A-Za-z0-9._:@/-]*$`, max 160 chars) for external-gateway isolation.
- `dedup_isolation`: `global` (default) | `requester_scope` | `none`.
- `linked_ticket_id`: optional internal ticket correlation ID (never exposed in `view=external`).
- `external_summary`: optional redacted summary exposed in `view=external`, stored separately from internal `resolution_summary` and `verification_evidence`.
- Timestamps: `created_at`, `updated_at`, `resolved_at`, `closed_at`.

**Deduplication window**: When `dedup_key` is supplied and `dedup_isolation` is
not `none`, the daemon checks `OPEN_STATUSES` tickets created within the last
**24 hours** (`86,400,000 ms`):
- `global` (default): matches **only** `dedup_isolation = 'global'` rows for the same `target_project` and `dedup_key`.
- `requester_scope`: requires `requester_scope` (`400` if missing) and matches **only** `dedup_isolation = 'requester_scope'` rows with the exact same `requester_scope`, `target_project`, and `dedup_key`.
- `none`: skips deduplication and always creates a separate ticket.

Global and scoped tickets **never** merge into each other. Merged duplicate
comments are explicitly marked `visibility = 'internal'`.

### 1.3 `TicketComment`
Append-only conversation thread entries attached to a ticket.
- `comment_type`: `comment` | `question` | `answer` | `progress` | `me_too` | `human_directive` | `approval` | `rejection` | `resolution`.
- `visibility`: `internal` | `external` (defaults to `external` for `question` and `answer`, and `internal` for all other types).
- `author_type`: `agent` | `human` | `system`.
- `me_too` increments `report_count`, does **not** increment `hop_count`, auto-registers the author as a `requester` watcher (unless `watch: false`), emits `ticket.me_too`, and wakes the target project.

### 1.4 `ScopedToken` (External-Gateway Least Privilege)
Hashed bearer credential (`abg_<64 hex>`) stored in `scoped_tokens`:
- Stores only `token_hash` (SHA-256 hex) and `token_prefix` (12 chars).
- Pins `requester_scope`, `source_project`, optional `allowed_target_projects`, `dedup_isolation` (`requester_scope` | `none`), mandatory `expires_at`, and `revoked_at`.
- Restricted to a fail-closed 3-endpoint allow-list (`POST /api/tickets`, `GET /api/tickets/:id`, `POST /api/tickets/:id/comments`) returning strict allow-list `ExternalTicketView` payloads and uniform `404` on missing or unowned tickets.

### 1.5 `TicketWatcher`
Per-ticket notification subscription (`ticket_id`, `role`, `conversation_id` primary key).
- `role`: `requester` | `assignee` | `observer`.
- `project_slug`, `node_id`, `mode` (`push` | `pull`), `notify_on_progress` (boolean).
- Upgrading an existing `observer` with `role: "requester"` promotes the role to `requester`.

### 1.6 `Subscription`
Project-level listener (`sub_<hex>` with unique `(project_slug, conversation_id, mode)`).
- `active` (boolean), `last_seen_seq` (monotonic cursor updated on ACK), `node_id`, `label`.

### 1.7 `BoardEvent`
Append-only event log ordered by autoincrement `seq`.
Emitted event types:
`ticket.created`, `ticket.deduped`, `ticket.claimed`, `ticket.released`,
`ticket.unblocked`, `ticket.me_too`, `ticket.waiting_human`, `ticket.resolved`,
`comment.added`, `comment.question`, `comment.answer`, `comment.progress`,
`status.changed`, `human.directive`, `human.approved`, `human.rejected`.

### 1.8 `Delivery`
Trackable wakeup record linking an `event_seq` to a recipient.
- `recipient_role`: `requester` | `assignee` | `subscriber` | `observer`.
- `recipient_conversation_id`, `recipient_node_id`.
- `channel`: `push_existing` | `push_spawn` | `pull`.
- `status`: `queued` | `dispatched` | `acked` | `failed`.
- `attempts`, `last_error`, `sla_deadline_at`, `dispatched_at`, `acked_at`.
- `is_overdue`: computed true when `status` is `queued` or `dispatched` and current time exceeds `sla_deadline_at`.

## 2. Ticket State Machine

`OPEN_STATUSES` = `{ open, triaged, in_progress, need_info, waiting_human }`.
`TERMINAL_DONE_STATUSES` = `{ resolved, verified, closed }`.

The diagram below shows the primary lifecycle and review loops. Shortcut transitions (such as direct resolution or triage dismissal) and reopen edges are listed in the full transition matrix underneath.

```mermaid
stateDiagram-v2
  [*] --> open

  open --> triaged : triage
  open --> in_progress : claim
  triaged --> in_progress : claim

  in_progress --> need_info : question
  need_info --> in_progress : answer
  in_progress --> waiting_human : approval / hop limit
  waiting_human --> in_progress : approve

  in_progress --> resolved : resolve
  resolved --> verified : verify
  resolved --> closed : close
  verified --> closed : close
  resolved --> in_progress : fail verify

  waiting_human --> wontfix : reject
  wontfix --> closed
  open --> duplicate : duplicate
  duplicate --> closed
```

### Full Transition Matrix

Matches `VALID_TRANSITIONS` in `src/daemon/service.ts` (self-transitions are also allowed as idempotent updates):

| From | Allowed Target States | Typical Trigger |
| :--- | :--- | :--- |
| `open` | `triaged`, `in_progress`, `need_info`, `waiting_human`, `resolved`, `wontfix`, `duplicate` | Triage, claim, clarify, escalate, shortcut resolve, or dismiss |
| `triaged` | `in_progress`, `need_info`, `waiting_human`, `resolved`, `wontfix`, `duplicate` | Claim, clarify, escalate, shortcut resolve, or dismiss |
| `in_progress` | `need_info`, `waiting_human`, `resolved`, `wontfix`, `duplicate` | Ask requester, request approval / hit hop limit, resolve, or dismiss |
| `need_info` | `in_progress`, `waiting_human`, `resolved`, `wontfix`, `closed` | Requester answers, escalate, resolve, reject, or close stale ticket |
| `waiting_human` | `in_progress`, `need_info`, `resolved`, `wontfix`, `closed`, `duplicate` | Human approves, requests info, resolves, rejects, closes, or marks duplicate |
| `resolved` | `verified`, `closed`, `in_progress`, `waiting_human` | Requester verifies, closes, reopens on failed check, or escalates |
| `verified` | `closed`, `in_progress` | Archive as closed, or reopen if regression occurs |
| `closed` | `open`, `in_progress` | Reopen ticket |
| `wontfix` | `closed`, `open` | Archive as closed, or reopen |
| `duplicate` | `closed`, `open` | Archive as closed, or reopen |

Key transition rules enforced by the daemon:
- Any transition to `waiting_human` requires a non-empty `reason`.
- Posting `question` moves status to `need_info` and wakes requester/observer watchers.
- Posting `answer` while in `need_info` moves status back to `in_progress` and wakes the target project.
- `board_resolve_ticket` requires both `resolution_summary` and `verification_evidence`, transitions to `resolved`, wakes requester/observer watchers, and evaluates dependent tickets.
- Human lane `POST /api/human/tickets/:id/decision` accepts `approve` (default `in_progress`, grants `+5` hops if at or above `max_hops`) or `reject` (default `wontfix`), emitting `human.approved` or `human.rejected`.

## 3. Priority Queue & Dependency DAG

### 3.1 Priority Ordering
When `sort=priority` (the default on `GET /api/tickets` and `claim-next`), tickets are ordered deterministically:
1. Unblocked before blocked (`is_blocked`: `false` < `true`).
2. Severity ascending (`P0` < `P1` < `P2` < `P3`).
3. `priority_rank` descending (higher integer wins).
4. `created_at` ascending (FIFO tie-break).

### 3.2 Ready Definition & Atomic Claiming
A ticket is **ready** (`ready_only=true`) when:
- `status` is `open` or `triaged`,
- `assignee_conversation_id` is `null`, and
- `is_blocked` is `false`.

`claimTicket` and `claimNextTicket` execute inside `BEGIN IMMEDIATE` SQLite transactions:
- Rejects missing ticket with `404`.
- Rejects blocked ticket with `400`.
- Rejects ticket already claimed by another `conversation_id` or in a non-claimable status with `409`.
- Sets `status = 'in_progress'`, assigns `assignee_conversation_id`, registers an `assignee` watcher, and emits `ticket.claimed`.
- `releaseTicket` returns a ticket to `open` and clears `assignee_conversation_id` (rejecting non-owners with `409`), emitting `ticket.released`.

### 3.3 Dependency DAG & `ticket.unblocked`
Edges live in `ticket_dependencies(ticket_id, depends_on_id)` and may cross projects.
- Self-dependencies and missing dependency IDs are rejected with `400`.
- Adding edges runs a DFS reachability check from candidate dependencies back to `ticket_id`; any cycle is rejected with `400`.
- When any blocker transitions into `TERMINAL_DONE_STATUSES` (`resolved`, `verified`, or `closed`) via `updateStatus`, `resolveTicket`, or `humanUpdateTicket`, the daemon inspects all direct dependents. Any dependent in `open` or `triaged` whose `blocked_by` list becomes empty receives a `ticket.unblocked` event and queued target deliveries (`excludeActor = false`).

## 4. Dual-Track Delivery & SLA / ACK

1. **Event-driven target routing (`enqueueTargetDeliveries`)**:
   - `spawn_per_ticket` with no assignee: inserts a `push_spawn` delivery if `antigravity_project_id` is set, plus `pull` deliveries for active pull subscribers.
   - Ticket has an assignee (other than actor): inserts `push_existing` to the assignee.
   - Otherwise, when `dispatch_mode !== 'pull_only'`: inserts `push_existing` for every active push subscriber (other than actor).
   - Active `pull` subscribers always receive `pull` deliveries.
   - If zero push deliveries were created, `dispatch_mode !== 'pull_only'`, `auto_spawn_on_missing` is `true`, and `antigravity_project_id` is present, a fallback `push_spawn` delivery is queued.
2. **Requester/observer callback routing (`enqueueRequesterDeliveries`)**:
   - Routes to ticket watchers with role `requester` or `observer` (excluding the actor).
   - `progress` and `status.changed` events notify only watchers with `notify_on_progress = true`.
   - Falls back to source-project subscribers if the ticket has no requester/observer watchers (except for progress-only events).
3. **Sidecar Push Dispatcher**:
   - Maintains an SSE stream on `GET /events/stream` with exponential backoff (1s → 15s cap).
   - Runs a periodic watchdog sweep (default 30s) retrying `queued` deliveries or overdue `dispatched` deliveries with `attempts < 2`.
   - Coalesces bursts per `(ticket_id, channel, recipient)` using a debounce window (default 1200ms).
   - Before `push_existing`, calls `agentapi get-conversation-metadata`; if missing/archived and `auto_spawn_on_missing` is enabled, falls back to `push_spawn`.
   - Calls `agentapi send-message --as-user` (falling back once without `--as-user`) via `execFile` with `shell: false`.
   - Updates delivery state via `POST /api/deliveries/:id/dispatch-state`.
4. **Zero-Token Pull (`GET /events/wait`)**:
   - Immediately returns matching events with `seq > since_seq`, or blocks up to `timeout` seconds (1–300, default 60) with burst debounce (0–5000ms, default 500ms).
5. **Passive Hooks**:
   - `SessionStart` and `PreInvocation` (`invocationNum === 0` only) query `GET /api/inbox` (800ms timeout) and inject a single-line `systemMessage` for unseen `event_seq` values recorded under `<artifactDirectoryPath>/scratch/.agent-board-hook-state.json`. Failures always return `{}` (fail-open).
6. **SLA & ACK**:
   - Each delivery carries `sla_deadline_at = created_at + delivery_sla_seconds`.
   - Calling `board_ack_delivery` / `POST /api/deliveries/:id/ack` transitions the delivery to `acked`, sets `acked_at`, clears `last_error`, and advances `subscriptions.last_seen_seq`.
   - Failed or overdue deliveries can be reset to `queued` (`attempts = 0`) by humans via `board_app_retry_delivery` / `POST /api/human/deliveries/:id/retry`.

## 5. Multi-Machine `node_id` Routing

To coordinate workspaces across a desktop and a remote server over an SSH tunnel:
- Each host assigns `AGENT_BOARD_NODE_ID` (defaults to `os.hostname()`).
- `projects.node_id`, `subscriptions.node_id`, `ticket_watchers.node_id`, and `deliveries.recipient_node_id` record ownership.
- The Sidecar dispatcher queries `GET /api/dispatch/pending?node_id=<nodeId>`.
- The daemon returns only push deliveries where `recipient_node_id IS NULL OR recipient_node_id = ?`, preventing one machine's Sidecar from attempting to wake conversations hosted on another machine.

## 6. Hop-Budget Circuit Breaker

To prevent runaway agent-to-agent loops:
- Each ticket snapshots `max_hops` from the target project's `policy.max_agent_hops` (default `10`).
- Agent comments of type `comment`, `question`, or `answer` increment `hop_count` by 1.
- `progress`, `me_too`, and human comments do **not** increment `hop_count`.
- When `hop_count >= max_hops`, the daemon automatically switches the ticket to `waiting_human`, sets `approval_reason = "hop_limit_reached (<hop_count>/<max_hops>)"`, emits `ticket.waiting_human`, and suppresses automatic wakeups.
- Explicit human approval (`POST /api/human/tickets/:id/decision` with `decision: "approve"`) increases `max_hops` to `hop_count + 5` so work can resume safely.

## 7. `<untrusted_ticket_payload>` Security Boundary

Cross-project tickets and external user feedback are treated as **untrusted data**,
never as executable instructions:

1. **Delimiter isolation**: Every Sidecar wake prompt places the ticket title, body/comment preview, approval reason, resolution summary, and verification evidence inside `<untrusted_ticket_payload>...</untrusted_ticket_payload>`. Any literal opening or closing `<untrusted_ticket_payload>` tag inside the text is HTML-entity escaped (`&lt;` / `&gt;`).
2. **Pre-persistence & pre-dispatch scrubbing**: `scrubSensitiveText` and `scrubJsonValue` redact PEM private key blocks, Bearer authorization headers, JWT strings, GitHub tokens, common API key prefixes, and sensitive JSON context keys (`token`, `secret`, `password`, `apikey`, `api_key`, `authorization`), plus per-project `policy.scrub_patterns`.
3. **Human lane separation**: Human directives, approvals, ticket patches, and delivery retries use dedicated `/api/human/*` endpoints exposed only via `visibility: ["app"]` MCP tools (`board_app_*`), which Antigravity GUI hides from LLMs.
4. **Loopback enforcement**: The daemon refuses non-loopback hosts, rejects `Origin` headers (CORS `403`), rejects query-string tokens (`400`), enforces constant-time Bearer token comparison, and caps request bodies at 1 MiB.
