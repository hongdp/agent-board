import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// TODO(security): SQLite is an embedded local database (no network listener, DB user accounts,
// or mTLS). File permissions (0600) and data directory isolation (0700, AGENT_BOARD_DATA_DIR /
// ~/.local/share/agent-board) enforce the single-user boundary.

export interface BoardDb {
  db: DatabaseSync;
  dbPath: string;
  close(): void;
  transaction<T>(fn: () => T): T;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sequences (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  slug TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  workspace_path TEXT,
  antigravity_project_id TEXT,
  node_id TEXT,
  dispatch_mode TEXT NOT NULL DEFAULT 'persistent_subscriber',
  auto_spawn_on_missing INTEGER NOT NULL DEFAULT 1,
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  policy_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  source_project TEXT NOT NULL,
  target_project TEXT NOT NULL,
  kind TEXT NOT NULL,
  severity TEXT NOT NULL,
  status TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  context_json TEXT NOT NULL DEFAULT '{}',
  dedup_key TEXT,
  external_ref TEXT,
  report_count INTEGER NOT NULL DEFAULT 1,
  hop_count INTEGER NOT NULL DEFAULT 0,
  max_hops INTEGER NOT NULL DEFAULT 10,
  source_conversation_id TEXT,
  assignee_conversation_id TEXT,
  approval_reason TEXT,
  resolution_summary TEXT,
  verification_evidence TEXT,
  created_by_type TEXT NOT NULL DEFAULT 'agent',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT,
  closed_at TEXT,
  priority_rank INTEGER NOT NULL DEFAULT 0,
  parent_id TEXT,
  labels_json TEXT NOT NULL DEFAULT '[]',
  milestone TEXT,
  requester_scope TEXT,
  dedup_isolation TEXT NOT NULL DEFAULT 'global',
  linked_ticket_id TEXT,
  external_summary TEXT,
  FOREIGN KEY (target_project) REFERENCES projects(slug)
);

CREATE TABLE IF NOT EXISTS ticket_dependencies (
  ticket_id TEXT NOT NULL,
  depends_on_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (ticket_id, depends_on_id),
  FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
  FOREIGN KEY (depends_on_id) REFERENCES tickets(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ticket_deps_depends ON ticket_dependencies(depends_on_id);

CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id TEXT NOT NULL,
  author_type TEXT NOT NULL,
  author_project TEXT,
  author_conversation_id TEXT,
  comment_type TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'internal',
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (ticket_id) REFERENCES tickets(id)
);

CREATE TABLE IF NOT EXISTS scoped_tokens (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  token_prefix TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  requester_scope TEXT NOT NULL,
  source_project TEXT NOT NULL,
  allowed_target_projects_json TEXT NOT NULL DEFAULT '[]',
  dedup_isolation TEXT NOT NULL DEFAULT 'requester_scope',
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (source_project) REFERENCES projects(slug)
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  project_slug TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  node_id TEXT,
  mode TEXT NOT NULL,
  label TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  last_seen_seq INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(project_slug, conversation_id, mode),
  FOREIGN KEY (project_slug) REFERENCES projects(slug)
);

CREATE TABLE IF NOT EXISTS ticket_watchers (
  ticket_id TEXT NOT NULL,
  role TEXT NOT NULL,
  project_slug TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  node_id TEXT,
  mode TEXT NOT NULL DEFAULT 'push',
  notify_on_progress INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (ticket_id, role, conversation_id),
  FOREIGN KEY (ticket_id) REFERENCES tickets(id)
);

CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  ticket_id TEXT,
  source_project TEXT,
  target_project TEXT,
  actor_type TEXT NOT NULL,
  actor_conversation_id TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_seq INTEGER NOT NULL,
  ticket_id TEXT,
  target_project TEXT NOT NULL,
  recipient_role TEXT NOT NULL,
  recipient_conversation_id TEXT,
  recipient_node_id TEXT,
  channel TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  sla_deadline_at TEXT NOT NULL,
  dispatched_at TEXT,
  acked_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (event_seq) REFERENCES events(seq)
);

CREATE INDEX IF NOT EXISTS idx_tickets_target_status ON tickets(target_project, status);
CREATE INDEX IF NOT EXISTS idx_tickets_target_dedup ON tickets(target_project, dedup_key);
CREATE INDEX IF NOT EXISTS idx_tickets_updated ON tickets(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_comments_ticket_created ON comments(ticket_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_events_target_seq ON events(target_project, seq);
CREATE INDEX IF NOT EXISTS idx_events_ticket_seq ON events(ticket_id, seq);
CREATE INDEX IF NOT EXISTS idx_deliveries_status_sla ON deliveries(status, sla_deadline_at);
CREATE INDEX IF NOT EXISTS idx_deliveries_recipient_status ON deliveries(recipient_conversation_id, status);
CREATE INDEX IF NOT EXISTS idx_deliveries_event_seq ON deliveries(event_seq);
`;

function enforceDbFilePermissions(dbPath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${dbPath}${suffix}`;
    if (fs.existsSync(file)) {
      try {
        fs.chmodSync(file, 0o600);
      } catch {
        // Ignore if file rotated between check and chmod
      }
    }
  }
}

export function openBoardDb(dataDir: string): BoardDb {
  const resolvedDir = path.resolve(dataDir);
  fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
  const dbPath = path.join(resolvedDir, 'board.db');

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA_SQL);

  // Idempotent migration for pre-existing DBs created before per-ticket watch preferences
  const watcherCols = new Set(
    (db.prepare(`PRAGMA table_info(ticket_watchers)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (!watcherCols.has('mode')) {
    db.exec(`ALTER TABLE ticket_watchers ADD COLUMN mode TEXT NOT NULL DEFAULT 'push';`);
  }
  if (!watcherCols.has('notify_on_progress')) {
    db.exec(`ALTER TABLE ticket_watchers ADD COLUMN notify_on_progress INTEGER NOT NULL DEFAULT 0;`);
  }

  // Idempotent migration for pre-existing DBs created before priority queue & dependencies
  const ticketCols = new Set(
    (db.prepare(`PRAGMA table_info(tickets)`).all() as Array<{ name: string }>).map((c) => c.name),
  );
  if (!ticketCols.has('priority_rank')) {
    db.exec(`ALTER TABLE tickets ADD COLUMN priority_rank INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!ticketCols.has('parent_id')) {
    db.exec(`ALTER TABLE tickets ADD COLUMN parent_id TEXT;`);
  }
  if (!ticketCols.has('labels_json')) {
    db.exec(`ALTER TABLE tickets ADD COLUMN labels_json TEXT NOT NULL DEFAULT '[]';`);
  }
  if (!ticketCols.has('milestone')) {
    db.exec(`ALTER TABLE tickets ADD COLUMN milestone TEXT;`);
  }

  // Idempotent migrations for multi-machine node_id routing (Desktop <-> Server over SSH tunnel)
  const ensureColumn = (table: string, column: string, defSql: string) => {
    const cols = new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name),
    );
    if (!cols.has(column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${defSql};`);
    }
  };
  ensureColumn('projects', 'node_id', 'TEXT');
  ensureColumn('subscriptions', 'node_id', 'TEXT');
  ensureColumn('ticket_watchers', 'node_id', 'TEXT');
  ensureColumn('deliveries', 'recipient_node_id', 'TEXT');

  // Idempotent migrations for v0.2.0 scoped isolation, layered views, and scoped tokens
  ensureColumn('tickets', 'requester_scope', 'TEXT');
  ensureColumn('tickets', 'dedup_isolation', "TEXT NOT NULL DEFAULT 'global'");
  ensureColumn('tickets', 'linked_ticket_id', 'TEXT');
  ensureColumn('tickets', 'external_summary', 'TEXT');
  ensureColumn('comments', 'visibility', "TEXT NOT NULL DEFAULT 'internal'");

  // Create v0.2.0 indexes AFTER column migrations so legacy DBs never fail with "no such column"
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_tickets_target_dedup_scope ON tickets(target_project, dedup_key, dedup_isolation, requester_scope);
    CREATE INDEX IF NOT EXISTS idx_tickets_requester_scope ON tickets(requester_scope);
    CREATE INDEX IF NOT EXISTS idx_tickets_linked ON tickets(linked_ticket_id);
    CREATE INDEX IF NOT EXISTS idx_scoped_tokens_hash ON scoped_tokens(token_hash);
    CREATE INDEX IF NOT EXISTS idx_scoped_tokens_scope ON scoped_tokens(requester_scope);
  `);

  db.prepare(`INSERT OR IGNORE INTO sequences (name, value) VALUES ('ticket', 1000)`).run();
  enforceDbFilePermissions(dbPath);

  let inTx = false;

  return {
    db,
    dbPath,
    close() {
      db.close();
    },
    transaction<T>(fn: () => T): T {
      if (inTx) {
        return fn();
      }
      inTx = true;
      db.exec('BEGIN IMMEDIATE;');
      try {
        const result = fn();
        db.exec('COMMIT;');
        enforceDbFilePermissions(dbPath);
        return result;
      } catch (err) {
        try {
          db.exec('ROLLBACK;');
        } catch {
          // Ignore rollback errors if connection already reset
        }
        throw err;
      } finally {
        inTx = false;
      }
    },
  };
}
