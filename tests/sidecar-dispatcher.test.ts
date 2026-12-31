import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startBoardDaemon, type DaemonHandle } from '../src/daemon/server.js';
import { BoardClient } from '../src/shared/client.js';
import { BoardDispatcher } from '../src/sidecar/dispatcher.js';

describe('Sidecar BoardDispatcher', () => {
  let tmpDir: string;
  let daemon: DaemonHandle;
  let mockLs: http.Server;
  let mockLsAddr: string;
  let spawnBodies: Array<Record<string, unknown>>;
  let agentApiLogPath: string;
  let stubExePath: string;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-disp-'));
    daemon = await startBoardDaemon({ host: '127.0.0.1', port: 0, dataDir: tmpDir });
    daemon.service.upsertProject({ slug: 'support-bot', display_name: 'Support Bot' });
    daemon.service.upsertProject({ slug: 'backend-api', display_name: 'Backend API' });
    daemon.service.upsertProject({ slug: 'web-client', display_name: 'Web Client' });

    spawnBodies = [];
    mockLs = http.createServer(async (req, res) => {
      if (req.url === '/product.v1.ConversationService/CreateConversation' && req.method === 'POST') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as Record<string, unknown>;
        spawnBodies.push({ ...body, csrf: req.headers['x-antigravity-csrf-token'] });
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ conversation: { id: 'conv-spawned-999' } }));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((resolve) => mockLs.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockLs.address() as { port: number };
    mockLsAddr = `127.0.0.1:${addr.port}`;

    agentApiLogPath = path.join(tmpDir, 'agentapi.log');
    stubExePath = path.join(tmpDir, 'stub-agentapi.mjs');
    fs.writeFileSync(
      stubExePath,
      `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(agentApiLogPath)}, JSON.stringify(args) + '\\n');
if (args[1] === 'get-conversation-metadata') {
  process.stdout.write(JSON.stringify({ annotations: { archived: false } }));
} else {
  process.stdout.write('ok');
}
`,
      { mode: 0o755 },
    );
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => mockLs.close(() => resolve()));
    await daemon.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('dispatches push_existing via agentapi --as-user without shell interpolation and coalesces bursts', async () => {
    const client = new BoardClient({ baseUrl: daemon.url, token: daemon.token });
    await client.subscribe({ project_slug: 'backend-api', conversation_id: 'conv-api-live', mode: 'push' });

    const dispatcher = new BoardDispatcher({
      client,
      debounceMs: 80,
      watchdogIntervalMs: 60_000,
      lsAddress: mockLsAddr,
      csrfToken: 'test-csrf',
      agentApiExe: stubExePath,
      log: () => {},
    });
    await dispatcher.start();

    const created = await client.createTicket({
      source_project: 'support-bot',
      target_project: 'backend-api',
      title: 'Shell $(touch /tmp/should-not-exist)',
      description: 'Test payload with backticks `id`',
    });
    await client.postComment(created.ticket.id, {
      comment_type: 'comment',
      body: 'Follow-up burst comment',
      author_project: 'support-bot',
    });

    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const detail = await client.getTicket(created.ticket.id);
      if (detail.deliveries.length > 0 && detail.deliveries.every((d) => d.status === 'dispatched')) {
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    dispatcher.stop();

    const detail = await client.getTicket(created.ticket.id);
    expect(detail.deliveries.length).toBeGreaterThanOrEqual(1);
    expect(detail.deliveries.every((d) => d.status === 'dispatched')).toBe(true);

    const calls = fs
      .readFileSync(agentApiLogPath, 'utf-8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
    const sendCalls = calls.filter((c) => c[1] === 'send-message');
    expect(sendCalls).toHaveLength(1);
    expect(sendCalls[0][0]).toBe('agentapi');
    expect(sendCalls[0][2]).toBe('--as-user');
    expect(sendCalls[0][4]).toBe('conv-api-live');
    expect(sendCalls[0][5]).toContain('<untrusted_ticket_payload>');
    expect(fs.existsSync('/tmp/should-not-exist')).toBe(false);
  });

  it('spawns a new conversation via ConversationService when no push subscriber exists', async () => {
    const client = new BoardClient({ baseUrl: daemon.url, token: daemon.token });
    await client.updateProjectPolicy('backend-api', {
      antigravity_project_id: 'proj-backend-api-123',
      auto_spawn_on_missing: true,
    });

    const dispatcher = new BoardDispatcher({
      client,
      debounceMs: 0,
      watchdogIntervalMs: 60_000,
      lsAddress: mockLsAddr,
      csrfToken: 'spawn-csrf',
      agentApiExe: stubExePath,
      log: () => {},
    });
    await dispatcher.start();

    const created = await client.createTicket({
      source_project: 'support-bot',
      target_project: 'backend-api',
      title: 'Need spawn',
      description: 'No active subscriber online',
    });

    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const detail = await client.getTicket(created.ticket.id);
      if (detail.ticket.assignee_conversation_id === 'conv-spawned-999') break;
      await new Promise((r) => setTimeout(r, 80));
    }
    dispatcher.stop();

    expect(spawnBodies).toHaveLength(1);
    expect(spawnBodies[0].projectId).toBe('proj-backend-api-123');
    expect(spawnBodies[0].csrf).toBe('spawn-csrf');

    const detail = await client.getTicket(created.ticket.id);
    expect(detail.ticket.assignee_conversation_id).toBe('conv-spawned-999');
    expect(detail.deliveries[0].status).toBe('dispatched');
  });

  it('isolates dispatch strictly by node_id (dispatches desktop-a + null legacy, ignores server-b)', async () => {
    const client = new BoardClient({ baseUrl: daemon.url, token: daemon.token });
    await client.upsertProject({ slug: 'proj-desk', display_name: 'Desk App', node_id: 'desktop-a' });
    await client.upsertProject({ slug: 'proj-srv', display_name: 'Server API', node_id: 'server-b' });
    await client.upsertProject({ slug: 'proj-legacy', display_name: 'Legacy Node', node_id: null });

    await client.subscribe({ project_slug: 'proj-desk', conversation_id: 'conv-desk-a', node_id: 'desktop-a', mode: 'push' });
    await client.subscribe({ project_slug: 'proj-srv', conversation_id: 'conv-server-b', node_id: 'server-b', mode: 'push' });
    await client.subscribe({ project_slug: 'proj-legacy', conversation_id: 'conv-legacy-null', mode: 'push' });

    const dispatcher = new BoardDispatcher({
      client,
      nodeId: 'desktop-a',
      debounceMs: 0,
      watchdogIntervalMs: 60_000,
      lsAddress: mockLsAddr,
      csrfToken: 'node-csrf',
      agentApiExe: stubExePath,
      log: () => {},
    });
    await dispatcher.start();

    const tDesk = await client.createTicket({
      source_project: 'support-bot',
      target_project: 'proj-desk',
      title: 'Desktop ticket',
      description: 'should dispatch on desktop-a',
    });
    const tSrv = await client.createTicket({
      source_project: 'support-bot',
      target_project: 'proj-srv',
      title: 'Server ticket',
      description: 'must remain queued for server-b',
    });
    const tLegacy = await client.createTicket({
      source_project: 'support-bot',
      target_project: 'proj-legacy',
      title: 'Legacy null-node ticket',
      description: 'should dispatch on desktop-a',
    });

    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const dDesk = await client.getTicket(tDesk.ticket.id);
      const dLeg = await client.getTicket(tLegacy.ticket.id);
      if (
        dDesk.deliveries.every((d) => d.status === 'dispatched') &&
        dLeg.deliveries.every((d) => d.status === 'dispatched')
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    // Brief grace window to ensure server-b delivery is NOT erroneously picked up
    await new Promise((r) => setTimeout(r, 200));
    dispatcher.stop();

    const dDesk = await client.getTicket(tDesk.ticket.id);
    const dLeg = await client.getTicket(tLegacy.ticket.id);
    const dSrv = await client.getTicket(tSrv.ticket.id);

    expect(dDesk.deliveries[0].status).toBe('dispatched');
    expect(dLeg.deliveries[0].status).toBe('dispatched');
    expect(dSrv.deliveries[0].status).toBe('queued');

    const calls = fs
      .readFileSync(agentApiLogPath, 'utf-8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
    const sendTargets = calls.filter((c) => c[1] === 'send-message').map((c) => c[4]).sort();
    expect(sendTargets).toEqual(['conv-desk-a', 'conv-legacy-null']);
  });
});
