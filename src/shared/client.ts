import { loadOrCreateToken, resolveBoardUrl, resolveDataDir } from './auth.js';
import type {
  BoardEvent,
  BoardSnapshot,
  CommentVisibility,
  DedupIsolation,
  Delivery,
  ExternalTicketView,
  Project,
  ProjectPolicy,
  ScopedTokenInfo,
  Subscription,
  Ticket,
  TicketDetail,
  TicketKind,
  TicketSeverity,
  TicketStatus,
  TicketWatcher,
} from './types.js';

export class BoardApiError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
  ) {
    super(message);
    this.name = 'BoardApiError';
  }
}

export interface BoardClientOptions {
  baseUrl?: string;
  token?: string;
  dataDir?: string;
  timeoutMs?: number;
}

export class BoardClient {
  private readonly baseUrl: string;
  private readonly tokenOverride?: string;
  private readonly dataDir: string;
  private readonly timeoutMs: number;

  constructor(options: BoardClientOptions = {}) {
    this.baseUrl = options.baseUrl ? options.baseUrl.replace(/\/$/, '') : resolveBoardUrl();
    const parsed = new URL(this.baseUrl);
    if (parsed.protocol !== 'http:' || (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost')) {
      throw new Error('BoardClient only connects to loopback http://127.0.0.1 or http://localhost');
    }
    this.tokenOverride = options.token;
    this.dataDir = options.dataDir ?? resolveDataDir();
    this.timeoutMs = options.timeoutMs ?? 15000;
  }

  getUrl(): string {
    return this.baseUrl;
  }

  getToken(): string {
    return this.tokenOverride ?? loadOrCreateToken({ dataDir: this.dataDir, createIfMissing: false });
  }

  private async request<T>(
    method: string,
    pathname: string,
    options: {
      body?: unknown;
      query?: Record<string, string | number | boolean | undefined>;
      timeoutMs?: number;
      signal?: AbortSignal;
      auth?: boolean;
    } = {},
  ): Promise<T> {
    const url = new URL(pathname, this.baseUrl);
    if (options.query) {
      for (const [k, v] of Object.entries(options.query)) {
        if (v !== undefined && v !== '') {
          url.searchParams.set(k, String(v));
        }
      }
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (options.auth !== false) {
      headers.Authorization = `Bearer ${this.getToken()}`;
    }
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;

    const res = await fetch(url, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal,
    });

    const text = await res.text();
    let parsed: unknown = null;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }

    if (!res.ok) {
      const errMsg =
        parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
          ? (parsed as { error: string }).error
          : `HTTP ${res.status}`;
      throw new BoardApiError(errMsg, res.status);
    }

    return parsed as T;
  }

  health(): Promise<{ ok: boolean; version: string; latest_seq?: number }> {
    return this.request('GET', '/api/health', { auth: false, timeoutMs: 2500 });
  }

  getSnapshot(params?: { project?: string; status?: string; search?: string }): Promise<BoardSnapshot> {
    return this.request('GET', '/api/snapshot', { query: params });
  }

  listProjects(): Promise<{ projects: Project[] }> {
    return this.request('GET', '/api/projects');
  }

  upsertProject(input: {
    slug: string;
    display_name: string;
    workspace_path?: string | null;
    antigravity_project_id?: string | null;
    node_id?: string | null;
    dispatch_mode?: string;
    auto_spawn_on_missing?: boolean;
    capabilities?: string[];
    policy?: Partial<ProjectPolicy>;
  }): Promise<{ project: Project }> {
    return this.request('POST', '/api/projects', { body: input });
  }

  updateProjectPolicy(slug: string, input: {
    dispatch_mode?: string;
    auto_spawn_on_missing?: boolean;
    antigravity_project_id?: string | null;
    policy?: Partial<ProjectPolicy>;
  }): Promise<{ project: Project }> {
    return this.request('PATCH', `/api/projects/${encodeURIComponent(slug)}/policy`, { body: input });
  }

  seedProjects(): Promise<{ projects: Project[] }> {
    return this.request('POST', '/api/projects/seed', { body: {} });
  }

  listTickets(params?: {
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
  }): Promise<{ tickets: Ticket[] }> {
    return this.request('GET', '/api/tickets', { query: params });
  }

  createTicket(input: {
    source_project: string;
    target_project: string;
    kind?: TicketKind;
    severity?: TicketSeverity;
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
  }): Promise<{ ticket: Ticket; deduplicated: boolean; event_seq: number }> {
    return this.request('POST', '/api/tickets', { body: input });
  }

  humanCreateTicket(input: {
    source_project: string;
    target_project: string;
    kind?: TicketKind;
    severity?: TicketSeverity;
    title: string;
    description: string;
    context?: Record<string, unknown>;
    dedup_key?: string;
    priority_rank?: number;
    parent_id?: string;
    labels?: string[];
    milestone?: string;
    depends_on?: string[];
    requester_scope?: string;
    dedup_isolation?: DedupIsolation;
    linked_ticket_id?: string;
  }): Promise<{ ticket: Ticket; deduplicated: boolean; event_seq: number }> {
    return this.request('POST', '/api/human/tickets', { body: input });
  }

  claimNext(input: {
    project_slug: string;
    conversation_id: string;
    kind?: TicketKind;
    label?: string;
    milestone?: string;
  }): Promise<{ claimed: boolean; ticket: Ticket | null; event_seq: number | null }> {
    return this.request('POST', '/api/tickets/claim-next', { body: input });
  }

  claimTicket(ticketId: string, input: {
    conversation_id: string;
    project_slug?: string;
  }): Promise<{ ticket: Ticket; event_seq: number }> {
    return this.request('POST', `/api/tickets/${encodeURIComponent(ticketId)}/claim`, { body: input });
  }

  releaseTicket(ticketId: string, input: {
    conversation_id: string;
    reason?: string;
  }): Promise<{ ticket: Ticket; event_seq: number }> {
    return this.request('POST', `/api/tickets/${encodeURIComponent(ticketId)}/release`, { body: input });
  }

  manageDependencies(ticketId: string, input: {
    add?: string[];
    remove?: string[];
  }): Promise<{ ticket: Ticket }> {
    return this.request('POST', `/api/tickets/${encodeURIComponent(ticketId)}/dependencies`, { body: input });
  }

  getTicket(ticketId: string, view?: 'internal' | 'external'): Promise<TicketDetail | ExternalTicketView> {
    return this.request('GET', `/api/tickets/${encodeURIComponent(ticketId)}`, {
      query: view === 'external' ? { view: 'external' } : undefined,
    });
  }

  getExternalTicket(ticketId: string): Promise<ExternalTicketView> {
    return this.request('GET', `/api/tickets/${encodeURIComponent(ticketId)}`, {
      query: { view: 'external' },
    });
  }

  postComment(ticketId: string, input: {
    comment_type: 'comment' | 'question' | 'answer' | 'progress' | 'me_too';
    body: string;
    author_project?: string;
    author_conversation_id?: string;
    author_node_id?: string;
    watch?: boolean;
    notify_on_progress?: boolean;
    visibility?: CommentVisibility;
  }): Promise<{ ticket: Ticket; comment_id: number; hop_limit_reached: boolean; event_seq: number }> {
    return this.request('POST', `/api/tickets/${encodeURIComponent(ticketId)}/comments`, { body: input });
  }

  listTicketWatchers(ticketId: string): Promise<{ watchers: TicketWatcher[] }> {
    return this.request('GET', `/api/tickets/${encodeURIComponent(ticketId)}/watchers`);
  }

  watchTicket(ticketId: string, input: {
    conversation_id: string;
    project_slug: string;
    node_id?: string;
    role?: 'requester' | 'observer';
    mode?: 'push' | 'pull';
    notify_on_progress?: boolean;
  }): Promise<{ watcher: TicketWatcher; latest_seq: number }> {
    return this.request('POST', `/api/tickets/${encodeURIComponent(ticketId)}/watchers`, { body: input });
  }

  unwatchTicket(ticketId: string, conversationId: string): Promise<{ ok: boolean; removed: number }> {
    return this.request(
      'DELETE',
      `/api/tickets/${encodeURIComponent(ticketId)}/watchers/${encodeURIComponent(conversationId)}`,
    );
  }

  humanComment(ticketId: string, input: {
    comment_type?: 'human_directive' | 'comment';
    body: string;
    notify_requester?: boolean;
    visibility?: CommentVisibility;
  }): Promise<{ ticket: Ticket; comment_id: number; event_seq: number }> {
    return this.request('POST', `/api/human/tickets/${encodeURIComponent(ticketId)}/comments`, { body: input });
  }

  humanDecision(ticketId: string, input: {
    decision: 'approve' | 'reject';
    note?: string;
    next_status?: TicketStatus;
  }): Promise<{ ticket: Ticket; event_seq: number }> {
    return this.request('POST', `/api/human/tickets/${encodeURIComponent(ticketId)}/decision`, { body: input });
  }

  humanUpdateTicket(ticketId: string, input: {
    status?: TicketStatus;
    severity?: TicketSeverity;
    title?: string;
    linked_ticket_id?: string | null;
  }): Promise<{ ticket: Ticket; event_seq: number }> {
    return this.request('PATCH', `/api/human/tickets/${encodeURIComponent(ticketId)}`, { body: input });
  }

  retryDelivery(deliveryId: number): Promise<{ delivery: Delivery }> {
    return this.request('POST', `/api/human/deliveries/${encodeURIComponent(String(deliveryId))}/retry`, { body: {} });
  }

  updateStatus(ticketId: string, input: {
    status: TicketStatus;
    reason?: string;
    author_project?: string;
    author_conversation_id?: string;
    assignee_conversation_id?: string;
    linked_ticket_id?: string | null;
  }): Promise<{ ticket: Ticket; event_seq: number }> {
    return this.request('POST', `/api/tickets/${encodeURIComponent(ticketId)}/status`, { body: input });
  }

  resolveTicket(ticketId: string, input: {
    resolution_summary: string;
    verification_evidence: string;
    external_summary?: string;
    author_project?: string;
    author_conversation_id?: string;
  }): Promise<{ ticket: Ticket; event_seq: number }> {
    return this.request('POST', `/api/tickets/${encodeURIComponent(ticketId)}/resolve`, { body: input });
  }

  createScopedToken(input: {
    label: string;
    requester_scope: string;
    source_project: string;
    allowed_target_projects?: string[];
    dedup_isolation?: 'requester_scope' | 'none';
    ttl_seconds?: number;
  }): Promise<{ token: string; record: ScopedTokenInfo }> {
    return this.request('POST', '/api/tokens', { body: input });
  }

  listScopedTokens(params?: { requester_scope?: string; include_revoked?: boolean }): Promise<{ tokens: ScopedTokenInfo[] }> {
    return this.request('GET', '/api/tokens', { query: params });
  }

  revokeScopedToken(tokenId: string): Promise<{ ok: boolean }> {
    return this.request('DELETE', `/api/tokens/${encodeURIComponent(tokenId)}`);
  }

  listSubscriptions(params?: { project?: string; active?: boolean }): Promise<{ subscriptions: Subscription[] }> {
    return this.request('GET', '/api/subscriptions', { query: params });
  }

  subscribe(input: {
    project_slug: string;
    conversation_id: string;
    node_id?: string;
    mode?: 'push' | 'pull';
    label?: string;
    antigravity_project_id?: string;
  }): Promise<{ subscription: Subscription }> {
    return this.request('POST', '/api/subscriptions', { body: input });
  }

  unsubscribe(subscriptionId: string): Promise<{ ok: boolean }> {
    return this.request('DELETE', `/api/subscriptions/${encodeURIComponent(subscriptionId)}`);
  }

  listInbox(params?: {
    conversation_id?: string;
    project?: string;
    workspace_path?: string;
    include_acked?: boolean;
    limit?: number;
  }): Promise<{ deliveries: Delivery[]; latest_seq: number }> {
    return this.request('GET', '/api/inbox', { query: params, timeoutMs: 2500 });
  }

  listPendingPushDeliveries(eventSeq?: number, nodeId?: string): Promise<{
    deliveries: Array<Delivery & { ticket: Ticket | null; event: BoardEvent | null; target_project_record: Project | null }>;
  }> {
    return this.request('GET', '/api/dispatch/pending', {
      query: {
        ...(eventSeq !== undefined ? { event_seq: eventSeq } : {}),
        ...(nodeId ? { node_id: nodeId } : {}),
      },
    });
  }

  ackDelivery(deliveryId: number, conversationId?: string): Promise<{ delivery: Delivery }> {
    return this.request('POST', `/api/deliveries/${encodeURIComponent(String(deliveryId))}/ack`, {
      body: conversationId ? { conversation_id: conversationId } : {},
    });
  }

  updateDispatchState(deliveryId: number, input: {
    state: 'dispatched' | 'failed';
    error?: string;
    recipient_conversation_id?: string;
    set_ticket_assignee?: boolean;
    channel?: 'push_existing' | 'push_spawn';
  }): Promise<{ delivery: Delivery }> {
    return this.request('POST', `/api/deliveries/${encodeURIComponent(String(deliveryId))}/dispatch-state`, {
      body: input,
    });
  }

  waitForEvents(params: {
    project?: string;
    conversation_id?: string;
    ticket_id?: string;
    since_seq?: number;
    timeout_sec?: number;
    debounce_ms?: number;
    signal?: AbortSignal;
  }): Promise<{ events: BoardEvent[]; latest_seq: number; timed_out: boolean }> {
    const timeoutSec = Math.max(1, Math.min(300, params.timeout_sec ?? 60));
    return this.request('GET', '/events/wait', {
      query: {
        project: params.project,
        conversation_id: params.conversation_id,
        ticket_id: params.ticket_id,
        since_seq: params.since_seq ?? 0,
        timeout: timeoutSec,
        debounce_ms: params.debounce_ms ?? 500,
      },
      timeoutMs: (timeoutSec + 10) * 1000,
      signal: params.signal,
    });
  }
}
