import crypto from 'node:crypto';
import type { BoardDb } from './db.js';
import { EventBus } from './events.js';
import { generateScopedToken, hashScopedToken, timingSafeEqualStrings } from '../shared/auth.js';
import { getServerMessages } from '../shared/i18n.js';
import { scrubJsonValue, scrubSensitiveText } from '../shared/sanitize.js';
import {
  DEFAULT_PROJECT_POLICY,
  OPEN_STATUSES,
  ProjectPolicySchema,
  type AuthorType,
  type BoardEvent,
  type BoardSnapshot,
  type CommentType,
  type CommentVisibility,
  type DedupIsolation,
  type Delivery,
  type DeliveryChannel,
  type DeliveryStatus,
  type DispatchMode,
  type ExternalCommentView,
  type ExternalTicketView,
  type Project,
  type ProjectPolicy,
  type ScopedTokenInfo,
  type Subscription,
  type SubscriptionMode,
  type Ticket,
  type TicketComment,
  type TicketDetail,
  type TicketKind,
  type TicketSeverity,
  type TicketStatus,
  type TicketWatcher,
} from '../shared/types.js';

export class BoardServiceError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = 'BoardServiceError';
  }
}

interface RawProjectRow {
  slug: string;
  display_name: string;
  workspace_path: string | null;
  antigravity_project_id: string | null;
  node_id?: string | null;
  dispatch_mode: string;
  auto_spawn_on_missing: number;
  capabilities_json: string;
  policy_json: string;
  created_at: string;
  updated_at: string;
}

interface RawTicketRow {
  id: string;
  source_project: string;
  target_project: string;
  kind: string;
  severity: string;
  status: string;
  title: string;
  description: string;
  context_json: string;
  dedup_key: string | null;
  external_ref: string | null;
  report_count: number;
  hop_count: number;
  max_hops: number;
  source_conversation_id: string | null;
  assignee_conversation_id: string | null;
  approval_reason: string | null;
  resolution_summary: string | null;
  verification_evidence: string | null;
  created_by_type: string;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  closed_at: string | null;
  priority_rank?: number;
  parent_id?: string | null;
  labels_json?: string;
  milestone?: string | null;
  requester_scope?: string | null;
  dedup_isolation?: string;
  linked_ticket_id?: string | null;
  external_summary?: string | null;
}

interface RawCommentRow {
  id: number;
  ticket_id: string;
  author_type: string;
  author_project: string | null;
  author_conversation_id: string | null;
  comment_type: string;
  visibility?: string;
  body: string;
  created_at: string;
}

interface RawScopedTokenRow {
  id: string;
  label: string;
  token_prefix: string;
  token_hash: string;
  requester_scope: string;
  source_project: string;
  allowed_target_projects_json: string;
  dedup_isolation: string;
  expires_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
  created_at: string;
}

interface RawEventRow {
  seq: number;
  event_type: string;
  ticket_id: string | null;
  source_project: string | null;
  target_project: string | null;
  actor_type: string;
  actor_conversation_id: string | null;
  payload_json: string;
  created_at: string;
}

interface RawDeliveryRow {
  id: number;
  event_seq: number;
  ticket_id: string | null;
  target_project: string;
  recipient_role: string;
  recipient_conversation_id: string | null;
  recipient_node_id?: string | null;
  channel: string;
  status: string;
  attempts: number;
  last_error: string | null;
  sla_deadline_at: string;
  dispatched_at: string | null;
  acked_at: string | null;
  created_at: string;
}

interface RawSubscriptionRow {
  id: string;
  project_slug: string;
  conversation_id: string;
  node_id?: string | null;
  mode: string;
  label: string | null;
  active: number;
  last_seen_seq: number;
  created_at: string;
  updated_at: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function parseJsonSafe<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function rowToProject(row: RawProjectRow): Project {
  const parsedPolicy = parseJsonSafe<Record<string, unknown>>(row.policy_json, {});
  const policyResult = ProjectPolicySchema.safeParse({ ...DEFAULT_PROJECT_POLICY, ...parsedPolicy });
  return {
    slug: row.slug,
    display_name: row.display_name,
    workspace_path: row.workspace_path,
    antigravity_project_id: row.antigravity_project_id,
    node_id: row.node_id ?? null,
    dispatch_mode: row.dispatch_mode as DispatchMode,
    auto_spawn_on_missing: row.auto_spawn_on_missing === 1,
    capabilities: parseJsonSafe<string[]>(row.capabilities_json, []),
    policy: policyResult.success ? policyResult.data : DEFAULT_PROJECT_POLICY,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function rowToTicket(row: RawTicketRow, dependsOn: string[] = [], blockedBy: string[] = []): Ticket {
  return {
    id: row.id,
    source_project: row.source_project,
    target_project: row.target_project,
    kind: row.kind as TicketKind,
    severity: row.severity as TicketSeverity,
    status: row.status as TicketStatus,
    title: row.title,
    description: row.description,
    context: parseJsonSafe<Record<string, unknown>>(row.context_json, {}),
    dedup_key: row.dedup_key,
    external_ref: row.external_ref,
    report_count: row.report_count,
    hop_count: row.hop_count,
    max_hops: row.max_hops,
    source_conversation_id: row.source_conversation_id,
    assignee_conversation_id: row.assignee_conversation_id,
    approval_reason: row.approval_reason,
    resolution_summary: row.resolution_summary,
    verification_evidence: row.verification_evidence,
    created_by_type: row.created_by_type as AuthorType,
    created_at: row.created_at,
    updated_at: row.updated_at,
    resolved_at: row.resolved_at,
    closed_at: row.closed_at,
    priority_rank: row.priority_rank ?? 0,
    parent_id: row.parent_id ?? null,
    labels: parseJsonSafe<string[]>(row.labels_json ?? '[]', []),
    milestone: row.milestone ?? null,
    depends_on: dependsOn,
    blocked_by: blockedBy,
    is_blocked: blockedBy.length > 0,
    requester_scope: row.requester_scope ?? null,
    dedup_isolation:
      row.dedup_isolation === 'requester_scope' || row.dedup_isolation === 'none'
        ? row.dedup_isolation
        : 'global',
    linked_ticket_id: row.linked_ticket_id ?? null,
    external_summary: row.external_summary ?? null,
  };
}

function defaultCommentVisibility(commentType: CommentType): CommentVisibility {
  return commentType === 'question' || commentType === 'answer' ? 'external' : 'internal';
}

function rowToComment(row: RawCommentRow): TicketComment {
  return {
    id: row.id,
    ticket_id: row.ticket_id,
    author_type: row.author_type as AuthorType,
    author_project: row.author_project,
    author_conversation_id: row.author_conversation_id,
    comment_type: row.comment_type as CommentType,
    visibility: row.visibility === 'external' ? 'external' : 'internal',
    body: row.body,
    created_at: row.created_at,
  };
}

function rowToScopedTokenInfo(row: RawScopedTokenRow, nowMs = Date.now()): ScopedTokenInfo {
  const expiresMs = Date.parse(row.expires_at);
  const isActive = row.revoked_at === null && Number.isFinite(expiresMs) && expiresMs > nowMs;
  return {
    id: row.id,
    label: row.label,
    token_prefix: row.token_prefix,
    requester_scope: row.requester_scope,
    source_project: row.source_project,
    allowed_target_projects: parseJsonSafe<string[]>(row.allowed_target_projects_json, []),
    dedup_isolation: row.dedup_isolation === 'none' ? 'none' : 'requester_scope',
    expires_at: row.expires_at,
    revoked_at: row.revoked_at,
    last_used_at: row.last_used_at,
    created_at: row.created_at,
    is_active: isActive,
  };
}

const TERMINAL_DONE_STATUSES: ReadonlySet<TicketStatus> = new Set(['resolved', 'verified', 'closed']);

const SEVERITY_ORDER: Record<TicketSeverity, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

function compareTicketsByPriority(a: Ticket, b: Ticket): number {
  if (a.is_blocked !== b.is_blocked) return a.is_blocked ? 1 : -1;
  const sevDiff = (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9);
  if (sevDiff !== 0) return sevDiff;
  if (b.priority_rank !== a.priority_rank) return b.priority_rank - a.priority_rank;
  return a.created_at.localeCompare(b.created_at);
}

function rowToEvent(row: RawEventRow): BoardEvent {
  return {
    seq: row.seq,
    event_type: row.event_type,
    ticket_id: row.ticket_id,
    source_project: row.source_project,
    target_project: row.target_project,
    actor_type: row.actor_type as AuthorType,
    actor_conversation_id: row.actor_conversation_id,
    payload: parseJsonSafe<Record<string, unknown>>(row.payload_json, {}),
    created_at: row.created_at,
  };
}

function rowToDelivery(row: RawDeliveryRow, nowMs = Date.now()): Delivery {
  const status = row.status as DeliveryStatus;
  const deadlineMs = Date.parse(row.sla_deadline_at);
  const isOverdue =
    (status === 'queued' || status === 'dispatched') && Number.isFinite(deadlineMs) && nowMs > deadlineMs;
  return {
    id: row.id,
    event_seq: row.event_seq,
    ticket_id: row.ticket_id,
    target_project: row.target_project,
    recipient_role: row.recipient_role as 'requester' | 'assignee' | 'subscriber' | 'observer',
    recipient_conversation_id: row.recipient_conversation_id,
    recipient_node_id: row.recipient_node_id ?? null,
    channel: row.channel as DeliveryChannel,
    status,
    attempts: row.attempts,
    last_error: row.last_error,
    sla_deadline_at: row.sla_deadline_at,
    dispatched_at: row.dispatched_at,
    acked_at: row.acked_at,
    created_at: row.created_at,
    is_overdue: isOverdue,
  };
}

function rowToSubscription(row: RawSubscriptionRow): Subscription {
  return {
    id: row.id,
    project_slug: row.project_slug,
    conversation_id: row.conversation_id,
    node_id: row.node_id ?? null,
    mode: row.mode as SubscriptionMode,
    label: row.label,
    active: row.active === 1,
    last_seen_seq: row.last_seen_seq,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

const VALID_TRANSITIONS: Record<TicketStatus, ReadonlySet<TicketStatus>> = {
  open: new Set(['open', 'triaged', 'in_progress', 'need_info', 'waiting_human', 'resolved', 'wontfix', 'duplicate']),
  triaged: new Set(['triaged', 'in_progress', 'need_info', 'waiting_human', 'resolved', 'wontfix', 'duplicate']),
  in_progress: new Set(['in_progress', 'need_info', 'waiting_human', 'resolved', 'wontfix', 'duplicate']),
  need_info: new Set(['need_info', 'in_progress', 'waiting_human', 'resolved', 'wontfix', 'closed']),
  waiting_human: new Set(['waiting_human', 'in_progress', 'need_info', 'resolved', 'wontfix', 'closed', 'duplicate']),
  resolved: new Set(['resolved', 'verified', 'closed', 'in_progress', 'waiting_human']),
  verified: new Set(['verified', 'closed', 'in_progress']),
  closed: new Set(['closed', 'open', 'in_progress']),
  wontfix: new Set(['wontfix', 'closed', 'open']),
  duplicate: new Set(['duplicate', 'closed', 'open']),
};

export const DEDUP_WINDOW_MS = 24 * 60 * 60 * 1000;

export class BoardService {
  public readonly eventBus: EventBus;

  constructor(private readonly boardDb: BoardDb) {
    this.eventBus = new EventBus(
      (params) => this.readEventsSince(params),
      () => this.getLatestSeq(),
    );
  }

  getLatestSeq(): number {
    const row = this.boardDb.db.prepare(`SELECT COALESCE(MAX(seq), 0) AS latest_seq FROM events`).get() as {
      latest_seq: number;
    };
    return row?.latest_seq ?? 0;
  }

  private getScrubPatternsForProjects(...slugs: Array<string | null | undefined>): string[] {
    const set = new Set<string>();
    for (const slug of slugs) {
      if (!slug) continue;
      const proj = this.getProject(slug);
      if (proj) {
        for (const p of proj.policy.scrub_patterns) {
          set.add(p);
        }
      }
    }
    return [...set];
  }

  readEventsSince(params: {
    sinceSeq: number;
    projectSlug?: string;
    conversationId?: string;
    ticketId?: string;
  }): BoardEvent[] {
    const sqlParts = [`SELECT * FROM events WHERE seq > ?`];
    const bindings: Array<string | number> = [params.sinceSeq];

    if (params.ticketId) {
      sqlParts.push(`AND ticket_id = ?`);
      bindings.push(params.ticketId);
    }

    if (params.projectSlug && params.conversationId) {
      sqlParts.push(
        `AND (target_project = ? OR source_project = ? OR EXISTS (SELECT 1 FROM deliveries d WHERE d.event_seq = events.seq AND d.recipient_conversation_id = ?))`,
      );
      bindings.push(params.projectSlug, params.projectSlug, params.conversationId);
    } else if (params.projectSlug) {
      sqlParts.push(`AND (target_project = ? OR source_project = ?)`);
      bindings.push(params.projectSlug, params.projectSlug);
    } else if (params.conversationId) {
      sqlParts.push(
        `AND (EXISTS (SELECT 1 FROM deliveries d WHERE d.event_seq = events.seq AND d.recipient_conversation_id = ?) OR EXISTS (SELECT 1 FROM ticket_watchers w WHERE w.ticket_id = events.ticket_id AND w.conversation_id = ?))`,
      );
      bindings.push(params.conversationId, params.conversationId);
    }

    sqlParts.push(`ORDER BY seq ASC LIMIT 100`);
    const rows = this.boardDb.db.prepare(sqlParts.join(' ')).all(...bindings) as unknown as RawEventRow[];
    return rows.map(rowToEvent);
  }

  private insertEvent(input: {
    event_type: string;
    ticket_id: string | null;
    source_project: string | null;
    target_project: string | null;
    actor_type: AuthorType;
    actor_conversation_id: string | null;
    payload: Record<string, unknown>;
  }): BoardEvent {
    const ts = nowIso();
    const info = this.boardDb.db
      .prepare(
        `INSERT INTO events (event_type, ticket_id, source_project, target_project, actor_type, actor_conversation_id, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.event_type,
        input.ticket_id,
        input.source_project,
        input.target_project,
        input.actor_type,
        input.actor_conversation_id,
        JSON.stringify(input.payload),
        ts,
      );
    const seq = Number(info.lastInsertRowid);
    return {
      seq,
      event_type: input.event_type,
      ticket_id: input.ticket_id,
      source_project: input.source_project,
      target_project: input.target_project,
      actor_type: input.actor_type,
      actor_conversation_id: input.actor_conversation_id,
      payload: input.payload,
      created_at: ts,
    };
  }

  private insertDelivery(input: {
    event_seq: number;
    ticket_id: string | null;
    target_project: string;
    recipient_role: 'requester' | 'assignee' | 'subscriber' | 'observer';
    recipient_conversation_id: string | null;
    recipient_node_id?: string | null;
    channel: DeliveryChannel;
    slaSeconds: number;
  }): void {
    const existing = this.boardDb.db
      .prepare(
        `SELECT id FROM deliveries
         WHERE event_seq = ? AND target_project = ? AND recipient_role = ?
           AND COALESCE(recipient_conversation_id, '') = COALESCE(?, '')
           AND channel = ?`,
      )
      .get(
        input.event_seq,
        input.target_project,
        input.recipient_role,
        input.recipient_conversation_id,
        input.channel,
      );
    if (existing) return;

    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const slaDeadlineAt = new Date(now + input.slaSeconds * 1000).toISOString();
    this.boardDb.db
      .prepare(
        `INSERT INTO deliveries (event_seq, ticket_id, target_project, recipient_role, recipient_conversation_id, recipient_node_id, channel, status, attempts, last_error, sla_deadline_at, dispatched_at, acked_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', 0, NULL, ?, NULL, NULL, ?)`,
      )
      .run(
        input.event_seq,
        input.ticket_id,
        input.target_project,
        input.recipient_role,
        input.recipient_conversation_id,
        input.recipient_node_id ?? null,
        input.channel,
        slaDeadlineAt,
        createdAt,
      );
  }

  private enqueueTargetDeliveries(event: BoardEvent, ticket: Ticket, excludeActor = true): void {
    const project = this.getProject(ticket.target_project);
    if (!project) return;
    const slaSeconds = project.policy.delivery_sla_seconds;
    const actor = excludeActor ? event.actor_conversation_id : null;

    if (project.dispatch_mode === 'spawn_per_ticket' && !ticket.assignee_conversation_id) {
      if (project.antigravity_project_id) {
        this.insertDelivery({
          event_seq: event.seq,
          ticket_id: ticket.id,
          target_project: ticket.target_project,
          recipient_role: 'assignee',
          recipient_conversation_id: null,
          recipient_node_id: project.node_id,
          channel: 'push_spawn',
          slaSeconds,
        });
      }
      this.enqueuePullSubscribers(event, ticket.target_project, slaSeconds, actor);
      return;
    }

    let pushCount = 0;

    if (ticket.assignee_conversation_id && ticket.assignee_conversation_id !== actor) {
      const assigneeWatcher = this.getTicketWatchers(ticket.id).find(
        (w) => w.conversation_id === ticket.assignee_conversation_id,
      );
      this.insertDelivery({
        event_seq: event.seq,
        ticket_id: ticket.id,
        target_project: ticket.target_project,
        recipient_role: 'assignee',
        recipient_conversation_id: ticket.assignee_conversation_id,
        recipient_node_id: assigneeWatcher?.node_id ?? project.node_id,
        channel: 'push_existing',
        slaSeconds,
      });
      pushCount += 1;
    } else if (project.dispatch_mode !== 'pull_only') {
      const pushSubs = this.listSubscriptions({ project: ticket.target_project, active: true }).filter(
        (s) => s.mode === 'push' && s.conversation_id !== actor,
      );
      for (const sub of pushSubs) {
        this.insertDelivery({
          event_seq: event.seq,
          ticket_id: ticket.id,
          target_project: ticket.target_project,
          recipient_role: 'subscriber',
          recipient_conversation_id: sub.conversation_id,
          recipient_node_id: sub.node_id ?? project.node_id,
          channel: 'push_existing',
          slaSeconds,
        });
        pushCount += 1;
      }
    }

    this.enqueuePullSubscribers(event, ticket.target_project, slaSeconds, actor);

    if (
      pushCount === 0 &&
      project.dispatch_mode !== 'pull_only' &&
      project.auto_spawn_on_missing &&
      project.antigravity_project_id
    ) {
      this.insertDelivery({
        event_seq: event.seq,
        ticket_id: ticket.id,
        target_project: ticket.target_project,
        recipient_role: 'assignee',
        recipient_conversation_id: null,
        recipient_node_id: project.node_id,
        channel: 'push_spawn',
        slaSeconds,
      });
    }
  }

  private enqueuePullSubscribers(
    event: BoardEvent,
    projectSlug: string,
    slaSeconds: number,
    actor: string | null,
  ): void {
    const pullSubs = this.listSubscriptions({ project: projectSlug, active: true }).filter(
      (s) => s.mode === 'pull' && s.conversation_id !== actor,
    );
    for (const sub of pullSubs) {
      this.insertDelivery({
        event_seq: event.seq,
        ticket_id: event.ticket_id,
        target_project: projectSlug,
        recipient_role: 'subscriber',
        recipient_conversation_id: sub.conversation_id,
        channel: 'pull',
        slaSeconds,
      });
    }
  }

  private enqueueRequesterDeliveries(
    event: BoardEvent,
    ticket: Ticket,
    excludeActor = true,
    options: { onlyProgressOptIn?: boolean } = {},
  ): void {
    const sourceProj = this.getProject(ticket.source_project);
    const slaSeconds = sourceProj?.policy.delivery_sla_seconds ?? 120;
    const actor = excludeActor ? event.actor_conversation_id : null;

    const watchers = this.getTicketWatchers(ticket.id).filter(
      (w) =>
        (w.role === 'requester' || w.role === 'observer') &&
        w.conversation_id !== actor &&
        (!options.onlyProgressOptIn || w.notify_on_progress),
    );

    if (watchers.length > 0) {
      for (const w of watchers) {
        const wProj = this.getProject(w.project_slug);
        this.insertDelivery({
          event_seq: event.seq,
          ticket_id: ticket.id,
          target_project: w.project_slug,
          recipient_role: w.role === 'observer' ? 'observer' : 'requester',
          recipient_conversation_id: w.conversation_id,
          recipient_node_id: w.node_id ?? wProj?.node_id ?? null,
          channel: w.mode === 'pull' ? 'pull' : 'push_existing',
          slaSeconds: wProj?.policy.delivery_sla_seconds ?? slaSeconds,
        });
      }
      return;
    }

    if (options.onlyProgressOptIn) {
      return;
    }

    // Fallback to source project subscribers if ticket has no requester watcher
    const sourceSubs = this.listSubscriptions({ project: ticket.source_project, active: true }).filter(
      (s) => s.conversation_id !== actor,
    );
    for (const sub of sourceSubs) {
      this.insertDelivery({
        event_seq: event.seq,
        ticket_id: ticket.id,
        target_project: ticket.source_project,
        recipient_role: 'requester',
        recipient_conversation_id: sub.conversation_id,
        recipient_node_id: sub.node_id ?? sourceProj?.node_id ?? null,
        channel: sub.mode === 'pull' ? 'pull' : 'push_existing',
        slaSeconds,
      });
    }
  }

  private addWatcher(
    ticketId: string,
    role: 'requester' | 'assignee' | 'observer',
    projectSlug: string,
    conversationId: string,
    mode: SubscriptionMode = 'push',
    notifyOnProgress?: boolean,
    nodeId?: string | null,
  ): TicketWatcher {
    const existing = this.boardDb.db
      .prepare(`SELECT * FROM ticket_watchers WHERE ticket_id = ? AND conversation_id = ? LIMIT 1`)
      .get(ticketId, conversationId) as
      | {
          ticket_id: string;
          role: 'requester' | 'assignee' | 'observer';
          project_slug: string;
          conversation_id: string;
          node_id?: string | null;
          mode: string;
          notify_on_progress: number;
          created_at: string;
        }
      | undefined;

    if (existing) {
      const nextRole =
        role === 'requester' && existing.role === 'observer'
          ? 'requester'
          : existing.role;
      const nextNotify =
        notifyOnProgress === undefined ? existing.notify_on_progress : notifyOnProgress ? 1 : 0;
      const nextNodeId = nodeId !== undefined ? nodeId : (existing.node_id ?? null);
      if (nextRole !== existing.role) {
        this.boardDb.db
          .prepare(`DELETE FROM ticket_watchers WHERE ticket_id = ? AND conversation_id = ?`)
          .run(ticketId, conversationId);
        this.boardDb.db
          .prepare(
            `INSERT INTO ticket_watchers (ticket_id, role, project_slug, conversation_id, node_id, mode, notify_on_progress, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(ticketId, nextRole, projectSlug, conversationId, nextNodeId, mode, nextNotify, existing.created_at);
      } else {
        this.boardDb.db
          .prepare(
            `UPDATE ticket_watchers SET project_slug = ?, node_id = ?, mode = ?, notify_on_progress = ?
             WHERE ticket_id = ? AND conversation_id = ?`,
          )
          .run(projectSlug, nextNodeId, mode, nextNotify, ticketId, conversationId);
      }
      return {
        ticket_id: ticketId,
        role: nextRole,
        project_slug: projectSlug,
        conversation_id: conversationId,
        node_id: nextNodeId,
        mode,
        notify_on_progress: nextNotify === 1,
        created_at: existing.created_at,
      };
    }

    const notifyFlag = notifyOnProgress ? 1 : 0;
    const resolvedNodeId = nodeId ?? null;
    const ts = nowIso();
    this.boardDb.db
      .prepare(
        `INSERT INTO ticket_watchers (ticket_id, role, project_slug, conversation_id, node_id, mode, notify_on_progress, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(ticketId, role, projectSlug, conversationId, resolvedNodeId, mode, notifyFlag, ts);
    return {
      ticket_id: ticketId,
      role,
      project_slug: projectSlug,
      conversation_id: conversationId,
      node_id: resolvedNodeId,
      mode,
      notify_on_progress: notifyFlag === 1,
      created_at: ts,
    };
  }

  watchTicket(
    ticketId: string,
    input: {
      conversation_id: string;
      project_slug: string;
      node_id?: string;
      role?: 'requester' | 'observer';
      mode?: SubscriptionMode;
      notify_on_progress?: boolean;
    },
  ): { watcher: TicketWatcher; latest_seq: number } {
    const ticket = this.getTicketRow(ticketId);
    if (!ticket) {
      throw new BoardServiceError(`Ticket not found: ${ticketId}`, 404);
    }
    const project = this.getProject(input.project_slug);
    if (!project) {
      throw new BoardServiceError(`Unknown project: ${input.project_slug}`, 400);
    }
    const watcher = this.addWatcher(
      ticketId,
      input.role ?? 'observer',
      input.project_slug,
      input.conversation_id,
      input.mode ?? 'push',
      Boolean(input.notify_on_progress),
      input.node_id ?? project.node_id,
    );
    return { watcher, latest_seq: this.getLatestSeq() };
  }

  unwatchTicket(ticketId: string, conversationId: string): { ok: boolean; removed: number } {
    const ticket = this.getTicketRow(ticketId);
    if (!ticket) {
      throw new BoardServiceError(`Ticket not found: ${ticketId}`, 404);
    }
    const info = this.boardDb.db
      .prepare(`DELETE FROM ticket_watchers WHERE ticket_id = ? AND conversation_id = ?`)
      .run(ticketId, conversationId);
    const removed = Number(info.changes ?? 0);
    return { ok: removed > 0, removed };
  }

  private nextTicketId(): string {
    this.boardDb.db.prepare(`UPDATE sequences SET value = value + 1 WHERE name = 'ticket'`).run();
    const row = this.boardDb.db.prepare(`SELECT value FROM sequences WHERE name = 'ticket'`).get() as { value: number };
    return `T-${row.value}`;
  }

  seedDefaultProjects(): Project[] {
    const defaults = [
      {
        slug: 'workspace',
        display_name: 'Workspace',
        workspace_path: null,
        dispatch_mode: 'persistent_subscriber' as DispatchMode,
        auto_spawn_on_missing: false,
        capabilities: ['general'],
        policy: DEFAULT_PROJECT_POLICY,
      },
      {
        slug: 'agent-board',
        display_name: 'Agent Board',
        workspace_path: null,
        dispatch_mode: 'persistent_subscriber' as DispatchMode,
        auto_spawn_on_missing: true,
        capabilities: ['agent-board', 'ticket-system', 'cross-project-mcp'],
        policy: {
          auto_triage: true,
          auto_fix_kinds: ['bug', 'feature', 'question'] as TicketKind[],
          require_human_approval_for: ['p0_escalation'],
          max_agent_hops: 10,
          delivery_sla_seconds: 120,
          scrub_patterns: [],
          spawn_model: 'flash' as const,
        },
      },
    ];

    for (const def of defaults) {
      if (!this.getProject(def.slug)) {
        this.upsertProject(def);
      }
    }
    return this.listProjects();
  }

  getProject(slug: string): Project | null {
    const row = this.boardDb.db.prepare(`SELECT * FROM projects WHERE slug = ?`).get(slug) as RawProjectRow | undefined;
    return row ? rowToProject(row) : null;
  }

  listProjects(): Project[] {
    const rows = this.boardDb.db.prepare(`SELECT * FROM projects ORDER BY slug ASC`).all() as unknown as RawProjectRow[];
    return rows.map(rowToProject);
  }

  upsertProject(input: {
    slug: string;
    display_name: string;
    workspace_path?: string | null;
    antigravity_project_id?: string | null;
    node_id?: string | null;
    dispatch_mode?: DispatchMode;
    auto_spawn_on_missing?: boolean;
    capabilities?: string[];
    policy?: Partial<ProjectPolicy>;
  }): Project {
    const existing = this.getProject(input.slug);
    const ts = nowIso();
    const mergedPolicy = ProjectPolicySchema.parse({
      ...(existing?.policy ?? DEFAULT_PROJECT_POLICY),
      ...(input.policy ?? {}),
    });

    if (existing) {
      this.boardDb.db
        .prepare(
          `UPDATE projects
           SET display_name = ?, workspace_path = ?, antigravity_project_id = ?, node_id = ?, dispatch_mode = ?,
               auto_spawn_on_missing = ?, capabilities_json = ?, policy_json = ?, updated_at = ?
           WHERE slug = ?`,
        )
        .run(
          input.display_name,
          input.workspace_path !== undefined ? input.workspace_path : existing.workspace_path,
          input.antigravity_project_id !== undefined ? input.antigravity_project_id : existing.antigravity_project_id,
          input.node_id !== undefined ? input.node_id : existing.node_id,
          input.dispatch_mode ?? existing.dispatch_mode,
          (input.auto_spawn_on_missing ?? existing.auto_spawn_on_missing) ? 1 : 0,
          JSON.stringify(input.capabilities ?? existing.capabilities),
          JSON.stringify(mergedPolicy),
          ts,
          input.slug,
        );
    } else {
      this.boardDb.db
        .prepare(
          `INSERT INTO projects (slug, display_name, workspace_path, antigravity_project_id, node_id, dispatch_mode, auto_spawn_on_missing, capabilities_json, policy_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.slug,
          input.display_name,
          input.workspace_path ?? null,
          input.antigravity_project_id ?? null,
          input.node_id ?? null,
          input.dispatch_mode ?? 'persistent_subscriber',
          (input.auto_spawn_on_missing ?? true) ? 1 : 0,
          JSON.stringify(input.capabilities ?? []),
          JSON.stringify(mergedPolicy),
          ts,
          ts,
        );
    }

    return this.getProject(input.slug)!;
  }

  updateProjectPolicy(
    slug: string,
    input: {
      dispatch_mode?: DispatchMode;
      auto_spawn_on_missing?: boolean;
      antigravity_project_id?: string | null;
      policy?: Partial<ProjectPolicy>;
    },
  ): Project {
    const existing = this.getProject(slug);
    if (!existing) {
      throw new BoardServiceError(`Project not found: ${slug}`, 404);
    }
    return this.upsertProject({
      slug: existing.slug,
      display_name: existing.display_name,
      workspace_path: existing.workspace_path,
      antigravity_project_id:
        input.antigravity_project_id !== undefined ? input.antigravity_project_id : existing.antigravity_project_id,
      dispatch_mode: input.dispatch_mode ?? existing.dispatch_mode,
      auto_spawn_on_missing: input.auto_spawn_on_missing ?? existing.auto_spawn_on_missing,
      capabilities: existing.capabilities,
      policy: input.policy,
    });
  }

  createTicket(
    input: {
      source_project: string;
      target_project: string;
      kind: TicketKind;
      severity: TicketSeverity;
      title: string;
      description: string;
      context?: Record<string, unknown>;
      dedup_key?: string;
      external_ref?: string;
      source_conversation_id?: string;
      source_node_id?: string;
      source_antigravity_project_id?: string;
      notify_on_progress?: boolean;
      priority_rank?: number;
      parent_id?: string;
      labels?: string[];
      milestone?: string;
      depends_on?: string[];
      requester_scope?: string;
      dedup_isolation?: DedupIsolation;
      linked_ticket_id?: string;
    },
    createdByType: AuthorType = 'agent',
  ): { ticket: Ticket; deduplicated: boolean; event_seq: number } {
    let emittedEvent: BoardEvent | null = null;

    const result = this.boardDb.transaction(() => {
      const targetProject = this.getProject(input.target_project);
      if (!targetProject) {
        throw new BoardServiceError(`Unknown target project: ${input.target_project}`, 400);
      }

      const dedupIsolation: DedupIsolation = input.dedup_isolation ?? 'global';
      const requesterScope = input.requester_scope?.trim() || null;
      if (dedupIsolation === 'requester_scope' && !requesterScope) {
        throw new BoardServiceError('dedup_isolation="requester_scope" requires requester_scope', 400);
      }

      const linkedTicketId = input.linked_ticket_id?.trim() || null;
      if (linkedTicketId && !this.boardDb.db.prepare(`SELECT id FROM tickets WHERE id = ?`).get(linkedTicketId)) {
        throw new BoardServiceError(`Linked ticket not found: ${linkedTicketId}`, 400);
      }

      // Optionally backfill source project's Antigravity project ID if already registered
      if (input.source_antigravity_project_id) {
        const srcProj = this.getProject(input.source_project);
        if (srcProj && !srcProj.antigravity_project_id) {
          this.boardDb.db
            .prepare(`UPDATE projects SET antigravity_project_id = ?, updated_at = ? WHERE slug = ?`)
            .run(input.source_antigravity_project_id, nowIso(), input.source_project);
        }
      }

      const scrubPatterns = this.getScrubPatternsForProjects(input.source_project, input.target_project);
      const safeTitle = scrubSensitiveText(input.title, scrubPatterns);
      const safeDescription = scrubSensitiveText(input.description, scrubPatterns);
      const safeContext = scrubJsonValue(input.context ?? {}, scrubPatterns) as Record<string, unknown>;
      const ts = nowIso();

      if (input.dedup_key && dedupIsolation !== 'none') {
        const candidates =
          dedupIsolation === 'requester_scope'
            ? (this.boardDb.db
                .prepare(
                  `SELECT * FROM tickets
                   WHERE target_project = ? AND dedup_key = ? AND requester_scope = ? AND dedup_isolation = 'requester_scope'
                   ORDER BY updated_at DESC LIMIT 5`,
                )
                .all(input.target_project, input.dedup_key, requesterScope) as unknown as RawTicketRow[])
            : (this.boardDb.db
                .prepare(
                  `SELECT * FROM tickets
                   WHERE target_project = ? AND dedup_key = ? AND dedup_isolation = 'global'
                   ORDER BY updated_at DESC LIMIT 5`,
                )
                .all(input.target_project, input.dedup_key) as unknown as RawTicketRow[]);
        const cutoffMs = Date.now() - DEDUP_WINDOW_MS;
        const match = candidates.find(
          (row) => OPEN_STATUSES.has(row.status as TicketStatus) && Date.parse(row.created_at) >= cutoffMs,
        );
        if (match) {
          this.boardDb.db
            .prepare(`UPDATE tickets SET report_count = report_count + 1, updated_at = ? WHERE id = ?`)
            .run(ts, match.id);
          this.boardDb.db
            .prepare(
              `INSERT INTO comments (ticket_id, author_type, author_project, author_conversation_id, comment_type, visibility, body, created_at)
               VALUES (?, ?, ?, ?, 'comment', 'internal', ?, ?)`,
            )
            .run(
              match.id,
              createdByType,
              input.source_project,
              input.source_conversation_id ?? null,
              getServerMessages().dedupMergeComment(match.report_count + 1, safeTitle, safeDescription),
              ts,
            );
          if (input.source_conversation_id) {
            const srcProj = this.getProject(input.source_project);
            this.addWatcher(
              match.id,
              'requester',
              input.source_project,
              input.source_conversation_id,
              srcProj?.dispatch_mode === 'pull_only' ? 'pull' : 'push',
              input.notify_on_progress ? true : undefined,
              input.source_node_id ?? srcProj?.node_id ?? null,
            );
          }
          const updatedTicket = this.getTicketRow(match.id)!;
          emittedEvent = this.insertEvent({
            event_type: 'ticket.deduped',
            ticket_id: updatedTicket.id,
            source_project: input.source_project,
            target_project: input.target_project,
            actor_type: createdByType,
            actor_conversation_id: input.source_conversation_id ?? null,
            payload: {
              report_count: updatedTicket.report_count,
              dedup_key: input.dedup_key,
            },
          });
          this.enqueueTargetDeliveries(emittedEvent, updatedTicket);
          return { ticket: updatedTicket, deduplicated: true, event_seq: emittedEvent.seq };
        }
      }

      const id = this.nextTicketId();
      const maxHops = targetProject.policy.max_agent_hops;
      const parentId = input.parent_id?.trim() || null;
      if (parentId && !this.boardDb.db.prepare(`SELECT id FROM tickets WHERE id = ?`).get(parentId)) {
        throw new BoardServiceError(`Parent ticket not found: ${parentId}`, 400);
      }
      const uniqueDeps = [...new Set((input.depends_on ?? []).map((d) => d.trim()).filter(Boolean))];
      for (const depId of uniqueDeps) {
        if (depId === id) {
          throw new BoardServiceError('Ticket cannot depend on itself', 400);
        }
        if (!this.boardDb.db.prepare(`SELECT id FROM tickets WHERE id = ?`).get(depId)) {
          throw new BoardServiceError(`Dependency ticket not found: ${depId}`, 400);
        }
      }
      const cleanLabels = [...new Set((input.labels ?? []).map((l) => l.trim()).filter(Boolean))].slice(0, 20);
      const priorityRank = input.priority_rank ?? 0;
      const milestone = input.milestone?.trim() || null;

      this.boardDb.db
        .prepare(
          `INSERT INTO tickets (
             id, source_project, target_project, kind, severity, status, title, description,
             context_json, dedup_key, external_ref, report_count, hop_count, max_hops,
             source_conversation_id, assignee_conversation_id, approval_reason,
             resolution_summary, verification_evidence, created_by_type, created_at, updated_at, resolved_at, closed_at,
             priority_rank, parent_id, labels_json, milestone,
             requester_scope, dedup_isolation, linked_ticket_id, external_summary
           ) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, 1, 0, ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .run(
          id,
          input.source_project,
          input.target_project,
          input.kind,
          input.severity,
          safeTitle,
          safeDescription,
          JSON.stringify(safeContext),
          input.dedup_key ?? null,
          input.external_ref ?? null,
          maxHops,
          input.source_conversation_id ?? null,
          createdByType,
          ts,
          ts,
          priorityRank,
          parentId,
          JSON.stringify(cleanLabels),
          milestone,
          requesterScope,
          dedupIsolation,
          linkedTicketId,
        );

      for (const depId of uniqueDeps) {
        this.boardDb.db
          .prepare(`INSERT OR IGNORE INTO ticket_dependencies (ticket_id, depends_on_id, created_at) VALUES (?, ?, ?)`)
          .run(id, depId, ts);
      }

      if (input.source_conversation_id) {
        const srcProj = this.getProject(input.source_project);
        this.addWatcher(
          id,
          'requester',
          input.source_project,
          input.source_conversation_id,
          srcProj?.dispatch_mode === 'pull_only' ? 'pull' : 'push',
          Boolean(input.notify_on_progress),
          input.source_node_id ?? srcProj?.node_id ?? null,
        );
      }

      const createdTicket = this.getTicketRow(id)!;
      emittedEvent = this.insertEvent({
        event_type: 'ticket.created',
        ticket_id: createdTicket.id,
        source_project: createdTicket.source_project,
        target_project: createdTicket.target_project,
        actor_type: createdByType,
        actor_conversation_id: input.source_conversation_id ?? null,
        payload: {
          kind: createdTicket.kind,
          severity: createdTicket.severity,
          title: createdTicket.title,
        },
      });
      this.enqueueTargetDeliveries(emittedEvent, createdTicket);
      return { ticket: createdTicket, deduplicated: false, event_seq: emittedEvent.seq };
    });

    if (emittedEvent) {
      this.eventBus.publish(emittedEvent);
    }
    return result;
  }

  private enrichTickets(rows: RawTicketRow[]): Ticket[] {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const placeholders = ids.map(() => '?').join(',');
    const depRows = this.boardDb.db
      .prepare(`SELECT ticket_id, depends_on_id FROM ticket_dependencies WHERE ticket_id IN (${placeholders})`)
      .all(...ids) as unknown as Array<{ ticket_id: string; depends_on_id: string }>;

    const depsByTicket = new Map<string, string[]>();
    const allDepIds = new Set<string>();
    for (const d of depRows) {
      const list = depsByTicket.get(d.ticket_id) ?? [];
      list.push(d.depends_on_id);
      depsByTicket.set(d.ticket_id, list);
      allDepIds.add(d.depends_on_id);
    }

    const statusById = new Map<string, TicketStatus>();
    if (allDepIds.size > 0) {
      const depList = [...allDepIds];
      const depPh = depList.map(() => '?').join(',');
      const stRows = this.boardDb.db
        .prepare(`SELECT id, status FROM tickets WHERE id IN (${depPh})`)
        .all(...depList) as unknown as Array<{ id: string; status: string }>;
      for (const sr of stRows) {
        statusById.set(sr.id, sr.status as TicketStatus);
      }
    }

    return rows.map((row) => {
      const dependsOn = (depsByTicket.get(row.id) ?? []).sort();
      const blockedBy = dependsOn.filter((depId) => {
        const st = statusById.get(depId);
        return st === undefined || !TERMINAL_DONE_STATUSES.has(st);
      });
      return rowToTicket(row, dependsOn, blockedBy);
    });
  }

  private getTicketRow(ticketId: string): Ticket | null {
    const row = this.boardDb.db.prepare(`SELECT * FROM tickets WHERE id = ?`).get(ticketId) as RawTicketRow | undefined;
    if (!row) return null;
    return this.enrichTickets([row])[0];
  }

  private assertNoDependencyCycle(ticketId: string, newDependsOnIds: string[]): void {
    const allEdges = this.boardDb.db
      .prepare(`SELECT ticket_id, depends_on_id FROM ticket_dependencies`)
      .all() as unknown as Array<{ ticket_id: string; depends_on_id: string }>;
    const adj = new Map<string, string[]>();
    for (const edge of allEdges) {
      const list = adj.get(edge.ticket_id) ?? [];
      list.push(edge.depends_on_id);
      adj.set(edge.ticket_id, list);
    }
    const currentList = adj.get(ticketId) ?? [];
    adj.set(ticketId, [...new Set([...currentList, ...newDependsOnIds])]);

    // Check if ticketId is reachable from any of its dependencies
    const visited = new Set<string>();
    const stack = [...(adj.get(ticketId) ?? [])];
    while (stack.length > 0) {
      const curr = stack.pop()!;
      if (curr === ticketId) {
        throw new BoardServiceError(`Circular dependency detected involving ${ticketId}`, 400);
      }
      if (visited.has(curr)) continue;
      visited.add(curr);
      for (const next of adj.get(curr) ?? []) {
        stack.push(next);
      }
    }
  }

  private notifyNewlyUnblockedDependents(
    completedTicketId: string,
    actorType: AuthorType,
    actorConversationId: string | null,
  ): BoardEvent[] {
    const depRows = this.boardDb.db
      .prepare(`SELECT ticket_id FROM ticket_dependencies WHERE depends_on_id = ?`)
      .all(completedTicketId) as unknown as Array<{ ticket_id: string }>;
    if (depRows.length === 0) return [];

    const events: BoardEvent[] = [];
    for (const { ticket_id } of depRows) {
      const dependent = this.getTicketRow(ticket_id);
      if (!dependent) continue;
      if ((dependent.status === 'open' || dependent.status === 'triaged') && !dependent.is_blocked) {
        const ev = this.insertEvent({
          event_type: 'ticket.unblocked',
          ticket_id: dependent.id,
          source_project: dependent.source_project,
          target_project: dependent.target_project,
          actor_type: actorType,
          actor_conversation_id: actorConversationId,
          payload: {
            unblocked_by: completedTicketId,
            title: dependent.title,
          },
        });
        this.enqueueTargetDeliveries(ev, dependent, false);
        events.push(ev);
      }
    }
    return events;
  }

  claimTicket(
    ticketId: string,
    input: { conversation_id: string; project_slug?: string },
  ): { ticket: Ticket; event_seq: number } {
    let emittedEvent: BoardEvent | null = null;
    const result = this.boardDb.transaction(() => {
      const ticket = this.getTicketRow(ticketId);
      if (!ticket) {
        throw new BoardServiceError(`Ticket not found: ${ticketId}`, 404);
      }
      if (ticket.is_blocked) {
        throw new BoardServiceError(`Ticket ${ticketId} is blocked by: ${ticket.blocked_by.join(', ')}`, 400);
      }
      if (ticket.assignee_conversation_id && ticket.assignee_conversation_id !== input.conversation_id) {
        throw new BoardServiceError(`Ticket ${ticketId} is already claimed by another session`, 409);
      }
      if (ticket.status !== 'open' && ticket.status !== 'triaged' && !(ticket.status === 'in_progress' && ticket.assignee_conversation_id === input.conversation_id)) {
        throw new BoardServiceError(`Ticket ${ticketId} cannot be claimed in status ${ticket.status}`, 409);
      }

      const ts = nowIso();
      this.boardDb.db
        .prepare(`UPDATE tickets SET status = 'in_progress', assignee_conversation_id = ?, updated_at = ? WHERE id = ?`)
        .run(input.conversation_id, ts, ticketId);
      this.addWatcher(ticketId, 'assignee', input.project_slug ?? ticket.target_project, input.conversation_id);

      const updatedTicket = this.getTicketRow(ticketId)!;
      emittedEvent = this.insertEvent({
        event_type: 'ticket.claimed',
        ticket_id: updatedTicket.id,
        source_project: updatedTicket.source_project,
        target_project: updatedTicket.target_project,
        actor_type: 'agent',
        actor_conversation_id: input.conversation_id,
        payload: {
          assignee_conversation_id: input.conversation_id,
        },
      });
      return { ticket: updatedTicket, event_seq: emittedEvent.seq };
    });
    if (emittedEvent) this.eventBus.publish(emittedEvent);
    return result;
  }

  claimNextTicket(input: {
    project_slug: string;
    conversation_id: string;
    kind?: TicketKind;
    label?: string;
    milestone?: string;
  }): { claimed: boolean; ticket: Ticket | null; event_seq: number | null } {
    let emittedEvent: BoardEvent | null = null;
    const result = this.boardDb.transaction(() => {
      const candidates = this.listTickets({
        target_project: input.project_slug,
        status: 'open,triaged',
        label: input.label,
        milestone: input.milestone,
        ready_only: true,
        sort: 'priority',
        limit: 100,
      }).filter((t) => !input.kind || t.kind === input.kind);

      if (candidates.length === 0) {
        return { claimed: false, ticket: null, event_seq: null };
      }

      const next = candidates[0];
      const ts = nowIso();
      this.boardDb.db
        .prepare(`UPDATE tickets SET status = 'in_progress', assignee_conversation_id = ?, updated_at = ? WHERE id = ?`)
        .run(input.conversation_id, ts, next.id);
      this.addWatcher(next.id, 'assignee', input.project_slug, input.conversation_id);

      const updatedTicket = this.getTicketRow(next.id)!;
      emittedEvent = this.insertEvent({
        event_type: 'ticket.claimed',
        ticket_id: updatedTicket.id,
        source_project: updatedTicket.source_project,
        target_project: updatedTicket.target_project,
        actor_type: 'agent',
        actor_conversation_id: input.conversation_id,
        payload: {
          assignee_conversation_id: input.conversation_id,
          claim_mode: 'next',
        },
      });
      return { claimed: true, ticket: updatedTicket, event_seq: emittedEvent.seq };
    });
    if (emittedEvent) this.eventBus.publish(emittedEvent);
    return result;
  }

  releaseTicket(
    ticketId: string,
    input: { conversation_id: string; reason?: string },
  ): { ticket: Ticket; event_seq: number } {
    let emittedEvent: BoardEvent | null = null;
    const result = this.boardDb.transaction(() => {
      const ticket = this.getTicketRow(ticketId);
      if (!ticket) {
        throw new BoardServiceError(`Ticket not found: ${ticketId}`, 404);
      }
      if (ticket.assignee_conversation_id && ticket.assignee_conversation_id !== input.conversation_id) {
        throw new BoardServiceError(`Ticket ${ticketId} is claimed by another session`, 409);
      }
      const ts = nowIso();
      this.boardDb.db
        .prepare(`UPDATE tickets SET status = 'open', assignee_conversation_id = NULL, updated_at = ? WHERE id = ?`)
        .run(ts, ticketId);

      const scrubPatterns = this.getScrubPatternsForProjects(ticket.source_project, ticket.target_project);
      const safeReason = input.reason ? scrubSensitiveText(input.reason, scrubPatterns) : null;
      if (safeReason) {
        this.boardDb.db
          .prepare(
            `INSERT INTO comments (ticket_id, author_type, author_project, author_conversation_id, comment_type, body, created_at)
             VALUES (?, 'agent', ?, ?, 'progress', ?, ?)`,
          )
          .run(ticketId, ticket.target_project, input.conversation_id, getServerMessages().releaseClaimComment(safeReason), ts);
      }

      const updatedTicket = this.getTicketRow(ticketId)!;
      emittedEvent = this.insertEvent({
        event_type: 'ticket.released',
        ticket_id: updatedTicket.id,
        source_project: updatedTicket.source_project,
        target_project: updatedTicket.target_project,
        actor_type: 'agent',
        actor_conversation_id: input.conversation_id,
        payload: {
          reason: safeReason,
        },
      });
      return { ticket: updatedTicket, event_seq: emittedEvent.seq };
    });
    if (emittedEvent) this.eventBus.publish(emittedEvent);
    return result;
  }

  manageDependencies(
    ticketId: string,
    input: { add?: string[]; remove?: string[] },
  ): { ticket: Ticket } {
    return this.boardDb.transaction(() => {
      const ticket = this.getTicketRow(ticketId);
      if (!ticket) {
        throw new BoardServiceError(`Ticket not found: ${ticketId}`, 404);
      }
      const toAdd = [...new Set((input.add ?? []).map((d) => d.trim()).filter(Boolean))];
      const toRemove = [...new Set((input.remove ?? []).map((d) => d.trim()).filter(Boolean))];

      for (const depId of toAdd) {
        if (depId === ticketId) {
          throw new BoardServiceError('Ticket cannot depend on itself', 400);
        }
        if (!this.boardDb.db.prepare(`SELECT id FROM tickets WHERE id = ?`).get(depId)) {
          throw new BoardServiceError(`Dependency ticket not found: ${depId}`, 400);
        }
      }

      if (toAdd.length > 0) {
        this.assertNoDependencyCycle(ticketId, toAdd);
        const ts = nowIso();
        for (const depId of toAdd) {
          this.boardDb.db
            .prepare(`INSERT OR IGNORE INTO ticket_dependencies (ticket_id, depends_on_id, created_at) VALUES (?, ?, ?)`)
            .run(ticketId, depId, ts);
        }
      }

      for (const depId of toRemove) {
        this.boardDb.db
          .prepare(`DELETE FROM ticket_dependencies WHERE ticket_id = ? AND depends_on_id = ?`)
          .run(ticketId, depId);
      }

      return { ticket: this.getTicketRow(ticketId)! };
    });
  }

  getTicketDetail(ticketId: string): TicketDetail {
    const ticket = this.getTicketRow(ticketId);
    if (!ticket) {
      throw new BoardServiceError(`Ticket not found: ${ticketId}`, 404);
    }
    const comments = (
      this.boardDb.db
        .prepare(`SELECT * FROM comments WHERE ticket_id = ? ORDER BY created_at ASC, id ASC`)
        .all(ticketId) as unknown as RawCommentRow[]
    ).map(rowToComment);
    const watchers = this.getTicketWatchers(ticketId);
    const deliveries = (
      this.boardDb.db
        .prepare(`SELECT * FROM deliveries WHERE ticket_id = ? ORDER BY id DESC LIMIT 100`)
        .all(ticketId) as unknown as RawDeliveryRow[]
    ).map((r) => rowToDelivery(r));

    return { ticket, comments, watchers, deliveries };
  }

  assertTicketOwnedByScope(ticketId: string, requiredScope: string): Ticket {
    const ticket = this.getTicketRow(ticketId);
    if (!ticket || ticket.requester_scope !== requiredScope) {
      // Uniform 404 prevents ticket-ID enumeration across scopes
      throw new BoardServiceError('Ticket not found', 404);
    }
    return ticket;
  }

  getExternalTicketView(ticketId: string, requiredScope?: string): ExternalTicketView {
    const ticket =
      requiredScope !== undefined
        ? this.assertTicketOwnedByScope(ticketId, requiredScope)
        : this.getTicketRow(ticketId);
    if (!ticket) {
      throw new BoardServiceError('Ticket not found', 404);
    }

    const rawComments = this.boardDb.db
      .prepare(`SELECT * FROM comments WHERE ticket_id = ? AND visibility = 'external' ORDER BY created_at ASC, id ASC`)
      .all(ticketId) as unknown as RawCommentRow[];

    const comments: ExternalCommentView[] = rawComments
      .filter((c) => c.comment_type === 'comment' || c.comment_type === 'question' || c.comment_type === 'answer' || c.comment_type === 'progress')
      .map((c) => ({
        id: c.id,
        comment_type: c.comment_type as ExternalCommentView['comment_type'],
        author_role: c.author_project === ticket.source_project && c.comment_type !== 'question' ? 'requester' : 'support',
        body: c.body,
        created_at: c.created_at,
      }));

    // Strict allow-list projection: never include target_project, source_project,
    // workspace_path, verification_evidence, resolution_summary, linked_ticket_id,
    // watchers, deliveries, requester_scope, or internal comments.
    return {
      ticket_id: ticket.id,
      status: ticket.status,
      kind: ticket.kind,
      severity: ticket.severity,
      title: ticket.title,
      created_at: ticket.created_at,
      updated_at: ticket.updated_at,
      resolved_at: ticket.resolved_at,
      external_summary: ticket.external_summary,
      comments,
    };
  }

  createScopedToken(input: {
    label: string;
    requester_scope: string;
    source_project: string;
    allowed_target_projects?: string[];
    dedup_isolation?: 'requester_scope' | 'none';
    ttl_seconds?: number;
  }): { token: string; record: ScopedTokenInfo } {
    if (!this.getProject(input.source_project)) {
      throw new BoardServiceError(`Unknown source_project: ${input.source_project}`, 400);
    }
    const allowedTargets = [...new Set(input.allowed_target_projects ?? [])];
    for (const slug of allowedTargets) {
      if (!this.getProject(slug)) {
        throw new BoardServiceError(`Unknown allowed target project: ${slug}`, 400);
      }
    }

    const { rawToken, tokenPrefix, tokenHash } = generateScopedToken();
    const id = `tok_${crypto.randomBytes(6).toString('hex')}`;
    const nowMs = Date.now();
    const createdAt = new Date(nowMs).toISOString();
    const ttlSec = input.ttl_seconds ?? 30 * 86400;
    const expiresAt = new Date(nowMs + ttlSec * 1000).toISOString();
    const dedupIsolation = input.dedup_isolation ?? 'requester_scope';

    this.boardDb.db
      .prepare(
        `INSERT INTO scoped_tokens (
           id, label, token_prefix, token_hash, requester_scope, source_project,
           allowed_target_projects_json, dedup_isolation, expires_at, revoked_at, last_used_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
      )
      .run(
        id,
        input.label,
        tokenPrefix,
        tokenHash,
        input.requester_scope,
        input.source_project,
        JSON.stringify(allowedTargets),
        dedupIsolation,
        expiresAt,
        createdAt,
      );

    const row = this.boardDb.db
      .prepare(`SELECT * FROM scoped_tokens WHERE id = ?`)
      .get(id) as unknown as RawScopedTokenRow;
    return { token: rawToken, record: rowToScopedTokenInfo(row, nowMs) };
  }

  listScopedTokens(params: { requester_scope?: string; include_revoked?: boolean } = {}): ScopedTokenInfo[] {
    const where: string[] = [];
    const bindings: string[] = [];
    if (params.requester_scope) {
      where.push(`requester_scope = ?`);
      bindings.push(params.requester_scope);
    }
    if (!params.include_revoked) {
      where.push(`revoked_at IS NULL`);
    }
    const sql = `SELECT * FROM scoped_tokens ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC`;
    const rows = this.boardDb.db.prepare(sql).all(...bindings) as unknown as RawScopedTokenRow[];
    const nowMs = Date.now();
    return rows.map((r) => rowToScopedTokenInfo(r, nowMs));
  }

  revokeScopedToken(tokenId: string): boolean {
    const info = this.boardDb.db
      .prepare(`UPDATE scoped_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`)
      .run(nowIso(), tokenId);
    return Number(info.changes ?? 0) > 0;
  }

  authenticateScopedToken(rawToken: string): ScopedTokenInfo | null {
    if (!rawToken || !rawToken.startsWith('abg_')) return null;
    const candidateHash = hashScopedToken(rawToken);
    const row = this.boardDb.db
      .prepare(`SELECT * FROM scoped_tokens WHERE token_hash = ? LIMIT 1`)
      .get(candidateHash) as unknown as RawScopedTokenRow | undefined;
    if (!row) return null;
    if (!timingSafeEqualStrings(row.token_hash, candidateHash)) return null;
    const nowMs = Date.now();
    if (row.revoked_at !== null) return null;
    const expiresMs = Date.parse(row.expires_at);
    if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) return null;

    const ts = new Date(nowMs).toISOString();
    this.boardDb.db.prepare(`UPDATE scoped_tokens SET last_used_at = ? WHERE id = ?`).run(ts, row.id);
    return rowToScopedTokenInfo({ ...row, last_used_at: ts }, nowMs);
  }

  private getTicketWatchers(ticketId: string): TicketWatcher[] {
    const rows = this.boardDb.db
      .prepare(`SELECT * FROM ticket_watchers WHERE ticket_id = ? ORDER BY created_at ASC`)
      .all(ticketId) as unknown as Array<{
      ticket_id: string;
      role: string;
      project_slug: string;
      conversation_id: string;
      node_id?: string | null;
      mode?: string;
      notify_on_progress?: number;
      created_at: string;
    }>;
    return rows.map((row) => ({
      ticket_id: row.ticket_id,
      role: row.role as 'requester' | 'assignee' | 'observer',
      project_slug: row.project_slug,
      conversation_id: row.conversation_id,
      node_id: row.node_id ?? null,
      mode: (row.mode === 'pull' ? 'pull' : 'push') as SubscriptionMode,
      notify_on_progress: row.notify_on_progress === 1,
      created_at: row.created_at,
    }));
  }

  listTickets(params: {
    project?: string;
    source_project?: string;
    target_project?: string;
    status?: string;
    search?: string;
    label?: string;
    milestone?: string;
    parent_id?: string;
    requester_scope?: string;
    ready_only?: boolean;
    sort?: 'priority' | 'updated';
    limit?: number;
  } = {}): Ticket[] {
    const where: string[] = [];
    const bindings: Array<string | number> = [];

    if (params.project) {
      where.push(`(target_project = ? OR source_project = ?)`);
      bindings.push(params.project, params.project);
    }
    if (params.source_project) {
      where.push(`source_project = ?`);
      bindings.push(params.source_project);
    }
    if (params.target_project) {
      where.push(`target_project = ?`);
      bindings.push(params.target_project);
    }
    if (params.status) {
      const statuses = params.status
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (statuses.length === 1) {
        where.push(`status = ?`);
        bindings.push(statuses[0]);
      } else if (statuses.length > 1) {
        where.push(`status IN (${statuses.map(() => '?').join(',')})`);
        bindings.push(...statuses);
      }
    }
    if (params.milestone) {
      where.push(`milestone = ?`);
      bindings.push(params.milestone);
    }
    if (params.parent_id) {
      where.push(`parent_id = ?`);
      bindings.push(params.parent_id);
    }
    if (params.requester_scope) {
      where.push(`requester_scope = ?`);
      bindings.push(params.requester_scope);
    }
    if (params.search && params.search.trim().length > 0) {
      const like = `%${params.search.trim().slice(0, 100)}%`;
      where.push(`(id LIKE ? OR title LIKE ? OR description LIKE ? OR COALESCE(dedup_key, '') LIKE ?)`);
      bindings.push(like, like, like, like);
    }

    const fetchLimit = params.ready_only || params.label ? 500 : Math.max(1, Math.min(500, params.limit ?? 200));
    bindings.push(fetchLimit);

    const sql = `SELECT * FROM tickets ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC LIMIT ?`;
    const rows = this.boardDb.db.prepare(sql).all(...bindings) as unknown as RawTicketRow[];
    let tickets = this.enrichTickets(rows);

    if (params.label) {
      const want = params.label.trim();
      tickets = tickets.filter((t) => t.labels.includes(want));
    }
    if (params.ready_only) {
      tickets = tickets.filter(
        (t) =>
          (t.status === 'open' || t.status === 'triaged') &&
          !t.assignee_conversation_id &&
          !t.is_blocked,
      );
    }

    const sortMode = params.sort ?? 'priority';
    if (sortMode === 'priority') {
      tickets.sort(compareTicketsByPriority);
    }

    const outLimit = Math.max(1, Math.min(500, params.limit ?? 200));
    return tickets.slice(0, outLimit);
  }

  postComment(
    ticketId: string,
    input: {
      comment_type: CommentType;
      body: string;
      author_type: AuthorType;
      author_project?: string;
      author_conversation_id?: string;
      author_node_id?: string;
      notify_requester?: boolean;
      watch?: boolean;
      notify_on_progress?: boolean;
      visibility?: CommentVisibility;
    },
  ): { ticket: Ticket; comment_id: number; hop_limit_reached: boolean; event_seq: number } {
    const emittedEvents: BoardEvent[] = [];

    const result = this.boardDb.transaction(() => {
      const ticket = this.getTicketRow(ticketId);
      if (!ticket) {
        throw new BoardServiceError(`Ticket not found: ${ticketId}`, 404);
      }

      const scrubPatterns = this.getScrubPatternsForProjects(ticket.source_project, ticket.target_project, input.author_project);
      const safeBody = scrubSensitiveText(input.body, scrubPatterns);
      const visibility: CommentVisibility = input.visibility ?? defaultCommentVisibility(input.comment_type);
      const ts = nowIso();

      const info = this.boardDb.db
        .prepare(
          `INSERT INTO comments (ticket_id, author_type, author_project, author_conversation_id, comment_type, visibility, body, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          ticketId,
          input.author_type,
          input.author_project ?? (input.author_type === 'human' ? null : ticket.target_project),
          input.author_conversation_id ?? null,
          input.comment_type,
          visibility,
          safeBody,
          ts,
        );
      const commentId = Number(info.lastInsertRowid);

      let nextStatus: TicketStatus = ticket.status;
      let hopCount = ticket.hop_count;
      let hopLimitReached = false;
      let approvalReason = ticket.approval_reason;
      const shouldWake =
        input.comment_type === 'question' ||
        input.comment_type === 'answer' ||
        input.comment_type === 'human_directive' ||
        input.comment_type === 'comment' ||
        input.comment_type === 'me_too';

      if (input.comment_type === 'me_too') {
        this.boardDb.db
          .prepare(`UPDATE tickets SET report_count = report_count + 1 WHERE id = ?`)
          .run(ticketId);
      }

      if (input.author_conversation_id) {
        const authorSlug = input.author_project ?? ticket.source_project;
        const authorProj = this.getProject(authorSlug);
        const authorMode: SubscriptionMode = authorProj?.dispatch_mode === 'pull_only' ? 'pull' : 'push';
        if (input.comment_type === 'me_too' && input.watch !== false) {
          this.addWatcher(
            ticketId,
            'requester',
            authorSlug,
            input.author_conversation_id,
            authorMode,
            input.notify_on_progress,
            input.author_node_id ?? authorProj?.node_id ?? null,
          );
        } else if (input.watch === true) {
          this.addWatcher(
            ticketId,
            'observer',
            authorSlug,
            input.author_conversation_id,
            authorMode,
            input.notify_on_progress,
            input.author_node_id ?? authorProj?.node_id ?? null,
          );
        }
      }

      if (input.author_type === 'agent' && input.comment_type !== 'progress' && input.comment_type !== 'me_too') {
        if (input.comment_type === 'question' || input.comment_type === 'answer' || input.comment_type === 'comment') {
          hopCount += 1;
          if (hopCount >= ticket.max_hops) {
            hopLimitReached = true;
            nextStatus = 'waiting_human';
            approvalReason = `hop_limit_reached (${hopCount}/${ticket.max_hops})`;
          }
        }
      }

      if (!hopLimitReached) {
        if (input.comment_type === 'question') {
          nextStatus = 'need_info';
        } else if (input.comment_type === 'answer' && ticket.status === 'need_info') {
          nextStatus = 'in_progress';
        }
      }

      if (
        input.author_type === 'agent' &&
        input.author_conversation_id &&
        input.author_project === ticket.target_project &&
        !ticket.assignee_conversation_id
      ) {
        this.boardDb.db
          .prepare(`UPDATE tickets SET assignee_conversation_id = ? WHERE id = ?`)
          .run(input.author_conversation_id, ticketId);
      }

      this.boardDb.db
        .prepare(`UPDATE tickets SET status = ?, hop_count = ?, approval_reason = ?, updated_at = ? WHERE id = ?`)
        .run(nextStatus, hopCount, approvalReason, ts, ticketId);

      const updatedTicket = this.getTicketRow(ticketId)!;
      const eventType = hopLimitReached
        ? 'ticket.waiting_human'
        : input.comment_type === 'question'
          ? 'comment.question'
          : input.comment_type === 'answer'
            ? 'comment.answer'
            : input.comment_type === 'progress'
              ? 'comment.progress'
              : input.comment_type === 'me_too'
                ? 'ticket.me_too'
                : input.comment_type === 'human_directive'
                  ? 'human.directive'
                  : 'comment.added';

      const event = this.insertEvent({
        event_type: eventType,
        ticket_id: updatedTicket.id,
        source_project: updatedTicket.source_project,
        target_project: updatedTicket.target_project,
        actor_type: input.author_type,
        actor_conversation_id: input.author_conversation_id ?? null,
        payload: {
          comment_id: commentId,
          comment_type: input.comment_type,
          preview: safeBody.slice(0, 240),
          hop_limit_reached: hopLimitReached,
        },
      });
      emittedEvents.push(event);

      if (!hopLimitReached && shouldWake) {
        if (input.author_type === 'human') {
          this.enqueueTargetDeliveries(event, updatedTicket, false);
          if (input.notify_requester) {
            this.enqueueRequesterDeliveries(event, updatedTicket, false);
          }
        } else if (input.comment_type === 'question') {
          this.enqueueRequesterDeliveries(event, updatedTicket);
        } else if (input.comment_type === 'answer' || input.comment_type === 'me_too') {
          this.enqueueTargetDeliveries(event, updatedTicket);
        } else if (input.comment_type === 'comment') {
          // Route general comments to the opposite side
          if (input.author_project === updatedTicket.source_project) {
            this.enqueueTargetDeliveries(event, updatedTicket);
          } else {
            this.enqueueRequesterDeliveries(event, updatedTicket);
          }
        }
      } else if (!hopLimitReached && input.comment_type === 'progress') {
        this.enqueueRequesterDeliveries(event, updatedTicket, true, { onlyProgressOptIn: true });
      }

      return { ticket: updatedTicket, comment_id: commentId, hop_limit_reached: hopLimitReached, event_seq: event.seq };
    });

    for (const ev of emittedEvents) {
      this.eventBus.publish(ev);
    }
    return result;
  }

  updateStatus(
    ticketId: string,
    input: {
      status: TicketStatus;
      reason?: string;
      author_type: AuthorType;
      author_project?: string;
      author_conversation_id?: string;
      assignee_conversation_id?: string;
      linked_ticket_id?: string | null;
    },
  ): { ticket: Ticket; event_seq: number } {
    const emittedEvents: BoardEvent[] = [];

    const result = this.boardDb.transaction(() => {
      const ticket = this.getTicketRow(ticketId);
      if (!ticket) {
        throw new BoardServiceError(`Ticket not found: ${ticketId}`, 404);
      }

      let nextLinkedTicketId = ticket.linked_ticket_id;
      if (input.linked_ticket_id !== undefined) {
        const cleaned = input.linked_ticket_id ? input.linked_ticket_id.trim() : null;
        if (cleaned) {
          if (cleaned === ticketId) {
            throw new BoardServiceError('Ticket cannot link to itself', 400);
          }
          if (!this.boardDb.db.prepare(`SELECT id FROM tickets WHERE id = ?`).get(cleaned)) {
            throw new BoardServiceError(`Linked ticket not found: ${cleaned}`, 400);
          }
        }
        nextLinkedTicketId = cleaned || null;
      }

      const allowed = VALID_TRANSITIONS[ticket.status];
      if (!allowed || !allowed.has(input.status)) {
        throw new BoardServiceError(`Invalid status transition: ${ticket.status} -> ${input.status}`, 400);
      }

      if (input.status === 'waiting_human' && (!input.reason || input.reason.trim().length === 0)) {
        throw new BoardServiceError('Transition to waiting_human requires a reason', 400);
      }

      const scrubPatterns = this.getScrubPatternsForProjects(ticket.source_project, ticket.target_project);
      const safeReason = input.reason ? scrubSensitiveText(input.reason, scrubPatterns) : null;
      const ts = nowIso();
      const approvalReason = input.status === 'waiting_human' ? safeReason : input.status === 'in_progress' ? null : ticket.approval_reason;
      const closedAt = input.status === 'closed' || input.status === 'wontfix' || input.status === 'duplicate' ? ts : ticket.closed_at;
      const assigneeId =
        input.assignee_conversation_id !== undefined
          ? input.assignee_conversation_id
          : input.author_type === 'agent' && input.author_conversation_id && input.status === 'in_progress' && !ticket.assignee_conversation_id
            ? input.author_conversation_id
            : ticket.assignee_conversation_id;

      this.boardDb.db
        .prepare(
          `UPDATE tickets
           SET status = ?, approval_reason = ?, assignee_conversation_id = ?, linked_ticket_id = ?, closed_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(input.status, approvalReason, assigneeId, nextLinkedTicketId, closedAt, ts, ticketId);

      if (assigneeId) {
        this.addWatcher(ticketId, 'assignee', ticket.target_project, assigneeId);
      }

      if (safeReason) {
        this.boardDb.db
          .prepare(
            `INSERT INTO comments (ticket_id, author_type, author_project, author_conversation_id, comment_type, body, created_at)
             VALUES (?, ?, ?, ?, 'progress', ?, ?)`,
          )
          .run(
            ticketId,
            input.author_type,
            input.author_project ?? null,
            input.author_conversation_id ?? null,
            getServerMessages().statusChangeComment(ticket.status, input.status, safeReason),
            ts,
          );
      }

      const updatedTicket = this.getTicketRow(ticketId)!;
      const emittedEvent = this.insertEvent({
        event_type: input.status === 'waiting_human' ? 'ticket.waiting_human' : 'status.changed',
        ticket_id: updatedTicket.id,
        source_project: updatedTicket.source_project,
        target_project: updatedTicket.target_project,
        actor_type: input.author_type,
        actor_conversation_id: input.author_conversation_id ?? null,
        payload: {
          from_status: ticket.status,
          to_status: input.status,
          reason: safeReason,
        },
      });
      emittedEvents.push(emittedEvent);

      if (input.status === 'verified' || input.status === 'closed') {
        this.enqueueTargetDeliveries(emittedEvent, updatedTicket);
      }
      this.enqueueRequesterDeliveries(emittedEvent, updatedTicket, true, { onlyProgressOptIn: true });

      if (TERMINAL_DONE_STATUSES.has(input.status) && !TERMINAL_DONE_STATUSES.has(ticket.status)) {
        emittedEvents.push(
          ...this.notifyNewlyUnblockedDependents(ticketId, input.author_type, input.author_conversation_id ?? null),
        );
      }

      return { ticket: updatedTicket, event_seq: emittedEvent.seq };
    });

    for (const ev of emittedEvents) {
      this.eventBus.publish(ev);
    }
    return result;
  }

  resolveTicket(
    ticketId: string,
    input: {
      resolution_summary: string;
      verification_evidence: string;
      external_summary?: string;
      author_type: AuthorType;
      author_project?: string;
      author_conversation_id?: string;
    },
  ): { ticket: Ticket; event_seq: number } {
    if (!input.resolution_summary.trim() || !input.verification_evidence.trim()) {
      throw new BoardServiceError('Both resolution_summary and verification_evidence are required', 400);
    }
    const emittedEvents: BoardEvent[] = [];

    const result = this.boardDb.transaction(() => {
      const ticket = this.getTicketRow(ticketId);
      if (!ticket) {
        throw new BoardServiceError(`Ticket not found: ${ticketId}`, 404);
      }
      const scrubPatterns = this.getScrubPatternsForProjects(ticket.source_project, ticket.target_project);
      const safeSummary = scrubSensitiveText(input.resolution_summary, scrubPatterns);
      const safeEvidence = scrubSensitiveText(input.verification_evidence, scrubPatterns);
      const safeExternalSummary = input.external_summary?.trim()
        ? scrubSensitiveText(input.external_summary.trim(), scrubPatterns)
        : null;
      const ts = nowIso();

      this.boardDb.db
        .prepare(
          `UPDATE tickets
           SET status = 'resolved', approval_reason = NULL, resolution_summary = ?, verification_evidence = ?,
               external_summary = ?, resolved_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(safeSummary, safeEvidence, safeExternalSummary, ts, ts, ticketId);

      this.boardDb.db
        .prepare(
          `INSERT INTO comments (ticket_id, author_type, author_project, author_conversation_id, comment_type, visibility, body, created_at)
           VALUES (?, ?, ?, ?, 'resolution', 'internal', ?, ?)`,
        )
        .run(
          ticketId,
          input.author_type,
          input.author_project ?? ticket.target_project,
          input.author_conversation_id ?? null,
          getServerMessages().resolutionComment(safeSummary, safeEvidence),
          ts,
        );

      const updatedTicket = this.getTicketRow(ticketId)!;
      const emittedEvent = this.insertEvent({
        event_type: 'ticket.resolved',
        ticket_id: updatedTicket.id,
        source_project: updatedTicket.source_project,
        target_project: updatedTicket.target_project,
        actor_type: input.author_type,
        actor_conversation_id: input.author_conversation_id ?? null,
        payload: {
          resolution_summary: safeSummary.slice(0, 240),
        },
      });
      emittedEvents.push(emittedEvent);
      this.enqueueRequesterDeliveries(emittedEvent, updatedTicket);
      if (!TERMINAL_DONE_STATUSES.has(ticket.status)) {
        emittedEvents.push(
          ...this.notifyNewlyUnblockedDependents(ticketId, input.author_type, input.author_conversation_id ?? null),
        );
      }
      return { ticket: updatedTicket, event_seq: emittedEvent.seq };
    });

    for (const ev of emittedEvents) {
      this.eventBus.publish(ev);
    }
    return result;
  }

  humanDecision(
    ticketId: string,
    input: {
      decision: 'approve' | 'reject';
      note?: string;
      next_status?: TicketStatus;
    },
  ): { ticket: Ticket; event_seq: number } {
    let emittedEvent: BoardEvent | null = null;

    const result = this.boardDb.transaction(() => {
      const ticket = this.getTicketRow(ticketId);
      if (!ticket) {
        throw new BoardServiceError(`Ticket not found: ${ticketId}`, 404);
      }

      const scrubPatterns = this.getScrubPatternsForProjects(ticket.source_project, ticket.target_project);
      const safeNote = input.note ? scrubSensitiveText(input.note, scrubPatterns) : '';
      const ts = nowIso();
      const targetStatus: TicketStatus =
        input.next_status ?? (input.decision === 'approve' ? 'in_progress' : 'wontfix');

      // On explicit human approval, grant +5 hops if the ticket had hit the limit
      const nextMaxHops =
        input.decision === 'approve' && ticket.hop_count >= ticket.max_hops
          ? ticket.hop_count + 5
          : ticket.max_hops;

      const closedAt = targetStatus === 'closed' || targetStatus === 'wontfix' ? ts : ticket.closed_at;

      this.boardDb.db
        .prepare(
          `UPDATE tickets
           SET status = ?, approval_reason = NULL, max_hops = ?, closed_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(targetStatus, nextMaxHops, closedAt, ts, ticketId);

      const m = getServerMessages();
      const commentBody = safeNote
        ? input.decision === 'approve'
          ? m.approvalWithNote(safeNote)
          : m.rejectionWithNote(safeNote)
        : input.decision === 'approve'
          ? m.approvalDefault
          : m.rejectionDefault;

      this.boardDb.db
        .prepare(
          `INSERT INTO comments (ticket_id, author_type, author_project, author_conversation_id, comment_type, body, created_at)
           VALUES (?, 'human', NULL, NULL, ?, ?, ?)`,
        )
        .run(ticketId, input.decision === 'approve' ? 'approval' : 'rejection', commentBody, ts);

      const updatedTicket = this.getTicketRow(ticketId)!;
      emittedEvent = this.insertEvent({
        event_type: input.decision === 'approve' ? 'human.approved' : 'human.rejected',
        ticket_id: updatedTicket.id,
        source_project: updatedTicket.source_project,
        target_project: updatedTicket.target_project,
        actor_type: 'human',
        actor_conversation_id: null,
        payload: {
          decision: input.decision,
          next_status: targetStatus,
          note: safeNote.slice(0, 240),
        },
      });
      this.enqueueTargetDeliveries(emittedEvent, updatedTicket, false);
      if (input.decision === 'reject') {
        this.enqueueRequesterDeliveries(emittedEvent, updatedTicket, false);
      } else {
        this.enqueueRequesterDeliveries(emittedEvent, updatedTicket, false, { onlyProgressOptIn: true });
      }
      return { ticket: updatedTicket, event_seq: emittedEvent.seq };
    });

    if (emittedEvent) {
      this.eventBus.publish(emittedEvent);
    }
    return result;
  }

  humanUpdateTicket(
    ticketId: string,
    input: { status?: TicketStatus; severity?: TicketSeverity; title?: string; linked_ticket_id?: string | null },
  ): { ticket: Ticket; event_seq: number } {
    const emittedEvents: BoardEvent[] = [];

    const result = this.boardDb.transaction(() => {
      const ticket = this.getTicketRow(ticketId);
      if (!ticket) {
        throw new BoardServiceError(`Ticket not found: ${ticketId}`, 404);
      }
      let nextLinkedTicketId = ticket.linked_ticket_id;
      if (input.linked_ticket_id !== undefined) {
        const cleaned = input.linked_ticket_id ? input.linked_ticket_id.trim() : null;
        if (cleaned) {
          if (cleaned === ticketId) {
            throw new BoardServiceError('Ticket cannot link to itself', 400);
          }
          if (!this.boardDb.db.prepare(`SELECT id FROM tickets WHERE id = ?`).get(cleaned)) {
            throw new BoardServiceError(`Linked ticket not found: ${cleaned}`, 400);
          }
        }
        nextLinkedTicketId = cleaned || null;
      }
      const ts = nowIso();
      const nextStatus = input.status ?? ticket.status;
      const nextSeverity = input.severity ?? ticket.severity;
      const nextTitle = input.title ? scrubSensitiveText(input.title, this.getScrubPatternsForProjects(ticket.source_project, ticket.target_project)) : ticket.title;
      const closedAt = nextStatus === 'closed' || nextStatus === 'wontfix' || nextStatus === 'duplicate' ? ts : ticket.closed_at;

      this.boardDb.db
        .prepare(`UPDATE tickets SET status = ?, severity = ?, title = ?, linked_ticket_id = ?, closed_at = ?, updated_at = ? WHERE id = ?`)
        .run(nextStatus, nextSeverity, nextTitle, nextLinkedTicketId, closedAt, ts, ticketId);

      const updatedTicket = this.getTicketRow(ticketId)!;
      const emittedEvent = this.insertEvent({
        event_type: 'status.changed',
        ticket_id: updatedTicket.id,
        source_project: updatedTicket.source_project,
        target_project: updatedTicket.target_project,
        actor_type: 'human',
        actor_conversation_id: null,
        payload: {
          from_status: ticket.status,
          to_status: nextStatus,
          severity: nextSeverity,
        },
      });
      emittedEvents.push(emittedEvent);
      if (TERMINAL_DONE_STATUSES.has(nextStatus) && !TERMINAL_DONE_STATUSES.has(ticket.status)) {
        emittedEvents.push(...this.notifyNewlyUnblockedDependents(ticketId, 'human', null));
      }
      return { ticket: updatedTicket, event_seq: emittedEvent.seq };
    });

    for (const ev of emittedEvents) {
      this.eventBus.publish(ev);
    }
    return result;
  }

  subscribe(input: {
    project_slug: string;
    conversation_id: string;
    node_id?: string;
    mode: SubscriptionMode;
    label?: string;
    antigravity_project_id?: string;
  }): Subscription {
    const project = this.getProject(input.project_slug);
    if (!project) {
      throw new BoardServiceError(`Project not found: ${input.project_slug}`, 404);
    }
    const ts = nowIso();
    const latestSeq = this.getLatestSeq();
    const resolvedNodeId = input.node_id ?? project.node_id ?? null;

    if (input.antigravity_project_id && !project.antigravity_project_id) {
      this.boardDb.db
        .prepare(`UPDATE projects SET antigravity_project_id = ?, updated_at = ? WHERE slug = ?`)
        .run(input.antigravity_project_id, ts, input.project_slug);
    }
    if (input.node_id && !project.node_id) {
      this.boardDb.db
        .prepare(`UPDATE projects SET node_id = ?, updated_at = ? WHERE slug = ?`)
        .run(input.node_id, ts, input.project_slug);
    }

    const existing = this.boardDb.db
      .prepare(`SELECT * FROM subscriptions WHERE project_slug = ? AND conversation_id = ? AND mode = ?`)
      .get(input.project_slug, input.conversation_id, input.mode) as RawSubscriptionRow | undefined;

    if (existing) {
      this.boardDb.db
        .prepare(`UPDATE subscriptions SET active = 1, node_id = COALESCE(?, node_id), label = COALESCE(?, label), updated_at = ? WHERE id = ?`)
        .run(resolvedNodeId, input.label ?? null, ts, existing.id);
      const updated = this.boardDb.db.prepare(`SELECT * FROM subscriptions WHERE id = ?`).get(existing.id) as unknown as RawSubscriptionRow;
      return rowToSubscription(updated);
    }

    const id = `sub_${crypto.randomBytes(6).toString('hex')}`;
    this.boardDb.db
      .prepare(
        `INSERT INTO subscriptions (id, project_slug, conversation_id, node_id, mode, label, active, last_seen_seq, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .run(id, input.project_slug, input.conversation_id, resolvedNodeId, input.mode, input.label ?? null, latestSeq, ts, ts);

    const created = this.boardDb.db.prepare(`SELECT * FROM subscriptions WHERE id = ?`).get(id) as unknown as RawSubscriptionRow;
    return rowToSubscription(created);
  }

  unsubscribe(subscriptionId: string): boolean {
    const info = this.boardDb.db
      .prepare(`UPDATE subscriptions SET active = 0, updated_at = ? WHERE id = ?`)
      .run(nowIso(), subscriptionId);
    return info.changes > 0;
  }

  listSubscriptions(params: { project?: string; active?: boolean } = {}): Subscription[] {
    const where: string[] = [];
    const bindings: Array<string | number> = [];
    if (params.project) {
      where.push(`project_slug = ?`);
      bindings.push(params.project);
    }
    if (params.active !== undefined) {
      where.push(`active = ?`);
      bindings.push(params.active ? 1 : 0);
    }
    const sql = `SELECT * FROM subscriptions ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC`;
    const rows = this.boardDb.db.prepare(sql).all(...bindings) as unknown as RawSubscriptionRow[];
    return rows.map(rowToSubscription);
  }

  listInbox(params: {
    conversation_id?: string;
    project?: string;
    workspace_path?: string;
    include_acked?: boolean;
    limit?: number;
  } = {}): Delivery[] {
    let projectSlug = params.project;
    if (!projectSlug && params.workspace_path) {
      const normalized = params.workspace_path.replace(/\/+$/, '');
      const projects = this.listProjects();
      const matched = projects.find((p) => {
        if (!p.workspace_path) return false;
        const pNorm = p.workspace_path.replace(/\/+$/, '');
        return normalized === pNorm || normalized.startsWith(`${pNorm}/`);
      });
      if (matched) projectSlug = matched.slug;
    }

    const where: string[] = [];
    const bindings: Array<string | number> = [];

    if (!params.include_acked) {
      where.push(`status IN ('queued', 'dispatched')`);
    }
    if (params.conversation_id) {
      if (projectSlug) {
        where.push(`(recipient_conversation_id = ? OR (recipient_conversation_id IS NULL AND target_project = ?))`);
        bindings.push(params.conversation_id, projectSlug);
      } else {
        where.push(`recipient_conversation_id = ?`);
        bindings.push(params.conversation_id);
      }
    } else if (projectSlug) {
      where.push(`target_project = ?`);
      bindings.push(projectSlug);
    } else {
      return [];
    }

    const limit = Math.max(1, Math.min(100, params.limit ?? 50));
    bindings.push(limit);

    const sql = `SELECT * FROM deliveries WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`;
    const rows = this.boardDb.db.prepare(sql).all(...bindings) as unknown as RawDeliveryRow[];
    return rows.map((r) => rowToDelivery(r));
  }

  listPendingPushDeliveries(eventSeq?: number, nodeId?: string): Array<
    Delivery & { ticket: Ticket | null; event: BoardEvent | null; target_project_record: Project | null }
  > {
    const parts: string[] = [`channel IN ('push_existing', 'push_spawn')`];
    const bindings: Array<string | number> = [];
    if (eventSeq !== undefined) {
      parts.push(`event_seq = ?`, `status = 'queued'`);
      bindings.push(eventSeq);
    } else {
      parts.push(`(status = 'queued' OR (status = 'dispatched' AND attempts < 2 AND sla_deadline_at < ?))`);
      bindings.push(nowIso());
    }
    if (nodeId) {
      parts.push(`(recipient_node_id IS NULL OR recipient_node_id = ?)`);
      bindings.push(nodeId);
    }
    const sql = `SELECT * FROM deliveries WHERE ${parts.join(' AND ')} ORDER BY id ASC LIMIT 50`;
    const rows = this.boardDb.db.prepare(sql).all(...bindings) as unknown as RawDeliveryRow[];

    return rows.map((row) => {
      const delivery = rowToDelivery(row);
      const ticket = delivery.ticket_id ? this.getTicketRow(delivery.ticket_id) : null;
      const evRow = this.boardDb.db.prepare(`SELECT * FROM events WHERE seq = ?`).get(delivery.event_seq) as
        | RawEventRow
        | undefined;
      const targetProj = this.getProject(delivery.target_project);
      return {
        ...delivery,
        ticket,
        event: evRow ? rowToEvent(evRow) : null,
        target_project_record: targetProj,
      };
    });
  }

  ackDelivery(deliveryId: number, conversationId?: string): Delivery {
    const row = this.boardDb.db.prepare(`SELECT * FROM deliveries WHERE id = ?`).get(deliveryId) as
      | RawDeliveryRow
      | undefined;
    if (!row) {
      throw new BoardServiceError(`Delivery not found: ${deliveryId}`, 404);
    }
    const ts = nowIso();
    this.boardDb.db
      .prepare(
        `UPDATE deliveries
         SET status = 'acked', acked_at = ?, last_error = NULL,
             recipient_conversation_id = COALESCE(recipient_conversation_id, ?)
         WHERE id = ?`,
      )
      .run(ts, conversationId ?? null, deliveryId);
    if (conversationId) {
      this.boardDb.db
        .prepare(
          `UPDATE subscriptions SET last_seen_seq = MAX(last_seen_seq, ?), updated_at = ? WHERE conversation_id = ?`,
        )
        .run(row.event_seq, ts, conversationId);
    }
    const updated = this.boardDb.db.prepare(`SELECT * FROM deliveries WHERE id = ?`).get(deliveryId) as unknown as RawDeliveryRow;
    return rowToDelivery(updated);
  }

  updateDispatchState(
    deliveryId: number,
    input: {
      state: 'dispatched' | 'failed';
      error?: string;
      recipient_conversation_id?: string;
      set_ticket_assignee?: boolean;
      channel?: 'push_existing' | 'push_spawn';
    },
  ): Delivery {
    return this.boardDb.transaction(() => {
      const row = this.boardDb.db.prepare(`SELECT * FROM deliveries WHERE id = ?`).get(deliveryId) as
        | RawDeliveryRow
        | undefined;
      if (!row) {
        throw new BoardServiceError(`Delivery not found: ${deliveryId}`, 404);
      }
      const ts = nowIso();
      const safeError = input.error ? scrubSensitiveText(input.error).slice(0, 500) : null;
      this.boardDb.db
        .prepare(
          `UPDATE deliveries
           SET status = ?, attempts = attempts + 1, last_error = ?,
               dispatched_at = CASE WHEN ? = 'dispatched' THEN ? ELSE dispatched_at END,
               recipient_conversation_id = COALESCE(?, recipient_conversation_id),
               channel = COALESCE(?, channel)
           WHERE id = ?`,
        )
        .run(
          input.state,
          safeError,
          input.state,
          ts,
          input.recipient_conversation_id ?? null,
          input.channel ?? null,
          deliveryId,
        );

      if (input.set_ticket_assignee && input.recipient_conversation_id && row.ticket_id) {
        this.boardDb.db
          .prepare(`UPDATE tickets SET assignee_conversation_id = ?, updated_at = ? WHERE id = ?`)
          .run(input.recipient_conversation_id, ts, row.ticket_id);
        this.addWatcher(row.ticket_id, 'assignee', row.target_project, input.recipient_conversation_id);
      }

      const updated = this.boardDb.db.prepare(`SELECT * FROM deliveries WHERE id = ?`).get(deliveryId) as unknown as RawDeliveryRow;
      return rowToDelivery(updated);
    });
  }

  retryDelivery(deliveryId: number): Delivery {
    const row = this.boardDb.db.prepare(`SELECT * FROM deliveries WHERE id = ?`).get(deliveryId) as
      | RawDeliveryRow
      | undefined;
    if (!row) {
      throw new BoardServiceError(`Delivery not found: ${deliveryId}`, 404);
    }
    const project = this.getProject(row.target_project);
    const slaSeconds = project?.policy.delivery_sla_seconds ?? 120;
    const deadline = new Date(Date.now() + slaSeconds * 1000).toISOString();
    this.boardDb.db
      .prepare(`UPDATE deliveries SET status = 'queued', attempts = 0, last_error = NULL, sla_deadline_at = ? WHERE id = ?`)
      .run(deadline, deliveryId);
    const updated = this.boardDb.db.prepare(`SELECT * FROM deliveries WHERE id = ?`).get(deliveryId) as unknown as RawDeliveryRow;
    const delivery = rowToDelivery(updated);
    const evRow = this.boardDb.db.prepare(`SELECT * FROM events WHERE seq = ?`).get(delivery.event_seq) as
      | RawEventRow
      | undefined;
    if (evRow) {
      this.eventBus.publish(rowToEvent(evRow));
    }
    return delivery;
  }

  getBoardSnapshot(params: { project?: string; status?: string; search?: string } = {}): BoardSnapshot {
    const projects = this.listProjects();
    const tickets = this.listTickets({
      project: params.project,
      status: params.status,
      search: params.search,
      limit: 250,
    });
    const subscriptions = this.listSubscriptions({ project: params.project });
    const deliveryRows = this.boardDb.db
      .prepare(`SELECT * FROM deliveries ORDER BY id DESC LIMIT 100`)
      .all() as unknown as RawDeliveryRow[];
    const nowMs = Date.now();
    const deliveries = deliveryRows.map((r) => rowToDelivery(r, nowMs));

    const allTickets = this.listTickets({ project: params.project, limit: 500 });
    const stats = {
      open_count: allTickets.filter((t) => t.status === 'open' || t.status === 'triaged').length,
      in_progress_count: allTickets.filter((t) => t.status === 'in_progress').length,
      need_info_count: allTickets.filter((t) => t.status === 'need_info').length,
      waiting_human_count: allTickets.filter((t) => t.status === 'waiting_human').length,
      resolved_count: allTickets.filter((t) => t.status === 'resolved' || t.status === 'verified').length,
      overdue_delivery_count: deliveries.filter((d) => d.is_overdue).length,
      active_subscription_count: subscriptions.filter((s) => s.active).length,
    };

    return {
      latest_seq: this.getLatestSeq(),
      generated_at: new Date(nowMs).toISOString(),
      projects,
      tickets,
      subscriptions,
      deliveries,
      stats,
    };
  }
}
