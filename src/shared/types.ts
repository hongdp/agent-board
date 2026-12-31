import { z } from 'zod';

export const DISPATCH_MODES = ['persistent_subscriber', 'spawn_per_ticket', 'pull_only'] as const;
export type DispatchMode = (typeof DISPATCH_MODES)[number];
export const DispatchModeSchema = z.enum(DISPATCH_MODES);

export const TICKET_KINDS = ['bug', 'feature', 'question', 'ops'] as const;
export type TicketKind = (typeof TICKET_KINDS)[number];
export const TicketKindSchema = z.enum(TICKET_KINDS);

export const TICKET_SEVERITIES = ['P0', 'P1', 'P2', 'P3'] as const;
export type TicketSeverity = (typeof TICKET_SEVERITIES)[number];
export const TicketSeveritySchema = z.enum(TICKET_SEVERITIES);

export const TICKET_STATUSES = [
  'open',
  'triaged',
  'in_progress',
  'need_info',
  'waiting_human',
  'resolved',
  'verified',
  'closed',
  'wontfix',
  'duplicate',
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const TicketStatusSchema = z.enum(TICKET_STATUSES);

export const COMMENT_TYPES = [
  'comment',
  'question',
  'answer',
  'progress',
  'me_too',
  'human_directive',
  'approval',
  'rejection',
  'resolution',
] as const;
export type CommentType = (typeof COMMENT_TYPES)[number];
export const CommentTypeSchema = z.enum(COMMENT_TYPES);

export const DEDUP_ISOLATION_MODES = ['global', 'requester_scope', 'none'] as const;
export type DedupIsolation = (typeof DEDUP_ISOLATION_MODES)[number];
export const DedupIsolationSchema = z.enum(DEDUP_ISOLATION_MODES);

export const COMMENT_VISIBILITIES = ['internal', 'external'] as const;
export type CommentVisibility = (typeof COMMENT_VISIBILITIES)[number];
export const CommentVisibilitySchema = z.enum(COMMENT_VISIBILITIES);

export const RequesterScopeSchema = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/, 'Invalid requester_scope format');

export const AUTHOR_TYPES = ['agent', 'human', 'system'] as const;
export type AuthorType = (typeof AUTHOR_TYPES)[number];
export const AuthorTypeSchema = z.enum(AUTHOR_TYPES);

export const SUBSCRIPTION_MODES = ['push', 'pull'] as const;
export type SubscriptionMode = (typeof SUBSCRIPTION_MODES)[number];
export const SubscriptionModeSchema = z.enum(SUBSCRIPTION_MODES);

export const DELIVERY_CHANNELS = ['push_existing', 'push_spawn', 'pull'] as const;
export type DeliveryChannel = (typeof DELIVERY_CHANNELS)[number];

export const DELIVERY_STATUSES = ['queued', 'dispatched', 'acked', 'failed'] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const ProjectPolicySchema = z.object({
  auto_triage: z.boolean().default(true),
  auto_fix_kinds: z.array(TicketKindSchema).default(['bug', 'question']),
  require_human_approval_for: z.array(z.string().min(1).max(64)).default(['prod_change', 'p0_escalation']),
  max_agent_hops: z.number().int().min(1).max(50).default(10),
  delivery_sla_seconds: z.number().int().min(15).max(3600).default(120),
  scrub_patterns: z.array(z.string().min(1).max(200)).default([]),
  spawn_model: z.enum(['flash_lite', 'flash', 'pro']).default('flash'),
});
export type ProjectPolicy = z.infer<typeof ProjectPolicySchema>;

export const DEFAULT_PROJECT_POLICY: ProjectPolicy = {
  auto_triage: true,
  auto_fix_kinds: ['bug', 'question'],
  require_human_approval_for: ['prod_change', 'p0_escalation'],
  max_agent_hops: 10,
  delivery_sla_seconds: 120,
  scrub_patterns: [],
  spawn_model: 'flash',
};

export const ProjectSlugSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, 'Project slug must be lowercase alphanumeric, hyphens, or underscores');

export interface Project {
  slug: string;
  display_name: string;
  workspace_path: string | null;
  antigravity_project_id: string | null;
  node_id: string | null;
  dispatch_mode: DispatchMode;
  auto_spawn_on_missing: boolean;
  capabilities: string[];
  policy: ProjectPolicy;
  created_at: string;
  updated_at: string;
}

export interface Ticket {
  id: string;
  source_project: string;
  target_project: string;
  kind: TicketKind;
  severity: TicketSeverity;
  status: TicketStatus;
  title: string;
  description: string;
  context: Record<string, unknown>;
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
  created_by_type: AuthorType;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  closed_at: string | null;
  priority_rank: number;
  parent_id: string | null;
  labels: string[];
  milestone: string | null;
  depends_on: string[];
  blocked_by: string[];
  is_blocked: boolean;
  requester_scope: string | null;
  dedup_isolation: DedupIsolation;
  linked_ticket_id: string | null;
  external_summary: string | null;
}

export interface TicketComment {
  id: number;
  ticket_id: string;
  author_type: AuthorType;
  author_project: string | null;
  author_conversation_id: string | null;
  comment_type: CommentType;
  visibility: CommentVisibility;
  body: string;
  created_at: string;
}

export interface ExternalCommentView {
  id: number;
  comment_type: 'comment' | 'question' | 'answer' | 'progress';
  author_role: 'requester' | 'support';
  body: string;
  created_at: string;
}

export interface ExternalTicketView {
  ticket_id: string;
  status: TicketStatus;
  kind: TicketKind;
  severity: TicketSeverity;
  title: string;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  external_summary: string | null;
  comments: ExternalCommentView[];
}

export interface ScopedTokenInfo {
  id: string;
  label: string;
  token_prefix: string;
  requester_scope: string;
  source_project: string;
  allowed_target_projects: string[];
  dedup_isolation: 'requester_scope' | 'none';
  expires_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
  created_at: string;
  is_active: boolean;
}

export const CreateScopedTokenInputSchema = z.object({
  label: z.string().trim().min(1).max(100),
  requester_scope: RequesterScopeSchema,
  source_project: ProjectSlugSchema,
  allowed_target_projects: z.array(ProjectSlugSchema).max(50).default([]),
  dedup_isolation: z.enum(['requester_scope', 'none']).default('requester_scope'),
  ttl_seconds: z.number().int().min(60).max(365 * 86400).default(30 * 86400),
});

export interface TicketWatcher {
  ticket_id: string;
  role: 'requester' | 'assignee' | 'observer';
  project_slug: string;
  conversation_id: string;
  node_id: string | null;
  mode: SubscriptionMode;
  notify_on_progress: boolean;
  created_at: string;
}

export interface Subscription {
  id: string;
  project_slug: string;
  conversation_id: string;
  node_id: string | null;
  mode: SubscriptionMode;
  label: string | null;
  active: boolean;
  last_seen_seq: number;
  created_at: string;
  updated_at: string;
}

export interface BoardEvent {
  seq: number;
  event_type: string;
  ticket_id: string | null;
  source_project: string | null;
  target_project: string | null;
  actor_type: AuthorType;
  actor_conversation_id: string | null;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface Delivery {
  id: number;
  event_seq: number;
  ticket_id: string | null;
  target_project: string;
  recipient_role: 'requester' | 'assignee' | 'subscriber' | 'observer';
  recipient_conversation_id: string | null;
  recipient_node_id: string | null;
  channel: DeliveryChannel;
  status: DeliveryStatus;
  attempts: number;
  last_error: string | null;
  sla_deadline_at: string;
  dispatched_at: string | null;
  acked_at: string | null;
  created_at: string;
  is_overdue: boolean;
}

export interface TicketDetail {
  ticket: Ticket;
  comments: TicketComment[];
  watchers: TicketWatcher[];
  deliveries: Delivery[];
}

export interface BoardSnapshot {
  latest_seq: number;
  generated_at: string;
  projects: Project[];
  tickets: Ticket[];
  subscriptions: Subscription[];
  deliveries: Delivery[];
  stats: {
    open_count: number;
    in_progress_count: number;
    need_info_count: number;
    waiting_human_count: number;
    resolved_count: number;
    overdue_delivery_count: number;
    active_subscription_count: number;
  };
}

export const CreateTicketInputSchema = z.object({
  source_project: ProjectSlugSchema,
  target_project: ProjectSlugSchema,
  kind: TicketKindSchema.default('bug'),
  severity: TicketSeveritySchema.default('P2'),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(16000),
  context: z.record(z.unknown()).optional(),
  dedup_key: z.string().trim().min(1).max(160).optional(),
  external_ref: z.string().trim().min(1).max(200).optional(),
  source_conversation_id: z.string().trim().min(1).max(160).optional(),
  source_node_id: z.string().trim().min(1).max(120).optional(),
  source_antigravity_project_id: z.string().trim().min(1).max(160).optional(),
  notify_on_progress: z.boolean().default(false),
  priority_rank: z.number().int().min(-1000).max(1000).default(0),
  parent_id: z.string().trim().min(1).max(64).optional(),
  labels: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  milestone: z.string().trim().min(1).max(80).optional(),
  depends_on: z.array(z.string().trim().min(1).max(64)).max(30).default([]),
  requester_scope: RequesterScopeSchema.optional(),
  dedup_isolation: DedupIsolationSchema.default('global'),
  linked_ticket_id: z.string().trim().min(1).max(64).optional(),
});

export const ClaimTicketInputSchema = z.object({
  conversation_id: z.string().trim().min(1).max(160),
  project_slug: ProjectSlugSchema.optional(),
});

export const ClaimNextInputSchema = z.object({
  project_slug: ProjectSlugSchema,
  conversation_id: z.string().trim().min(1).max(160),
  kind: TicketKindSchema.optional(),
  label: z.string().trim().min(1).max(40).optional(),
  milestone: z.string().trim().min(1).max(80).optional(),
});

export const ReleaseTicketInputSchema = z.object({
  conversation_id: z.string().trim().min(1).max(160),
  reason: z.string().trim().max(2000).optional(),
});

export const ManageDependenciesInputSchema = z.object({
  add: z.array(z.string().trim().min(1).max(64)).max(30).default([]),
  remove: z.array(z.string().trim().min(1).max(64)).max(30).default([]),
});

export const WatchTicketInputSchema = z.object({
  conversation_id: z.string().trim().min(1).max(160),
  project_slug: ProjectSlugSchema,
  node_id: z.string().trim().min(1).max(120).optional(),
  role: z.enum(['requester', 'observer']).default('observer'),
  mode: SubscriptionModeSchema.default('push'),
  notify_on_progress: z.boolean().default(false),
});

export const PostCommentInputSchema = z.object({
  comment_type: z.enum(['comment', 'question', 'answer', 'progress', 'me_too']),
  body: z.string().trim().min(1).max(16000),
  author_project: ProjectSlugSchema.optional(),
  author_conversation_id: z.string().trim().min(1).max(160).optional(),
  author_node_id: z.string().trim().min(1).max(120).optional(),
  watch: z.boolean().optional(),
  notify_on_progress: z.boolean().optional(),
  visibility: CommentVisibilitySchema.optional(),
});

export const HumanCommentInputSchema = z.object({
  comment_type: z.enum(['human_directive', 'comment']).default('human_directive'),
  body: z.string().trim().min(1).max(16000),
  notify_requester: z.boolean().default(false),
  visibility: CommentVisibilitySchema.optional(),
});

export const HumanDecisionInputSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  note: z.string().trim().max(4000).optional(),
  next_status: TicketStatusSchema.optional(),
});

export const UpdateStatusInputSchema = z.object({
  status: TicketStatusSchema,
  reason: z.string().trim().max(2000).optional(),
  author_project: ProjectSlugSchema.optional(),
  author_conversation_id: z.string().trim().min(1).max(160).optional(),
  assignee_conversation_id: z.string().trim().min(1).max(160).optional(),
  linked_ticket_id: z.string().trim().min(1).max(64).nullable().optional(),
});

export const ResolveTicketInputSchema = z.object({
  resolution_summary: z.string().trim().min(1).max(8000),
  verification_evidence: z.string().trim().min(1).max(8000),
  external_summary: z.string().trim().min(1).max(4000).optional(),
  author_project: ProjectSlugSchema.optional(),
  author_conversation_id: z.string().trim().min(1).max(160).optional(),
});

export const UpsertProjectInputSchema = z.object({
  slug: ProjectSlugSchema,
  display_name: z.string().trim().min(1).max(100),
  workspace_path: z.string().trim().min(1).max(500).nullable().optional(),
  antigravity_project_id: z.string().trim().min(1).max(160).nullable().optional(),
  node_id: z.string().trim().min(1).max(120).nullable().optional(),
  dispatch_mode: DispatchModeSchema.default('persistent_subscriber'),
  auto_spawn_on_missing: z.boolean().default(true),
  capabilities: z.array(z.string().trim().min(1).max(64)).default([]),
  policy: ProjectPolicySchema.partial().optional(),
});

export const SubscribeInputSchema = z.object({
  project_slug: ProjectSlugSchema,
  conversation_id: z.string().trim().min(1).max(160),
  node_id: z.string().trim().min(1).max(120).optional(),
  mode: SubscriptionModeSchema.default('push'),
  label: z.string().trim().max(120).optional(),
  antigravity_project_id: z.string().trim().min(1).max(160).optional(),
});

export const OPEN_STATUSES: ReadonlySet<TicketStatus> = new Set([
  'open',
  'triaged',
  'in_progress',
  'need_info',
  'waiting_human',
]);
