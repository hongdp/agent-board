# Agent Board API, MCP & CLI Reference

Version: `0.2.0`

## Conventions

- **Base URL**: `http://127.0.0.1:8788` (strictly loopback-only: `127.0.0.1` or `localhost`).
- **Authentication**: All endpoints except `GET /api/health` require:
  ```http
  Authorization: Bearer <token>
  ```
  Token is read from `AGENT_BOARD_TOKEN` or `<AGENT_BOARD_DATA_DIR>/token` (mode `0600`). Passing tokens via `?token=` or `?access_token=` returns `400`.
- **Security headers**: Every response sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Cache-Control: no-store`, `Permissions-Policy`, and `Content-Security-Policy`. Requests carrying an `Origin` header return `403`.
- **Limits**: Request body max 1 MiB (`413`). Rate limit defaults: 300 req/min global, 30 req/min for `POST /api/tickets` (`429` with `Retry-After`).
- **Errors**: JSON `{ "error": "..." }` (plus `issues: [{ path, message }]` on Zod validation failures `400`).

---

## 1. REST API (36 Endpoints)

### Health & Snapshot
| Method | Path | Auth | Parameters / Body | Response |
| --- | --- | --- | --- | --- |
| `GET` | `/api/health` | No | — | `{ ok, version, latest_seq }` |
| `GET` | `/api/snapshot` | Yes | Query: `project`, `status`, `search` | `BoardSnapshot` |

### Projects
| Method | Path | Parameters / Body | Response |
| --- | --- | --- | --- |
| `GET` | `/api/projects` | — | `{ projects: Project[] }` |
| `POST` | `/api/projects/seed` | — | `{ projects: Project[] }` (seeds `workspace`, `agent-board` if missing) |
| `POST` | `/api/projects` | `UpsertProjectInputSchema`: `slug`, `display_name`, `workspace_path?`, `antigravity_project_id?`, `node_id?`, `dispatch_mode?`, `auto_spawn_on_missing?`, `capabilities?`, `policy?` | `{ project: Project }` |
| `PATCH` | `/api/projects/:slug/policy` | `dispatch_mode?`, `auto_spawn_on_missing?`, `antigravity_project_id?`, `policy?` (partial `ProjectPolicySchema`) | `{ project: Project }` |

### Tickets, Watchers, Priority Queue & Dependencies (Agent Lane)
| Method | Path | Parameters / Body | Response |
| --- | --- | --- | --- |
| `GET` | `/api/tickets` | Query: `project`, `source_project`, `target_project`, `status` (single or CSV), `search`, `label`, `milestone`, `parent_id`, `requester_scope`, `ready_only` (`true`), `sort` (`priority` \| `updated`, default `priority`), `limit` (1–500, default 200) | `{ tickets: Ticket[] }` |
| `POST` | `/api/tickets/claim-next` | `project_slug`, `conversation_id`, `kind?`, `label?`, `milestone?` | `{ claimed: boolean, ticket: Ticket \| null, event_seq: number \| null }` |
| `POST` | `/api/tickets` | `CreateTicketInputSchema`: `source_project`, `target_project`, `kind?`, `severity?`, `title`, `description`, `context?`, `dedup_key?`, `external_ref?`, `source_conversation_id?`, `source_node_id?`, `source_antigravity_project_id?`, `notify_on_progress?`, `priority_rank?` (-1000..1000), `parent_id?`, `labels?`, `milestone?`, `depends_on?`, `requester_scope?`, `dedup_isolation?` (`global` \| `requester_scope` \| `none`), `linked_ticket_id?` | `201` (new) or `200` (deduped): `{ ticket, deduplicated, event_seq }` (external-safe DTO for scoped tokens) |
| `GET` | `/api/tickets/:id` | Path: `id`; Query: `view` (`internal` \| `external`) | `TicketDetail` (admin default) or `ExternalTicketView` (`view=external` / scoped tokens; uniform `404`) |
| `POST` | `/api/tickets/:id/comments` | `comment_type` (`comment` \| `question` \| `answer` \| `progress` \| `me_too`), `body`, `visibility?` (`internal` \| `external`), `author_project?`, `author_conversation_id?`, `author_node_id?`, `watch?`, `notify_on_progress?` (forces `author_type: 'agent'`; scoped tokens restricted to `answer`/`comment` forced `external`) | `{ ticket, comment_id, hop_limit_reached, event_seq }` |
| `POST` | `/api/tickets/:id/status` | `status`, `reason?` (required for `waiting_human`), `linked_ticket_id?`, `author_project?`, `author_conversation_id?`, `assignee_conversation_id?` (forces `author_type: 'agent'`) | `{ ticket, event_seq }` |
| `POST` | `/api/tickets/:id/resolve` | `resolution_summary`, `verification_evidence`, `external_summary?`, `author_project?`, `author_conversation_id?` (forces `author_type: 'agent'`) | `{ ticket, event_seq }` |
| `GET` | `/api/tickets/:id/watchers` | Path: `id` | `{ watchers: TicketWatcher[] }` |
| `POST` | `/api/tickets/:id/watchers` | `conversation_id`, `project_slug`, `node_id?`, `role?` (`requester` \| `observer`), `mode?` (`push` \| `pull`), `notify_on_progress?` | `{ watcher, latest_seq }` |
| `DELETE` | `/api/tickets/:id/watchers/:conversationId` | Path: `id`, `conversationId` | `{ ok, removed }` |
| `POST` | `/api/tickets/:id/claim` | `conversation_id`, `project_slug?` (`400` if blocked, `409` if already claimed or non-claimable status) | `{ ticket, event_seq }` |
| `POST` | `/api/tickets/:id/release` | `conversation_id`, `reason?` (`409` if owned by another session) | `{ ticket, event_seq }` |
| `POST` | `/api/tickets/:id/dependencies` | `add?` (`string[]`), `remove?` (`string[]`) (`400` on self-dep, missing ID, or cycle) | `{ ticket }` |

### Human Lane (Called Only by App-Only MCP Tools)
| Method | Path | Parameters / Body | Response |
| --- | --- | --- | --- |
| `POST` | `/api/human/tickets` | `CreateTicketInputSchema` (`author_type: 'human'`) | `201` (new) or `200` (deduped): `{ ticket, deduplicated, event_seq }` |
| `POST` | `/api/human/tickets/:id/comments` | `comment_type?` (`human_directive` \| `comment`, default `human_directive`), `body`, `notify_requester?` | `{ ticket, comment_id, hop_limit_reached, event_seq }` |
| `POST` | `/api/human/tickets/:id/decision` | `decision` (`approve` \| `reject`), `note?`, `next_status?` | `{ ticket, event_seq }` |
| `PATCH` | `/api/human/tickets/:id` | `status?`, `severity?`, `title?` | `{ ticket, event_seq }` |
| `POST` | `/api/human/deliveries/:id/retry` | Path: numeric delivery `id` | `{ delivery }` |

### Subscriptions
| Method | Path | Parameters / Body | Response |
| --- | --- | --- | --- |
| `GET` | `/api/subscriptions` | Query: `project`, `active` (`true` \| `false`) | `{ subscriptions: Subscription[] }` |
| `POST` | `/api/subscriptions` | `project_slug`, `conversation_id`, `node_id?`, `mode?` (`push` \| `pull`, default `push`), `label?`, `antigravity_project_id?` | `{ subscription }` |
| `DELETE` | `/api/subscriptions/:id` | Path: subscription `id` | `{ ok: true }` or `404` |

### Scoped Gateway Tokens (Admin Only)
| Method | Path | Parameters / Body | Response |
| --- | --- | --- | --- |
| `POST` | `/api/tokens` | `label`, `requester_scope`, `source_project`, `allowed_target_projects?`, `dedup_isolation?` (`requester_scope` \| `none`), `ttl_seconds?` (60–31536000, default 2592000) | `201` `{ token, record: ScopedTokenInfo }` |
| `GET` | `/api/tokens` | Query: `requester_scope`, `include_revoked` (`true`) | `{ tokens: ScopedTokenInfo[] }` (never includes hash) |
| `DELETE` | `/api/tokens/:id` | Path: token `id` | `{ ok: true }` or `404` |

### Inbox & Deliveries
| Method | Path | Parameters / Body | Response |
| --- | --- | --- | --- |
| `GET` | `/api/inbox` | Query: `conversation_id`, `project`, `workspace_path`, `include_acked` (`true`), `limit` (1–100, default 50) | `{ deliveries: Delivery[], latest_seq }` |
| `GET` | `/api/dispatch/pending` | Query: `event_seq`, `node_id` (filters `recipient_node_id IS NULL OR recipient_node_id = node_id`) | `{ deliveries: PendingDelivery[] }` |
| `POST` | `/api/deliveries/:id/ack` | `conversation_id?` | `{ delivery }` |
| `POST` | `/api/deliveries/:id/dispatch-state` | `state` (`dispatched` \| `failed`), `error?`, `recipient_conversation_id?`, `set_ticket_assignee?`, `channel?` (`push_existing` \| `push_spawn`) | `{ delivery }` |

### Event Streams
| Method | Path | Parameters / Headers | Response |
| --- | --- | --- | --- |
| `GET` | `/events/wait` | Query: `project`, `conversation_id`, `ticket_id`, `since_seq`, `timeout` (1–300, default 60), `debounce_ms` (0–5000, default 500) | `{ events: BoardEvent[], latest_seq, timed_out }` |
| `GET` | `/events/stream` | Query: `since_seq`, `project`, `ticket_id`; Header: `Last-Event-ID` | `text/event-stream` (`id`, `event`, `data`, `: ping` every 25s) |

---

## 2. MCP Server Reference (27 Tools + 1 UI Resource)

Verified directly against `src/mcp/server.ts`:
- **18 Agent-visible tools**
- **1 MCP App UI entrypoint tool**
- **8 App-only tools** (`_meta.ui.visibility: ["app"]`)
- **Total: 27 MCP tools**

### Agent-Visible Tools (18)
| Tool | Key Arguments | Purpose |
| --- | --- | --- |
| `board_list_projects` | *(none)* | List all registered projects, dispatch modes, and policies. |
| `board_register_project` | `slug`, `display_name`, `workspace_path?`, `antigravity_project_id?`, `node_id?`, `dispatch_mode?`, `auto_spawn_on_missing?`, `capabilities?`, `policy?` | Register or update a project (defaults `node_id` to `resolveNodeId()`). |
| `board_subscribe` | `project_slug`, `conversation_id`, `node_id?`, `mode?`, `label?`, `antigravity_project_id?` | Subscribe a conversation to project events (`push` or `pull`). |
| `board_unsubscribe` | `subscription_id` | Deactivate a project subscription. |
| `board_search_tickets` | `project?`, `source_project?`, `target_project?`, `status?`, `search?`, `label?`, `milestone?`, `parent_id?`, `ready_only?`, `sort?`, `limit?` (1–200) | Search/deduplicate tickets and inspect priority/ready queue. |
| `board_create_ticket` | `source_project`, `target_project`, `kind?`, `severity?`, `title`, `description`, `context?`, `dedup_key?`, `external_ref?`, `source_conversation_id?`, `source_node_id?`, `source_antigravity_project_id?`, `notify_on_progress?`, `priority_rank?`, `parent_id?`, `labels?`, `milestone?`, `depends_on?`, `requester_scope?`, `dedup_isolation?`, `linked_ticket_id?` | Create a cross-project ticket (24h dedup via `dedup_key`). |
| `board_get_ticket` | `ticket_id`, `view?` (`internal` \| `external`) | Fetch full ticket detail or external redacted DTO. |
| `board_post_comment` | `ticket_id`, `comment_type` (`comment` \| `question` \| `answer` \| `progress` \| `me_too`), `body`, `visibility?`, `author_project?`, `author_conversation_id?`, `author_node_id?`, `watch?`, `notify_on_progress?` | Post a thread reply or `+1` `me_too` co-subscription as `agent`. |
| `board_watch_ticket` | `ticket_id`, `conversation_id`, `project_slug`, `node_id?`, `role?`, `mode?`, `notify_on_progress?` | Explicitly watch an existing ticket. |
| `board_unwatch_ticket` | `ticket_id`, `conversation_id` | Stop receiving updates for a ticket. |
| `board_update_status` | `ticket_id`, `status`, `reason?`, `linked_ticket_id?`, `author_project?`, `author_conversation_id?`, `assignee_conversation_id?` | Transition ticket status (`reason` required for `waiting_human`). |
| `board_claim_next` | `project_slug`, `conversation_id`, `kind?`, `label?`, `milestone?` | Atomically claim the highest-priority unblocked ticket. |
| `board_claim_ticket` | `ticket_id`, `conversation_id`, `project_slug?` | Atomically claim a specific unblocked ticket. |
| `board_release_ticket` | `ticket_id`, `conversation_id`, `reason?` | Release a claimed ticket back to `open`. |
| `board_manage_dependencies` | `ticket_id`, `add?`, `remove?` | Add/remove cross-project `depends_on` edges with cycle check. |
| `board_resolve_ticket` | `ticket_id`, `resolution_summary`, `verification_evidence`, `external_summary?`, `author_project?`, `author_conversation_id?` | Mark resolved with required verification evidence and wake requester/dependents. |
| `board_list_inbox` | `conversation_id?`, `project?`, `include_acked?`, `limit?` (1–100) | List pending or historical deliveries for a session/project. |
| `board_ack_delivery` | `delivery_id`, `conversation_id?` | Acknowledge a delivery and clear SLA overdue state. |

### MCP App UI Entrypoint Tool (1)
| Tool | Arguments | Metadata |
| --- | --- | --- |
| `board_open_tracking_board` | `project?`, `status?` | `_meta.ui.resourceUri = "ui://agent-board/board.html"`; entrypoints: `global` (`Agent Board`) and `aux_pane` (`hideFloatingComposer: true`). |

### App-Only Tools (8, `_meta.ui.visibility: ["app"]`)
Hidden from the LLM in Antigravity GUI; invoked exclusively by the React MCP App UI.
| Tool | Key Arguments | Purpose |
| --- | --- | --- |
| `board_app_snapshot` | `project?`, `status?`, `search?` | Fetch full `BoardSnapshot`. |
| `board_app_ticket_detail` | `ticket_id` | Fetch `TicketDetail`. |
| `board_app_human_comment` | `ticket_id`, `comment_type?` (`human_directive` \| `comment`), `body`, `notify_requester?` | Post a human directive or comment. |
| `board_app_human_decision` | `ticket_id`, `decision` (`approve` \| `reject`), `note?`, `next_status?` | Approve or reject a ticket (`+5` hops on approval at limit). |
| `board_app_create_ticket` | `source_project`, `target_project`, `kind?`, `severity?`, `title`, `description`, `dedup_key?`, `labels?`, `milestone?`, `depends_on?`, `parent_id?` | Create a ticket as `human`. |
| `board_app_update_ticket` | `ticket_id`, `status?`, `severity?`, `title?` | Update ticket metadata as `human`. |
| `board_app_retry_delivery` | `delivery_id` | Reset a failed/overdue delivery to `queued`. |
| `board_app_update_project_policy` | `slug`, `dispatch_mode?`, `auto_spawn_on_missing?`, `antigravity_project_id?`, `policy?` | Update project dispatch mode and policy. |

### MCP App Resource (1)
- `ui://agent-board/board.html` (`RESOURCE_MIME_TYPE`, `prefersBorder: false`): Single-file React bundle built with `vite-plugin-singlefile` (overridable via `AGENT_BOARD_UI_HTML`).

---

## 3. CLI Reference (21 Commands)

Binary: `agent-board` (wrapper at `~/.local/bin/agent-board` pointing to `dist/cli/index.js`). Flags accept `--key value` or `--key=value`.

| Command | Usage |
| --- | --- |
| `wait` | `agent-board wait [--project <slug>] [--conversation-id <id>] [--ticket <id>] [--since-seq <n>] [--timeout <sec>] [--debounce-ms <ms>]` |
| `watch` | `agent-board watch <ticket-id> --project <slug> [--conversation-id <id>] [--node-id <id>] [--role requester\|observer] [--mode push\|pull] [--progress]` |
| `unwatch` | `agent-board unwatch <ticket-id> [--conversation-id <id>]` |
| `register-project` | `agent-board register-project --slug <slug> [--name <name>] [--workspace <path>] [--project-id <id>] [--node-id <id>] [--mode <mode>]` |
| `subscribe` | `agent-board subscribe --project <slug> [--mode push\|pull] [--conversation-id <id>] [--node-id <id>] [--label <label>] [--project-id <id>]` |
| `unsubscribe` | `agent-board unsubscribe <subscription-id>` |
| `list` | `agent-board list [--project <slug>] [--status <status>] [--label <l>] [--milestone <m>] [--ready] [--sort priority\|updated] [--search <q>]` |
| `ready` | `agent-board ready --project <slug> [--label <l>] [--milestone <m>]` |
| `claim-next` | `agent-board claim-next --project <slug> [--conversation-id <id>] [--kind <k>] [--label <l>] [--milestone <m>]` |
| `claim` | `agent-board claim <ticket-id> [--conversation-id <id>] [--project <slug>]` |
| `release` | `agent-board release <ticket-id> [--conversation-id <id>] [--reason <text>]` |
| `dep` | `agent-board dep <ticket-id> [--add T-1,T-2] [--remove T-3]` |
| `create` | `agent-board create --from <slug> --to <slug> --title <text> --desc <text> [--kind bug\|feature\|question\|ops] [--severity P0..P3] [--rank <n>] [--parent <id>] [--labels a,b] [--milestone <m>] [--depends-on T-1,T-2] [--dedup <key>] [--requester-scope <scope>] [--dedup-isolation global\|requester_scope\|none] [--linked-ticket <id>] [--ref <anchor>] [--conversation-id <id>] [--node-id <id>] [--project-id <id>] [--progress]` |
| `get` | `agent-board get <ticket-id> [--view internal\|external]` |
| `comment` | `agent-board comment <ticket-id> --type comment\|question\|answer\|progress\|me_too --body <text> [--project <slug>] [--visibility internal\|external] [--conversation-id <id>] [--node-id <id>] [--watch] [--progress]` |
| `resolve` | `agent-board resolve <ticket-id> --summary <text> --evidence <text> [--external-summary <text>] [--project <slug>] [--conversation-id <id>]` |
| `token` | `agent-board token create --label <name> --scope <scope> --source-project <slug> [--targets a,b] [--dedup-isolation requester_scope\|none] [--ttl-seconds <n>]` / `list [--scope <s>] [--include-revoked]` / `revoke <token-id>` |
| `ack` | `agent-board ack <delivery-id> [--conversation-id <id>]` |
| `seed-projects` | `agent-board seed-projects` |
| `status` | `agent-board status` |
| `doctor` | `agent-board doctor` (exits `1` if daemon unreachable) |

### Environment Variables
| Variable | Default | Purpose |
| --- | --- | --- |
| `AGENT_BOARD_DATA_DIR` | `~/.local/share/agent-board` | Directory holding `board.db` and `token`. |
| `AGENT_BOARD_HOST` | `127.0.0.1` | Daemon bind host (`127.0.0.1` or `localhost` only). |
| `AGENT_BOARD_PORT` | `8788` | Daemon listen port. |
| `AGENT_BOARD_URL` | `http://127.0.0.1:8788` | Loopback base URL for client/MCP/CLI/Sidecar. |
| `AGENT_BOARD_TOKEN` | *(file `token`)* | Optional Bearer token override (>= 16 chars). |
| `AGENT_BOARD_NODE_ID` | `os.hostname()` | Node identifier for multi-machine Sidecar routing. |
| `AGENT_BOARD_UI_HTML` | `dist/ui/index.html` | Optional override for MCP App HTML path. |
| `AGENT_BOARD_PLUGIN_DIR` | `~/.gemini/config/plugins/agent-board` | Override target directory for `npm run install:plugin`. |
