#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { resolveDataDir, resolveNodeId, resolveTokenPath } from '../shared/auth.js';
import { BoardClient } from '../shared/client.js';
import type { CommentVisibility, DedupIsolation, DispatchMode, TicketKind, TicketSeverity } from '../shared/types.js';

function parseFlags(argv: string[]): { positional: string[]; flags: Map<string, string | boolean> } {
  const positional: string[] = [];
  const flags = new Map<string, string | boolean>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        flags.set(arg.slice(2, eq), arg.slice(eq + 1));
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags.set(key, next);
          i += 1;
        } else {
          flags.set(key, true);
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function getStr(flags: Map<string, string | boolean>, key: string): string | undefined {
  const val = flags.get(key);
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function getInt(flags: Map<string, string | boolean>, key: string, fallback: number): number {
  const raw = getStr(flags, key);
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.floor(n) : fallback;
}

function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function printUsage(): void {
  process.stdout.write(`Usage: agent-board <command> [options]

Commands:
  wait              [--project <slug>] [--conversation-id <id>] [--ticket <id>] [--since-seq <n>] [--timeout <sec>] [--debounce-ms <ms>]
  watch             <ticket-id> --project <slug> [--conversation-id <id>] [--role requester|observer] [--mode push|pull] [--progress]
  unwatch           <ticket-id> [--conversation-id <id>]
  register-project  --slug <slug> [--name <name>] [--workspace <path>] [--project-id <id>] [--node-id <id>] [--mode <mode>]
  subscribe         --project <slug> [--mode push|pull] [--conversation-id <id>] [--node-id <id>] [--label <label>] [--project-id <id>]
  unsubscribe       <subscription-id>
  list              [--project <slug>] [--status <status>] [--label <l>] [--milestone <m>] [--ready] [--search <q>]
  ready             --project <slug> [--label <l>] [--milestone <m>]
  claim-next        --project <slug> [--conversation-id <id>] [--kind <k>] [--label <l>] [--milestone <m>]
  claim             <ticket-id> [--conversation-id <id>] [--project <slug>]
  release           <ticket-id> [--conversation-id <id>] [--reason <text>]
  dep               <ticket-id> [--add T-1,T-2] [--remove T-3]
  create            --from <slug> --to <slug> --title <text> --desc <text> [--kind bug|feature|question|ops] [--severity P0..P3] [--rank <n>] [--parent <id>] [--labels a,b] [--milestone <m>] [--depends-on T-1,T-2] [--dedup <key>] [--requester-scope <scope>] [--dedup-isolation global|requester_scope|none] [--linked-ticket <id>] [--progress]
  get               <ticket-id> [--view internal|external]
  comment           <ticket-id> --type comment|question|answer|progress|me_too --body <text> [--project <slug>] [--visibility internal|external] [--watch] [--progress]
  resolve           <ticket-id> --summary <text> --evidence <text> [--external-summary <text>] [--project <slug>] [--conversation-id <id>]
  token             create --label <name> --scope <requester_scope> --source-project <slug> [--targets a,b] [--dedup-isolation requester_scope|none] [--ttl-seconds <n>]
                    list [--scope <requester_scope>] [--include-revoked]
                    revoke <token-id>
  ack               <delivery-id> [--conversation-id <id>]
  seed-projects
  status
  doctor
`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === 'help' || command === '--help' || command === '-h') {
    printUsage();
    return;
  }

  const { positional, flags } = parseFlags(rest);
  const client = new BoardClient();

  switch (command) {
    case 'wait': {
      const project = getStr(flags, 'project');
      const convId = getStr(flags, 'conversation-id');
      const ticketId = getStr(flags, 'ticket');
      const sinceSeq = getInt(flags, 'since-seq', 0);
      const timeoutSec = getInt(flags, 'timeout', 60);
      const debounceMs = getInt(flags, 'debounce-ms', 500);
      if (!project && !convId && !ticketId) {
        throw new Error('wait requires --project, --conversation-id, or --ticket');
      }
      const res = await client.waitForEvents({
        project,
        conversation_id: convId,
        ticket_id: ticketId,
        since_seq: sinceSeq,
        timeout_sec: timeoutSec,
        debounce_ms: debounceMs,
      });
      printJson(res);
      return;
    }

    case 'watch': {
      const ticketId = positional[0];
      const projectSlug = getStr(flags, 'project');
      const convId = getStr(flags, 'conversation-id') ?? process.env.ANTIGRAVITY_CONVERSATION_ID;
      if (!ticketId || !projectSlug || !convId) {
        throw new Error('watch requires <ticket-id>, --project, and --conversation-id (or ANTIGRAVITY_CONVERSATION_ID)');
      }
      const role = (getStr(flags, 'role') ?? 'observer') as 'requester' | 'observer';
      const mode = (getStr(flags, 'mode') ?? 'push') as 'push' | 'pull';
      const notifyOnProgress = flags.get('progress') === true;
      const res = await client.watchTicket(ticketId, {
        conversation_id: convId,
        project_slug: projectSlug,
        node_id: getStr(flags, 'node-id') ?? resolveNodeId(),
        role,
        mode,
        notify_on_progress: notifyOnProgress,
      });
      printJson(res);
      return;
    }

    case 'unwatch': {
      const ticketId = positional[0];
      const convId = getStr(flags, 'conversation-id') ?? process.env.ANTIGRAVITY_CONVERSATION_ID;
      if (!ticketId || !convId) {
        throw new Error('unwatch requires <ticket-id> and --conversation-id (or ANTIGRAVITY_CONVERSATION_ID)');
      }
      const res = await client.unwatchTicket(ticketId, convId);
      printJson(res);
      return;
    }

    case 'register-project': {
      const slug = getStr(flags, 'slug');
      if (!slug) throw new Error('register-project requires --slug');
      const displayName = getStr(flags, 'name') ?? slug;
      const workspacePath = getStr(flags, 'workspace') ?? process.cwd();
      const antigravityProjectId = getStr(flags, 'project-id') ?? process.env.ANTIGRAVITY_PROJECT_ID;
      const dispatchMode = getStr(flags, 'mode') as DispatchMode | undefined;
      const res = await client.upsertProject({
        slug,
        display_name: displayName,
        workspace_path: workspacePath,
        antigravity_project_id: antigravityProjectId,
        node_id: getStr(flags, 'node-id') ?? resolveNodeId(),
        dispatch_mode: dispatchMode,
      });
      printJson(res.project);
      return;
    }

    case 'subscribe': {
      const projectSlug = getStr(flags, 'project');
      const conversationId = getStr(flags, 'conversation-id') ?? process.env.ANTIGRAVITY_CONVERSATION_ID;
      if (!projectSlug || !conversationId) {
        throw new Error('subscribe requires --project and --conversation-id (or ANTIGRAVITY_CONVERSATION_ID)');
      }
      const mode = (getStr(flags, 'mode') ?? 'pull') as 'push' | 'pull';
      const label = getStr(flags, 'label');
      const agyProjectId = getStr(flags, 'project-id') ?? process.env.ANTIGRAVITY_PROJECT_ID;
      const res = await client.subscribe({
        project_slug: projectSlug,
        conversation_id: conversationId,
        node_id: getStr(flags, 'node-id') ?? resolveNodeId(),
        mode,
        label,
        antigravity_project_id: agyProjectId,
      });
      printJson(res.subscription);
      return;
    }

    case 'unsubscribe': {
      const subId = positional[0];
      if (!subId) throw new Error('unsubscribe requires <subscription-id>');
      const res = await client.unsubscribe(subId);
      printJson(res);
      return;
    }

    case 'list': {
      const res = await client.listTickets({
        project: getStr(flags, 'project'),
        status: getStr(flags, 'status'),
        search: getStr(flags, 'search'),
        label: getStr(flags, 'label'),
        milestone: getStr(flags, 'milestone'),
        ready_only: flags.get('ready') === true,
        sort: getStr(flags, 'sort') === 'updated' ? 'updated' : 'priority',
      });
      printJson(res.tickets);
      return;
    }

    case 'ready': {
      const project = getStr(flags, 'project');
      if (!project) throw new Error('ready requires --project');
      const res = await client.listTickets({
        target_project: project,
        label: getStr(flags, 'label'),
        milestone: getStr(flags, 'milestone'),
        ready_only: true,
        sort: 'priority',
      });
      printJson(res.tickets);
      return;
    }

    case 'claim-next': {
      const projectSlug = getStr(flags, 'project');
      const convId = getStr(flags, 'conversation-id') ?? process.env.ANTIGRAVITY_CONVERSATION_ID;
      if (!projectSlug || !convId) {
        throw new Error('claim-next requires --project and --conversation-id (or ANTIGRAVITY_CONVERSATION_ID)');
      }
      const res = await client.claimNext({
        project_slug: projectSlug,
        conversation_id: convId,
        kind: getStr(flags, 'kind') as TicketKind | undefined,
        label: getStr(flags, 'label'),
        milestone: getStr(flags, 'milestone'),
      });
      printJson(res);
      return;
    }

    case 'claim': {
      const ticketId = positional[0];
      const convId = getStr(flags, 'conversation-id') ?? process.env.ANTIGRAVITY_CONVERSATION_ID;
      if (!ticketId || !convId) {
        throw new Error('claim requires <ticket-id> and --conversation-id (or ANTIGRAVITY_CONVERSATION_ID)');
      }
      const res = await client.claimTicket(ticketId, {
        conversation_id: convId,
        project_slug: getStr(flags, 'project'),
      });
      printJson(res);
      return;
    }

    case 'release': {
      const ticketId = positional[0];
      const convId = getStr(flags, 'conversation-id') ?? process.env.ANTIGRAVITY_CONVERSATION_ID;
      if (!ticketId || !convId) {
        throw new Error('release requires <ticket-id> and --conversation-id (or ANTIGRAVITY_CONVERSATION_ID)');
      }
      const res = await client.releaseTicket(ticketId, {
        conversation_id: convId,
        reason: getStr(flags, 'reason'),
      });
      printJson(res);
      return;
    }

    case 'dep': {
      const ticketId = positional[0];
      if (!ticketId) throw new Error('dep requires <ticket-id>');
      const splitCsv = (raw?: string) => (raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : []);
      const res = await client.manageDependencies(ticketId, {
        add: splitCsv(getStr(flags, 'add')),
        remove: splitCsv(getStr(flags, 'remove')),
      });
      printJson(res);
      return;
    }

    case 'create': {
      const sourceProject = getStr(flags, 'from');
      const targetProject = getStr(flags, 'to');
      const title = getStr(flags, 'title');
      const description = getStr(flags, 'desc');
      if (!sourceProject || !targetProject || !title || !description) {
        throw new Error('create requires --from, --to, --title, and --desc');
      }
      const splitCsv = (raw?: string) => (raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : []);
      const res = await client.createTicket({
        source_project: sourceProject,
        target_project: targetProject,
        kind: (getStr(flags, 'kind') ?? 'bug') as TicketKind,
        severity: (getStr(flags, 'severity') ?? 'P2') as TicketSeverity,
        title,
        description,
        dedup_key: getStr(flags, 'dedup'),
        external_ref: getStr(flags, 'ref'),
        source_conversation_id: getStr(flags, 'conversation-id') ?? process.env.ANTIGRAVITY_CONVERSATION_ID,
        source_node_id: getStr(flags, 'node-id') ?? resolveNodeId(),
        source_antigravity_project_id: getStr(flags, 'project-id') ?? process.env.ANTIGRAVITY_PROJECT_ID,
        notify_on_progress: flags.get('progress') === true,
        priority_rank: getInt(flags, 'rank', 0),
        parent_id: getStr(flags, 'parent'),
        labels: splitCsv(getStr(flags, 'labels')),
        milestone: getStr(flags, 'milestone'),
        depends_on: splitCsv(getStr(flags, 'depends-on')),
        requester_scope: getStr(flags, 'requester-scope'),
        dedup_isolation: getStr(flags, 'dedup-isolation') as DedupIsolation | undefined,
        linked_ticket_id: getStr(flags, 'linked-ticket'),
      });
      printJson(res);
      return;
    }

    case 'get': {
      const ticketId = positional[0];
      if (!ticketId) throw new Error('get requires <ticket-id>');
      const view = getStr(flags, 'view') === 'external' ? 'external' : 'internal';
      const res = await client.getTicket(ticketId, view);
      printJson(res);
      return;
    }

    case 'resolve': {
      const ticketId = positional[0];
      const summary = getStr(flags, 'summary');
      const evidence = getStr(flags, 'evidence');
      if (!ticketId || !summary || !evidence) {
        throw new Error('resolve requires <ticket-id>, --summary, and --evidence');
      }
      const res = await client.resolveTicket(ticketId, {
        resolution_summary: summary,
        verification_evidence: evidence,
        external_summary: getStr(flags, 'external-summary'),
        author_project: getStr(flags, 'project'),
        author_conversation_id: getStr(flags, 'conversation-id') ?? process.env.ANTIGRAVITY_CONVERSATION_ID,
      });
      printJson(res);
      return;
    }

    case 'token': {
      const sub = positional[0];
      if (sub === 'create') {
        const label = getStr(flags, 'label');
        const scope = getStr(flags, 'scope');
        const sourceProject = getStr(flags, 'source-project');
        if (!label || !scope || !sourceProject) {
          throw new Error('token create requires --label, --scope, and --source-project');
        }
        const splitCsv = (raw?: string) => (raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : []);
        const ttlRaw = getStr(flags, 'ttl-seconds');
        const res = await client.createScopedToken({
          label,
          requester_scope: scope,
          source_project: sourceProject,
          allowed_target_projects: splitCsv(getStr(flags, 'targets')),
          dedup_isolation: (getStr(flags, 'dedup-isolation') as 'requester_scope' | 'none' | undefined) ?? 'requester_scope',
          ttl_seconds: ttlRaw ? Number(ttlRaw) : undefined,
        });
        printJson(res);
        return;
      }
      if (sub === 'list') {
        const res = await client.listScopedTokens({
          requester_scope: getStr(flags, 'scope'),
          include_revoked: flags.get('include-revoked') === true,
        });
        printJson(res.tokens);
        return;
      }
      if (sub === 'revoke') {
        const tokenId = positional[1];
        if (!tokenId) throw new Error('token revoke requires <token-id>');
        const res = await client.revokeScopedToken(tokenId);
        printJson(res);
        return;
      }
      throw new Error('token subcommand must be create, list, or revoke');
    }

    case 'comment': {
      const ticketId = positional[0];
      const commentType = (getStr(flags, 'type') ?? 'comment') as
        | 'comment'
        | 'question'
        | 'answer'
        | 'progress'
        | 'me_too';
      const body = getStr(flags, 'body');
      if (!ticketId || !body) {
        throw new Error('comment requires <ticket-id> and --body');
      }
      const watchFlag = flags.has('watch') ? flags.get('watch') === true : undefined;
      const progressFlag = flags.has('progress') ? flags.get('progress') === true : undefined;
      const res = await client.postComment(ticketId, {
        comment_type: commentType,
        body,
        author_project: getStr(flags, 'project'),
        author_conversation_id: getStr(flags, 'conversation-id') ?? process.env.ANTIGRAVITY_CONVERSATION_ID,
        author_node_id: getStr(flags, 'node-id') ?? resolveNodeId(),
        watch: watchFlag,
        notify_on_progress: progressFlag,
        visibility: getStr(flags, 'visibility') as CommentVisibility | undefined,
      });
      printJson(res);
      return;
    }

    case 'ack': {
      const deliveryId = Number(positional[0]);
      if (!Number.isFinite(deliveryId) || deliveryId <= 0) {
        throw new Error('ack requires numeric <delivery-id>');
      }
      const res = await client.ackDelivery(deliveryId, getStr(flags, 'conversation-id') ?? process.env.ANTIGRAVITY_CONVERSATION_ID);
      printJson(res.delivery);
      return;
    }

    case 'seed-projects': {
      const res = await client.seedProjects();
      printJson(res.projects);
      return;
    }

    case 'status': {
      const health = await client.health();
      const snapshot = await client.getSnapshot();
      printJson({
        daemon: health,
        stats: snapshot.stats,
        projects: snapshot.projects.map((p) => ({
          slug: p.slug,
          dispatch_mode: p.dispatch_mode,
          has_project_id: Boolean(p.antigravity_project_id),
        })),
      });
      return;
    }

    case 'doctor': {
      const dataDir = resolveDataDir();
      const tokenPath = resolveTokenPath(dataDir);
      const dbPath = path.join(dataDir, 'board.db');
      const tokenStat = fs.existsSync(tokenPath) ? fs.statSync(tokenPath) : null;
      const dbStat = fs.existsSync(dbPath) ? fs.statSync(dbPath) : null;
      let daemonOk = false;
      let daemonErr: string | null = null;
      try {
        await client.health();
        daemonOk = true;
      } catch (err) {
        daemonErr = err instanceof Error ? err.message : 'unreachable';
      }
      printJson({
        board_url: client.getUrl(),
        daemon_ok: daemonOk,
        daemon_error: daemonErr,
        data_dir: dataDir,
        token_exists: Boolean(tokenStat),
        token_mode: tokenStat ? (tokenStat.mode & 0o777).toString(8) : null,
        db_exists: Boolean(dbStat),
        db_mode: dbStat ? (dbStat.mode & 0o777).toString(8) : null,
      });
      if (!daemonOk) process.exitCode = 1;
      return;
    }

    default:
      throw new Error(`Unknown command: ${command}`);
  }
}

main().catch((err) => {
  console.error(`[agent-board] Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
