import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  extractBearerToken,
  loadOrCreateToken,
  resolveDataDir,
  verifyBearerHeader,
} from '../shared/auth.js';
import {
  ClaimNextInputSchema,
  ClaimTicketInputSchema,
  CreateScopedTokenInputSchema,
  CreateTicketInputSchema,
  DispatchModeSchema,
  HumanCommentInputSchema,
  HumanDecisionInputSchema,
  ManageDependenciesInputSchema,
  PostCommentInputSchema,
  ProjectPolicySchema,
  ReleaseTicketInputSchema,
  ResolveTicketInputSchema,
  SubscribeInputSchema,
  TicketSeveritySchema,
  TicketStatusSchema,
  UpdateStatusInputSchema,
  UpsertProjectInputSchema,
  WatchTicketInputSchema,
  type ScopedTokenInfo,
} from '../shared/types.js';
import { openBoardDb, type BoardDb } from './db.js';
import { SlidingWindowRateLimiter } from './rate-limit.js';
import { BoardService, BoardServiceError } from './service.js';

const MAX_BODY_BYTES = 1024 * 1024; // 1 MiB
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PATCH', 'DELETE']);
const VERSION = '0.2.1';

type AuthContext =
  | { role: 'admin' }
  | { role: 'scoped_gateway'; token: ScopedTokenInfo };

const FORBIDDEN_SCOPED_CREATE_FIELDS = [
  'linked_ticket_id',
  'parent_id',
  'depends_on',
  'source_conversation_id',
  'source_node_id',
  'source_antigravity_project_id',
  'notify_on_progress',
  'priority_rank',
  'milestone',
] as const;

function setSecurityHeaders(res: http.ServerResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown, extraHeaders?: Record<string, string>): void {
  setSecurityHeaders(res);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      res.setHeader(k, v);
    }
  }
  res.statusCode = status;
  res.end(JSON.stringify(payload));
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        req.destroy();
        reject(new BoardServiceError('Request body too large', 413));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new BoardServiceError('Invalid JSON payload', 400));
      }
    });
    req.on('error', () => {
      reject(new BoardServiceError('Failed to read request body', 400));
    });
  });
}

function parsePositiveInt(raw: string | null, fallback: number, min: number, max: number): number {
  if (raw === null || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

export interface DaemonHandle {
  server: http.Server;
  db: BoardDb;
  service: BoardService;
  host: string;
  port: number;
  url: string;
  token: string;
  close(): Promise<void>;
}

export interface StartDaemonOptions {
  host?: string;
  port?: number;
  dataDir?: string;
  token?: string;
  seedDefaults?: boolean;
  rateLimitPerMin?: number;
  createLimitPerMin?: number;
}

const PolicyPatchSchema = z.object({
  dispatch_mode: DispatchModeSchema.optional(),
  auto_spawn_on_missing: z.boolean().optional(),
  antigravity_project_id: z.string().trim().min(1).max(160).nullable().optional(),
  policy: ProjectPolicySchema.partial().optional(),
});

const HumanTicketPatchSchema = z.object({
  status: TicketStatusSchema.optional(),
  severity: TicketSeveritySchema.optional(),
  title: z.string().trim().min(1).max(200).optional(),
  linked_ticket_id: z.string().trim().min(1).max(64).nullable().optional(),
});

const DispatchStateSchema = z.object({
  state: z.enum(['dispatched', 'failed']),
  error: z.string().max(1000).optional(),
  recipient_conversation_id: z.string().trim().min(1).max(160).optional(),
  set_ticket_assignee: z.boolean().optional(),
  channel: z.enum(['push_existing', 'push_spawn']).optional(),
});

const AckSchema = z.object({
  conversation_id: z.string().trim().min(1).max(160).optional(),
});

export async function startBoardDaemon(options: StartDaemonOptions = {}): Promise<DaemonHandle> {
  const host = (options.host ?? process.env.AGENT_BOARD_HOST ?? DEFAULT_HOST).trim();
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error(`Refusing to bind non-loopback host: ${host}. Only 127.0.0.1 or localhost is allowed.`);
  }
  const port = options.port ?? parsePositiveInt(process.env.AGENT_BOARD_PORT ?? null, DEFAULT_PORT, 0, 65535);
  const dataDir = options.dataDir ?? resolveDataDir();
  const token = options.token ?? loadOrCreateToken({ dataDir, createIfMissing: true });

  const db = openBoardDb(dataDir);
  const service = new BoardService(db);
  if (options.seedDefaults !== false) {
    service.seedDefaultProjects();
  }

  const generalLimiter = new SlidingWindowRateLimiter(options.rateLimitPerMin ?? 300, 60_000);
  const createLimiter = new SlidingWindowRateLimiter(options.createLimitPerMin ?? 30, 60_000);

  const server = http.createServer(async (req, res) => {
    try {
      setSecurityHeaders(res);

      // Strict CORS policy: reject browser cross-origin requests (never emit '*')
      if (req.headers.origin) {
        sendJson(res, 403, { error: 'Cross-origin requests are not allowed' });
        return;
      }

      const method = req.method ?? 'GET';
      if (!ALLOWED_METHODS.has(method)) {
        sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'GET, POST, PATCH, DELETE' });
        return;
      }

      const parsedUrl = new URL(req.url ?? '/', `http://${host}:${port}`);
      const pathname = parsedUrl.pathname;

      // Reject tokens passed via query string
      if (parsedUrl.searchParams.has('token') || parsedUrl.searchParams.has('access_token')) {
        sendJson(res, 400, { error: 'Tokens must be sent in the Authorization Bearer header, not URL query parameters' });
        return;
      }

      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, { ok: true, version: VERSION, latest_seq: service.getLatestSeq() });
        return;
      }

      // TODO(security): Loopback daemon supports two Bearer tiers:
      // 1. Single-user admin token file (0600) for internal agents/GUI/CLI;
      // 2. Least-privilege SHA-256 hashed scoped gateway tokens with mandatory
      //    expiration/revocation and a fail-closed 3-endpoint allow-list.
      // OAuth/MFA/mTLS are omitted while strictly bound to 127.0.0.1.
      let auth: AuthContext | null = null;
      if (verifyBearerHeader(req.headers.authorization, token)) {
        auth = { role: 'admin' };
      } else {
        const rawBearer = extractBearerToken(req.headers.authorization);
        if (rawBearer) {
          const scoped = service.authenticateScopedToken(rawBearer);
          if (scoped) {
            auth = { role: 'scoped_gateway', token: scoped };
          }
        }
      }
      if (!auth) {
        sendJson(res, 401, { error: 'Unauthorized' });
        return;
      }

      const remoteAddr = req.socket.remoteAddress ?? 'loopback';
      const rateKey = auth.role === 'scoped_gateway' ? `scoped:${auth.token.id}:general` : `${remoteAddr}:general`;
      const generalRate = generalLimiter.allow(rateKey);
      if (!generalRate.allowed) {
        sendJson(res, 429, { error: 'Too many requests' }, { 'Retry-After': String(generalRate.retryAfterSec) });
        return;
      }

      // Fail-closed allow-list for scoped gateway tokens: permit ONLY 3 endpoints
      if (auth.role === 'scoped_gateway') {
        const scopedToken = auth.token;
        if (method === 'POST' && pathname === '/api/tickets') {
          const createRate = createLimiter.allow(`scoped:${scopedToken.id}:create`);
          if (!createRate.allowed) {
            sendJson(res, 429, { error: 'Ticket creation rate limit exceeded' }, { 'Retry-After': String(createRate.retryAfterSec) });
            return;
          }
          const rawBody = await readJsonBody(req);
          if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
            sendJson(res, 400, { error: 'Invalid JSON payload' });
            return;
          }
          const bodyObj = rawBody as Record<string, unknown>;
          for (const field of FORBIDDEN_SCOPED_CREATE_FIELDS) {
            if (bodyObj[field] !== undefined) {
              sendJson(res, 403, { error: 'Forbidden' });
              return;
            }
          }
          if (bodyObj.dedup_isolation === 'global') {
            sendJson(res, 403, { error: 'Forbidden' });
            return;
          }
          if (bodyObj.source_project !== undefined && bodyObj.source_project !== scopedToken.source_project) {
            sendJson(res, 403, { error: 'Forbidden' });
            return;
          }
          if (bodyObj.requester_scope !== undefined && bodyObj.requester_scope !== scopedToken.requester_scope) {
            sendJson(res, 403, { error: 'Forbidden' });
            return;
          }
          const parsed = CreateTicketInputSchema.parse({
            ...bodyObj,
            source_project: scopedToken.source_project,
            requester_scope: scopedToken.requester_scope,
            dedup_isolation: bodyObj.dedup_isolation ?? scopedToken.dedup_isolation,
          });
          if (
            scopedToken.allowed_target_projects.length > 0 &&
            !scopedToken.allowed_target_projects.includes(parsed.target_project)
          ) {
            sendJson(res, 403, { error: 'Forbidden' });
            return;
          }
          const created = service.createTicket(parsed, 'agent');
          sendJson(res, created.deduplicated ? 200 : 201, {
            ticket: service.getExternalTicketView(created.ticket.id, scopedToken.requester_scope),
            deduplicated: created.deduplicated,
            event_seq: created.event_seq,
          });
          return;
        }

        const scopedTicketMatch = /^\/api\/tickets\/([^/]+)$/.exec(pathname);
        if (method === 'GET' && scopedTicketMatch) {
          const viewParam = parsedUrl.searchParams.get('view');
          if (viewParam !== null && viewParam !== 'external') {
            sendJson(res, 403, { error: 'Forbidden' });
            return;
          }
          const ticketId = decodeURIComponent(scopedTicketMatch[1]);
          sendJson(res, 200, service.getExternalTicketView(ticketId, scopedToken.requester_scope));
          return;
        }

        const scopedCommentMatch = /^\/api\/tickets\/([^/]+)\/comments$/.exec(pathname);
        if (method === 'POST' && scopedCommentMatch) {
          const ticketId = decodeURIComponent(scopedCommentMatch[1]);
          // Uniform 404 before body inspection prevents ticket-ID enumeration
          service.assertTicketOwnedByScope(ticketId, scopedToken.requester_scope);
          const rawBody = await readJsonBody(req);
          if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
            sendJson(res, 400, { error: 'Invalid JSON payload' });
            return;
          }
          const bodyObj = rawBody as Record<string, unknown>;
          if (bodyObj.comment_type !== 'answer' && bodyObj.comment_type !== 'comment') {
            sendJson(res, 403, { error: 'Forbidden' });
            return;
          }
          if (
            bodyObj.visibility === 'internal' ||
            bodyObj.watch !== undefined ||
            bodyObj.notify_on_progress !== undefined ||
            bodyObj.author_conversation_id !== undefined ||
            bodyObj.author_node_id !== undefined ||
            (bodyObj.author_project !== undefined && bodyObj.author_project !== scopedToken.source_project)
          ) {
            sendJson(res, 403, { error: 'Forbidden' });
            return;
          }
          const parsed = PostCommentInputSchema.parse({
            ...bodyObj,
            author_project: scopedToken.source_project,
            visibility: 'external',
            watch: false,
          });
          const result = service.postComment(ticketId, {
            ...parsed,
            author_type: 'agent',
            author_project: scopedToken.source_project,
            visibility: 'external',
            watch: false,
          });
          sendJson(res, 200, {
            ticket: service.getExternalTicketView(ticketId, scopedToken.requester_scope),
            comment_id: result.comment_id,
            event_seq: result.event_seq,
          });
          return;
        }

        sendJson(res, 403, { error: 'Forbidden' });
        return;
      }

      // Snapshot & Projects
      if (method === 'GET' && pathname === '/api/snapshot') {
        const snapshot = service.getBoardSnapshot({
          project: parsedUrl.searchParams.get('project') || undefined,
          status: parsedUrl.searchParams.get('status') || undefined,
          search: parsedUrl.searchParams.get('search') || undefined,
        });
        sendJson(res, 200, snapshot);
        return;
      }

      if (method === 'GET' && pathname === '/api/projects') {
        sendJson(res, 200, { projects: service.listProjects() });
        return;
      }

      if (method === 'POST' && pathname === '/api/projects/seed') {
        sendJson(res, 200, { projects: service.seedDefaultProjects() });
        return;
      }

      if (method === 'POST' && pathname === '/api/projects') {
        const body = UpsertProjectInputSchema.parse(await readJsonBody(req));
        const project = service.upsertProject(body);
        sendJson(res, 200, { project });
        return;
      }

      const projectPolicyMatch = /^\/api\/projects\/([^/]+)\/policy$/.exec(pathname);
      if (method === 'PATCH' && projectPolicyMatch) {
        const slug = decodeURIComponent(projectPolicyMatch[1]);
        const body = PolicyPatchSchema.parse(await readJsonBody(req));
        const project = service.updateProjectPolicy(slug, body);
        sendJson(res, 200, { project });
        return;
      }

      // Tickets (Agent lane)
      if (method === 'GET' && pathname === '/api/tickets') {
        const sortParam = parsedUrl.searchParams.get('sort');
        const tickets = service.listTickets({
          project: parsedUrl.searchParams.get('project') || undefined,
          source_project: parsedUrl.searchParams.get('source_project') || undefined,
          target_project: parsedUrl.searchParams.get('target_project') || undefined,
          status: parsedUrl.searchParams.get('status') || undefined,
          search: parsedUrl.searchParams.get('search') || undefined,
          label: parsedUrl.searchParams.get('label') || undefined,
          milestone: parsedUrl.searchParams.get('milestone') || undefined,
          parent_id: parsedUrl.searchParams.get('parent_id') || undefined,
          requester_scope: parsedUrl.searchParams.get('requester_scope') || undefined,
          ready_only: parsedUrl.searchParams.get('ready_only') === 'true',
          sort: sortParam === 'updated' ? 'updated' : 'priority',
          limit: parsePositiveInt(parsedUrl.searchParams.get('limit'), 200, 1, 500),
        });
        sendJson(res, 200, { tickets });
        return;
      }

      if (method === 'POST' && pathname === '/api/tickets/claim-next') {
        const body = ClaimNextInputSchema.parse(await readJsonBody(req));
        sendJson(res, 200, service.claimNextTicket(body));
        return;
      }

      if (method === 'POST' && pathname === '/api/tickets') {
        const createRate = createLimiter.allow(`${req.socket.remoteAddress ?? 'loopback'}:create`);
        if (!createRate.allowed) {
          sendJson(res, 429, { error: 'Ticket creation rate limit exceeded' }, { 'Retry-After': String(createRate.retryAfterSec) });
          return;
        }
        const body = CreateTicketInputSchema.parse(await readJsonBody(req));
        const created = service.createTicket(body, 'agent');
        sendJson(res, created.deduplicated ? 200 : 201, created);
        return;
      }

      const ticketMatch = /^\/api\/tickets\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && ticketMatch) {
        const ticketId = decodeURIComponent(ticketMatch[1]);
        if (parsedUrl.searchParams.get('view') === 'external') {
          sendJson(res, 200, service.getExternalTicketView(ticketId));
          return;
        }
        sendJson(res, 200, service.getTicketDetail(ticketId));
        return;
      }

      const ticketCommentMatch = /^\/api\/tickets\/([^/]+)\/comments$/.exec(pathname);
      if (method === 'POST' && ticketCommentMatch) {
        const ticketId = decodeURIComponent(ticketCommentMatch[1]);
        const body = PostCommentInputSchema.parse(await readJsonBody(req));
        const result = service.postComment(ticketId, { ...body, author_type: 'agent' });
        sendJson(res, 200, result);
        return;
      }

      const ticketStatusMatch = /^\/api\/tickets\/([^/]+)\/status$/.exec(pathname);
      if (method === 'POST' && ticketStatusMatch) {
        const ticketId = decodeURIComponent(ticketStatusMatch[1]);
        const body = UpdateStatusInputSchema.parse(await readJsonBody(req));
        const result = service.updateStatus(ticketId, { ...body, author_type: 'agent' });
        sendJson(res, 200, result);
        return;
      }

      const ticketResolveMatch = /^\/api\/tickets\/([^/]+)\/resolve$/.exec(pathname);
      if (method === 'POST' && ticketResolveMatch) {
        const ticketId = decodeURIComponent(ticketResolveMatch[1]);
        const body = ResolveTicketInputSchema.parse(await readJsonBody(req));
        const result = service.resolveTicket(ticketId, { ...body, author_type: 'agent' });
        sendJson(res, 200, result);
        return;
      }

      const ticketWatchersMatch = /^\/api\/tickets\/([^/]+)\/watchers$/.exec(pathname);
      if (ticketWatchersMatch) {
        const ticketId = decodeURIComponent(ticketWatchersMatch[1]);
        if (method === 'GET') {
          sendJson(res, 200, { watchers: service.getTicketDetail(ticketId).watchers });
          return;
        }
        if (method === 'POST') {
          const body = WatchTicketInputSchema.parse(await readJsonBody(req));
          sendJson(res, 200, service.watchTicket(ticketId, body));
          return;
        }
      }

      const ticketUnwatchMatch = /^\/api\/tickets\/([^/]+)\/watchers\/([^/]+)$/.exec(pathname);
      if (method === 'DELETE' && ticketUnwatchMatch) {
        const ticketId = decodeURIComponent(ticketUnwatchMatch[1]);
        const convId = decodeURIComponent(ticketUnwatchMatch[2]);
        sendJson(res, 200, service.unwatchTicket(ticketId, convId));
        return;
      }

      const ticketClaimMatch = /^\/api\/tickets\/([^/]+)\/claim$/.exec(pathname);
      if (method === 'POST' && ticketClaimMatch) {
        const ticketId = decodeURIComponent(ticketClaimMatch[1]);
        const body = ClaimTicketInputSchema.parse(await readJsonBody(req));
        sendJson(res, 200, service.claimTicket(ticketId, body));
        return;
      }

      const ticketReleaseMatch = /^\/api\/tickets\/([^/]+)\/release$/.exec(pathname);
      if (method === 'POST' && ticketReleaseMatch) {
        const ticketId = decodeURIComponent(ticketReleaseMatch[1]);
        const body = ReleaseTicketInputSchema.parse(await readJsonBody(req));
        sendJson(res, 200, service.releaseTicket(ticketId, body));
        return;
      }

      const ticketDepsMatch = /^\/api\/tickets\/([^/]+)\/dependencies$/.exec(pathname);
      if (method === 'POST' && ticketDepsMatch) {
        const ticketId = decodeURIComponent(ticketDepsMatch[1]);
        const body = ManageDependenciesInputSchema.parse(await readJsonBody(req));
        sendJson(res, 200, service.manageDependencies(ticketId, body));
        return;
      }

      // Tickets & Controls (Human lane — called only by MCP App UI tools)
      if (method === 'POST' && pathname === '/api/human/tickets') {
        const body = CreateTicketInputSchema.parse(await readJsonBody(req));
        const created = service.createTicket(body, 'human');
        sendJson(res, created.deduplicated ? 200 : 201, created);
        return;
      }

      const humanCommentMatch = /^\/api\/human\/tickets\/([^/]+)\/comments$/.exec(pathname);
      if (method === 'POST' && humanCommentMatch) {
        const ticketId = decodeURIComponent(humanCommentMatch[1]);
        const body = HumanCommentInputSchema.parse(await readJsonBody(req));
        const result = service.postComment(ticketId, { ...body, author_type: 'human' });
        sendJson(res, 200, result);
        return;
      }

      const humanDecisionMatch = /^\/api\/human\/tickets\/([^/]+)\/decision$/.exec(pathname);
      if (method === 'POST' && humanDecisionMatch) {
        const ticketId = decodeURIComponent(humanDecisionMatch[1]);
        const body = HumanDecisionInputSchema.parse(await readJsonBody(req));
        const result = service.humanDecision(ticketId, body);
        sendJson(res, 200, result);
        return;
      }

      const humanPatchMatch = /^\/api\/human\/tickets\/([^/]+)$/.exec(pathname);
      if (method === 'PATCH' && humanPatchMatch) {
        const ticketId = decodeURIComponent(humanPatchMatch[1]);
        const body = HumanTicketPatchSchema.parse(await readJsonBody(req));
        const result = service.humanUpdateTicket(ticketId, body);
        sendJson(res, 200, result);
        return;
      }

      const humanRetryMatch = /^\/api\/human\/deliveries\/(\d+)\/retry$/.exec(pathname);
      if (method === 'POST' && humanRetryMatch) {
        const deliveryId = Number(humanRetryMatch[1]);
        const delivery = service.retryDelivery(deliveryId);
        sendJson(res, 200, { delivery });
        return;
      }

      // Subscriptions
      if (method === 'GET' && pathname === '/api/subscriptions') {
        const activeParam = parsedUrl.searchParams.get('active');
        const active = activeParam === 'true' ? true : activeParam === 'false' ? false : undefined;
        const subscriptions = service.listSubscriptions({
          project: parsedUrl.searchParams.get('project') || undefined,
          active,
        });
        sendJson(res, 200, { subscriptions });
        return;
      }

      if (method === 'POST' && pathname === '/api/subscriptions') {
        const body = SubscribeInputSchema.parse(await readJsonBody(req));
        const subscription = service.subscribe(body);
        sendJson(res, 200, { subscription });
        return;
      }

      const subDeleteMatch = /^\/api\/subscriptions\/([^/]+)$/.exec(pathname);
      if (method === 'DELETE' && subDeleteMatch) {
        const subId = decodeURIComponent(subDeleteMatch[1]);
        const ok = service.unsubscribe(subId);
        if (!ok) {
          sendJson(res, 404, { error: 'Subscription not found' });
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      // Scoped Gateway Tokens (Admin only)
      if (method === 'POST' && pathname === '/api/tokens') {
        const body = CreateScopedTokenInputSchema.parse(await readJsonBody(req));
        const created = service.createScopedToken(body);
        sendJson(res, 201, created);
        return;
      }

      if (method === 'GET' && pathname === '/api/tokens') {
        const tokens = service.listScopedTokens({
          requester_scope: parsedUrl.searchParams.get('requester_scope') || undefined,
          include_revoked: parsedUrl.searchParams.get('include_revoked') === 'true',
        });
        sendJson(res, 200, { tokens });
        return;
      }

      const tokenDeleteMatch = /^\/api\/tokens\/([^/]+)$/.exec(pathname);
      if (method === 'DELETE' && tokenDeleteMatch) {
        const tokenId = decodeURIComponent(tokenDeleteMatch[1]);
        const ok = service.revokeScopedToken(tokenId);
        if (!ok) {
          sendJson(res, 404, { error: 'Token not found' });
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      // Inbox & Deliveries
      if (method === 'GET' && pathname === '/api/inbox') {
        const deliveries = service.listInbox({
          conversation_id: parsedUrl.searchParams.get('conversation_id') || undefined,
          project: parsedUrl.searchParams.get('project') || undefined,
          workspace_path: parsedUrl.searchParams.get('workspace_path') || undefined,
          include_acked: parsedUrl.searchParams.get('include_acked') === 'true',
          limit: parsePositiveInt(parsedUrl.searchParams.get('limit'), 50, 1, 100),
        });
        sendJson(res, 200, { deliveries, latest_seq: service.getLatestSeq() });
        return;
      }

      if (method === 'GET' && pathname === '/api/dispatch/pending') {
        const seqRaw = parsedUrl.searchParams.get('event_seq');
        const eventSeq = seqRaw !== null ? parsePositiveInt(seqRaw, 0, 0, Number.MAX_SAFE_INTEGER) : undefined;
        const nodeId = parsedUrl.searchParams.get('node_id') || undefined;
        sendJson(res, 200, { deliveries: service.listPendingPushDeliveries(eventSeq, nodeId) });
        return;
      }

      const ackMatch = /^\/api\/deliveries\/(\d+)\/ack$/.exec(pathname);
      if (method === 'POST' && ackMatch) {
        const deliveryId = Number(ackMatch[1]);
        const body = AckSchema.parse(await readJsonBody(req));
        const delivery = service.ackDelivery(deliveryId, body.conversation_id);
        sendJson(res, 200, { delivery });
        return;
      }

      const dispatchStateMatch = /^\/api\/deliveries\/(\d+)\/dispatch-state$/.exec(pathname);
      if (method === 'POST' && dispatchStateMatch) {
        const deliveryId = Number(dispatchStateMatch[1]);
        const body = DispatchStateSchema.parse(await readJsonBody(req));
        const delivery = service.updateDispatchState(deliveryId, body);
        sendJson(res, 200, { delivery });
        return;
      }

      // Zero-token Long-Poll: GET /events/wait
      if (method === 'GET' && pathname === '/events/wait') {
        const sinceSeq = parsePositiveInt(parsedUrl.searchParams.get('since_seq'), 0, 0, Number.MAX_SAFE_INTEGER);
        const timeoutSec = parsePositiveInt(parsedUrl.searchParams.get('timeout'), 60, 1, 300);
        const debounceMs = parsePositiveInt(parsedUrl.searchParams.get('debounce_ms'), 500, 0, 5000);
        const abortController = new AbortController();
        res.on('close', () => abortController.abort());

        const result = await service.eventBus.waitForEvents({
          projectSlug: parsedUrl.searchParams.get('project') || undefined,
          conversationId: parsedUrl.searchParams.get('conversation_id') || undefined,
          ticketId: parsedUrl.searchParams.get('ticket_id') || undefined,
          sinceSeq,
          timeoutMs: timeoutSec * 1000,
          debounceMs,
          signal: abortController.signal,
        });
        if (!res.writableEnded) {
          sendJson(res, 200, result);
        }
        return;
      }

      // SSE Stream: GET /events/stream
      if (method === 'GET' && pathname === '/events/stream') {
        const headerLastId = typeof req.headers['last-event-id'] === 'string' ? req.headers['last-event-id'] : null;
        const sinceSeq = parsePositiveInt(
          parsedUrl.searchParams.get('since_seq') ?? headerLastId,
          service.getLatestSeq(),
          0,
          Number.MAX_SAFE_INTEGER,
        );
        const projectFilter = parsedUrl.searchParams.get('project') || undefined;
        const ticketFilter = parsedUrl.searchParams.get('ticket_id') || undefined;

        setSecurityHeaders(res);
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.statusCode = 200;
        res.flushHeaders();

        const writeEvent = (ev: { seq: number; event_type: string }) => {
          if (res.writableEnded) return;
          res.write(`id: ${ev.seq}\nevent: ${ev.event_type}\ndata: ${JSON.stringify(ev)}\n\n`);
        };

        // Replay backlog if caller passed explicit since_seq behind head
        if (sinceSeq < service.getLatestSeq()) {
          const backlog = service.readEventsSince({ sinceSeq, projectSlug: projectFilter, ticketId: ticketFilter });
          for (const ev of backlog) {
            writeEvent(ev);
          }
        } else {
          res.write(`: connected seq=${sinceSeq}\n\n`);
        }

        const unsub = service.eventBus.subscribe((ev) => {
          if (ticketFilter && ev.ticket_id !== ticketFilter) {
            return;
          }
          if (projectFilter && ev.target_project !== projectFilter && ev.source_project !== projectFilter) {
            return;
          }
          writeEvent(ev);
        });

        const heartbeat = setInterval(() => {
          if (!res.writableEnded) {
            res.write(': ping\n\n');
          }
        }, 25_000);

        req.on('close', () => {
          clearInterval(heartbeat);
          unsub();
        });
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      if (err instanceof BoardServiceError) {
        sendJson(res, err.statusCode, { error: err.message });
        return;
      }
      if (err instanceof z.ZodError) {
        sendJson(res, 400, {
          error: 'Validation failed',
          issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        });
        return;
      }
      // Never expose SQL errors or stack traces to clients
      console.error('[agent-board] Internal request error:', err instanceof Error ? err.message : 'unknown');
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Internal server error' });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const url = `http://${host}:${actualPort}`;

  return {
    server,
    db,
    service,
    host,
    port: actualPort,
    url,
    token,
    async close() {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      db.close();
    },
  };
}

// Entrypoint when invoked directly
const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  startBoardDaemon()
    .then((handle) => {
      console.error(`[agent-board] Daemon listening on ${handle.url} (data=${resolveDataDir()})`);
      const shutdown = () => {
        console.error('[agent-board] Shutting down daemon...');
        handle.close().then(() => process.exit(0), () => process.exit(1));
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('[agent-board] Failed to start daemon:', err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
